import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { adsWriteModeFor, type Actor } from "@/lib/adsWrite";
import { logAppEvent, ruleSnap } from "@/lib/adsAudit";
import { brandLinks, unsyncedCampaigns } from "@/lib/adsControl";
import { localParts } from "@/lib/roiProtection";
import { RuleError, cleanRule, importCode, smartGenerate, SCOPE_MAX_CAMPAIGNS, targetPairs, targetsReady, type RuleInput } from "@/lib/adsRules";
import {
  RULE_COLS, approve, checkWebhook, dryRun, loadRule, notify, postWebhook, previewApprovals, reject, rulesMode, saveWebhook,
  setRulesMode, toRule, webhookInfo, type RuleRow, type WebhookKind,
} from "@/lib/adsRuleEngine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GMV Max → Peraturan Auto (P2). Brand logins and admins only (never a marketer).
 *   GET  ?view=list                    rules + executions (7 d) + pending counts, mode, webhook
 *   GET  ?view=mode                    mode + write mode + GMV Max switch + webhook (Sambungan / Profil)
 *   GET  ?view=rule&id=                one rule
 *   GET  ?view=targets[&adv=&store=]   ad accounts + stores, and the campaigns of one store (target picker)
 *   GET  ?view=execs&…filters          Rule Execution log (Tasks & Logs)
 *   GET  ?view=today                   "Automasi Hari Ini": today's counts + 24 h / 15 d trend
 *   POST { op: "save", rule, id? }     create (saved DISABLED) / update
 *   POST { op: "toggle", id, enabled } enable (needs targets) / disable
 *   POST { op: "duplicate" | "delete", id }
 *   POST { op: "import", code }        share code → saved disabled
 *   POST { op: "smart", input, targets }  deterministic starter set → saved disabled
 *   POST { op: "dry_run", id | rule }  Condition Dry Run of a saved rule or of the editor's draft (never writes)
 *   POST { op: "approve_preview" | "approve" | "reject", ids }   pending proposals (Cadangan mode)
 *   POST { op: "mode", mode }          Cadangan / Auto penuh (brand owner or admin)
 *   POST { op: "webhook", kind, url } / { op: "webhook_test" }
 */
const ok = (j: unknown) => NextResponse.json(j, { headers: { "Cache-Control": "no-store" } });

async function auth() {
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me || ctx.viaMarketer) return null;
  const actor: Actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  return { bid: ctx.brandUserId, me, actor };
}

/** Every target pair must be the brand's own account + store; picked campaigns must be of that store and type. */
async function checkTargets(bid: number, r: RuleInput): Promise<string | null> {
  const pairs = targetPairs(r.targets);
  if (!pairs.length) return null;
  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  if (!conn) return "Sambung akaun iklan TikTok dahulu di tab Sambungan.";
  const links = await brandLinks(bid, !!conn.demo);
  const type = r.rule_type === "gmv_max_live" ? "LIVE" : "PRODUCT";
  for (const t of pairs) {
    if (!t.advertiser_id || !t.store_id) return "Pilih akaun iklan dan kedai.";
    if (!links.some((l) => l.advertiser_id === t.advertiser_id && l.store_id === t.store_id)) return "Akaun iklan atau kedai ini bukan milik brand ini.";
    const cids = t.all ? [] : t.campaign_ids;
    if (cids.length > SCOPE_MAX_CAMPAIGNS[r.scope]) return "Terlalu banyak kempen untuk skop ini.";
    if (!cids.length) continue;
    const rows = await db
      .prepare(
        `SELECT DISTINCT campaign_id FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND demo = ? AND promotion_type = ? AND campaign_id = ANY(?::text[])`
      )
      .all<{ campaign_id: string }>(bid, t.advertiser_id, t.store_id, !!conn.demo, type, cids);
    if (rows.length !== cids.length) {
      // Not in our reports yet: a campaign TikTok lists for this account (single-shop accounts only) of this type.
      const have = new Set(rows.map((x) => x.campaign_id));
      const fresh = new Set((await unsyncedCampaigns(bid, t.advertiser_id, t.store_id)).filter((c) => c.promotion_type === type).map((c) => c.campaign_id));
      if (cids.some((id) => !have.has(id) && !fresh.has(id))) return "Sebahagian kempen sasaran bukan dari kedai ini atau jenis kempen ini.";
    }
  }
  return null;
}

async function insertRule(bid: number, r: RuleInput, me: { id: number; name: string }, note: string | null = null): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO ads_rules (brand_user_id, engine, rule_type, scope, name, enabled, trigger_mode, check_interval_min, effective_start, effective_end,
          timezone, priority, targets, unconditional, branches, protect_roi, template, note, created_by, created_name)
       VALUES (?, 'gmv_max', ?, ?, ?, false, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?::text::jsonb, ?, ?, ?, ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      bid, r.rule_type, r.scope, r.name, r.trigger_mode, r.check_interval_min, r.effective_start, r.effective_end, r.timezone, r.priority,
      JSON.stringify(r.targets), r.unconditional, JSON.stringify(r.branches), r.protect_roi, r.template ?? null, note, me.id, me.name
    );
  return Number(row?.id);
}

const myDay = () => localParts(new Date(), "Asia/Kuala_Lumpur").day;

export async function GET(req: Request) {
  const t = serverT();
  const a = await auth();
  if (!a) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const { bid } = a;
  const u = new URL(req.url);
  const view = u.searchParams.get("view") ?? "list";

  if (view === "mode") {
    const ctl = await db.prepare("SELECT gmv_enabled FROM brand_ads_control WHERE brand_user_id = ?").get<{ gmv_enabled: boolean }>(bid).catch(() => null);
    return ok({ mode: await rulesMode(bid), write_mode: adsWriteModeFor(bid), gmv_enabled: !!ctl?.gmv_enabled, webhook: await webhookInfo(bid) });
  }

  if (view === "rule") {
    const r = await loadRule(bid, Number(u.searchParams.get("id")));
    return r ? ok({ rule: r }) : NextResponse.json({ error: t("Peraturan tidak dijumpai.") }, { status: 404 });
  }

  if (view === "targets") {
    const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
    if (!conn) return ok({ links: [], campaigns: [] });
    const links = await brandLinks(bid, !!conn.demo);
    const adv = u.searchParams.get("adv"), store = u.searchParams.get("store");
    const campaigns = adv && store
      ? await db
          .prepare(
            `SELECT * FROM (SELECT DISTINCT ON (campaign_id) campaign_id, campaign_name, operation_status, promotion_type, bid_type,
                    roas_bid::float8 AS roas_bid, stat_date::text AS last_day
               FROM tiktok_gmv_campaign_daily
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND demo = ? AND stat_date >= ?::date - 60
              ORDER BY campaign_id, stat_date DESC) x
             WHERE operation_status IS DISTINCT FROM 'DELETE'
             ORDER BY (operation_status = 'ENABLE') DESC, last_day DESC, campaign_name`
          )
          .all<Record<string, unknown>>(bid, adv, store, !!conn.demo, myDay())
      : [];
    // Campaigns made minutes ago (Cipta / Batch Cipta) appear here before the report sync has them.
    if (adv && store && !conn.demo && links.some((l) => l.advertiser_id === adv && l.store_id === store)) {
      for (const c of await unsyncedCampaigns(bid, adv, store))
        campaigns.unshift({
          campaign_id: c.campaign_id, campaign_name: c.campaign_name, operation_status: c.operation_status, promotion_type: c.promotion_type,
          bid_type: null, roas_bid: null, last_day: null, fresh: true,
        });
    }
    return ok({ links, campaigns, demo: !!conn.demo });
  }

  if (view === "execs") {
    const q = (k: string) => (u.searchParams.get(k) ?? "").trim();
    const page = Math.max(1, Number(q("page")) || 1);
    const rows = await db
      .prepare(
        `SELECT e.id, e.rule_id, e.rule_name, e.scope, e.advertiser_id, e.campaign_id, e.object_type, e.object_id, e.object_name, e.branch_idx,
                e.action_code, e.action_value, e.conditions, e.before, e.after, e.warnings, e.result, e.reason, e.error, e.mode,
                e.executed_at::text AS executed_at, e.decided_name, e.decided_at::text AS decided_at, e.audit_id, e.proposal_id,
                to_char(ru.data_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS data_at, COALESCE(ru.data_stale, false) AS data_stale,
                COUNT(*) OVER () AS total
           FROM ads_rule_executions e
           LEFT JOIN ads_rule_runs ru ON ru.id = e.run_id
          WHERE e.brand_user_id = ? AND e.engine = 'gmv_max'
            AND (?::bigint IS NULL OR e.rule_id = ?::bigint)
            AND (?::text = '' OR e.advertiser_id = ?::text)
            AND (?::text = '' OR e.scope = ?::text)
            AND (?::text = '' OR e.result = ?::text)
            AND (?::text = '' OR e.action_code = ?::text)
            AND (?::text = '' OR e.object_id ILIKE '%' || ?::text || '%' OR e.campaign_id ILIKE '%' || ?::text || '%')
            AND (?::text = '' OR e.executed_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
            AND (?::text = '' OR e.executed_at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
          ORDER BY (e.result = 'pending_approval') DESC, e.executed_at DESC, e.id DESC
          LIMIT 50 OFFSET ?`
      )
      .all<any>(
        bid, q("rule") ? Number(q("rule")) : null, q("rule") ? Number(q("rule")) : null, q("adv"), q("adv"), q("scope"), q("scope"),
        q("result"), q("result"), q("action"), q("action"), q("target"), q("target"), q("target"),
        /^\d{4}-\d{2}-\d{2}$/.test(q("from")) ? q("from") : "", /^\d{4}-\d{2}-\d{2}$/.test(q("from")) ? q("from") : "1970-01-01",
        /^\d{4}-\d{2}-\d{2}$/.test(q("to")) ? q("to") : "", /^\d{4}-\d{2}-\d{2}$/.test(q("to")) ? q("to") : "1970-01-01",
        (page - 1) * 50
      );
    const rules = await db.prepare("SELECT id, name FROM ads_rules WHERE brand_user_id = ? AND engine = 'gmv_max' ORDER BY name").all<{ id: number; name: string }>(bid);
    return ok({
      rows: rows.map(({ total: _t, ...r }) => ({ ...r, id: Number(r.id), reason: serverText(r.reason), error: serverText(r.error) })),
      total: Number(rows[0]?.total ?? 0), page, rules: rules.map((r) => ({ id: Number(r.id), name: r.name })),
    });
  }

  if (view === "today") {
    const day = myDay();
    const counts = await db
      .prepare(
        `SELECT result, COUNT(*)::int AS n FROM ads_rule_executions
          WHERE brand_user_id = ? AND engine = 'gmv_max' AND executed_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' GROUP BY result`
      )
      .all<{ result: string; n: number }>(bid, day);
    const hours = await db
      .prepare(
        `SELECT to_char(date_trunc('hour', executed_at AT TIME ZONE 'Asia/Kuala_Lumpur'), 'YYYY-MM-DD HH24') AS k,
                COUNT(*) FILTER (WHERE result = 'success')::int AS success, COUNT(*) FILTER (WHERE result = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE result = 'skipped')::int AS skipped, COUNT(*) FILTER (WHERE result IN ('pending_approval', 'expired', 'rejected'))::int AS pending
           FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'gmv_max' AND executed_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`
      )
      .all(bid);
    const days = await db
      .prepare(
        `SELECT ((executed_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date)::text AS k,
                COUNT(*) FILTER (WHERE result = 'success')::int AS success, COUNT(*) FILTER (WHERE result = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE result = 'skipped')::int AS skipped, COUNT(*) FILTER (WHERE result IN ('pending_approval', 'expired', 'rejected'))::int AS pending
           FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'gmv_max' AND executed_at > now() - interval '15 days' GROUP BY 1 ORDER BY 1`
      )
      .all(bid);
    return ok({ counts: Object.fromEntries(counts.map((c) => [c.result, c.n])), hours, days });
  }

  // list
  const rows = await db
    .prepare(
      `SELECT ${RULE_COLS},
              r.auto_off_reason, to_char(r.auto_off_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS auto_off_at,
              (SELECT COUNT(*)::int FROM ads_rule_executions e WHERE e.rule_id = r.id AND e.executed_at > now() - interval '7 days'
                 AND e.result IN ('success', 'failed', 'partial')) AS exec7,
              (SELECT COUNT(*)::int FROM ads_rule_executions e WHERE e.rule_id = r.id AND e.result = 'pending_approval') AS pending
         FROM ads_rules r WHERE brand_user_id = ? AND engine = 'gmv_max' ORDER BY enabled DESC, priority DESC, id DESC`
    )
    .all<any>(bid);
  const ctl = await db.prepare("SELECT gmv_enabled FROM brand_ads_control WHERE brand_user_id = ?").get<{ gmv_enabled: boolean }>(bid).catch(() => null);
  return ok({
    rules: rows.map((r) => ({ ...toRule(r), exec7: Number(r.exec7), pending: Number(r.pending) })),
    mode: await rulesMode(bid), write_mode: adsWriteModeFor(bid), gmv_enabled: !!ctl?.gmv_enabled, webhook: await webhookInfo(bid),
  });
}

export async function POST(req: Request) {
  const t = serverT();
  const a = await auth();
  if (!a) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const { bid, me, actor } = a;
  const b = await req.json().catch(() => null);
  const op = String(b?.op ?? "");
  const fail = (msg: string, status = 400, p?: Record<string, string | number>) => NextResponse.json({ error: t(msg, p) }, { status });
  const ids = (Array.isArray(b?.ids) ? b.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0);

  try {
    if (op === "save") {
      const r = cleanRule(b?.rule);
      const bad = await checkTargets(bid, r);
      if (bad) return fail(bad);
      if (b?.id) {
        const cur = await loadRule(bid, Number(b.id));
        if (!cur) return fail("Peraturan tidak dijumpai.", 404);
        const noTargets = !targetsReady(r.targets);
        await db
          .prepare(
            `UPDATE ads_rules SET rule_type = ?, scope = ?, name = ?, trigger_mode = ?, check_interval_min = ?, effective_start = ?, effective_end = ?,
                timezone = ?, priority = ?, targets = ?::text::jsonb, unconditional = ?, branches = ?::text::jsonb, protect_roi = ?, updated_at = now(),
                enabled = enabled AND NOT ?, next_run_at = CASE WHEN enabled AND NOT ? THEN now() ELSE next_run_at END
              WHERE id = ? AND brand_user_id = ?`
          )
          .run(r.rule_type, r.scope, r.name, r.trigger_mode, r.check_interval_min, r.effective_start, r.effective_end, r.timezone, r.priority,
            JSON.stringify(r.targets), r.unconditional, JSON.stringify(r.branches), r.protect_roi, noTargets, noTargets, cur.id, bid);
        await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_update", object_type: "rule", object_id: cur.id, object_name: r.name,
          before: ruleSnap(cur), after: { name: r.name, enabled: cur.enabled && !noTargets } });
        return ok({ id: cur.id });
      }
      const id = await insertRule(bid, r, me);
      await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_create", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false } });
      return ok({ id });
    }

    if (op === "toggle") {
      const r = await loadRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const on = !!b?.enabled;
      if (on && !targetPairs(r.targets).length)
        return fail("Tiada kedai atau kempen sasaran — peraturan tidak akan berjalan. Edit peraturan dan pilih sasaran dahulu.");
      if (on && !targetsReady(r.targets))
        return fail("Setiap akaun iklan & kedai perlu \"Semua kempen\" atau sekurang-kurangnya satu kempen. Edit peraturan dahulu.");
      if (on) {
        const bad = await checkTargets(bid, r);
        if (bad) return fail(bad);
      }
      await db.prepare(`UPDATE ads_rules SET enabled = ?, next_run_at = CASE WHEN ? THEN now() ELSE NULL END, runner_until = NULL, updated_at = now(),
                                auto_off_reason = CASE WHEN ? THEN NULL ELSE auto_off_reason END, auto_off_at = CASE WHEN ? THEN NULL ELSE auto_off_at END
                          WHERE id = ? AND brand_user_id = ?`)
        .run(on, on, on, on, r.id, bid);
      if (on !== r.enabled)
        await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_toggle", object_type: "rule", object_id: r.id, object_name: r.name,
          before: ruleSnap(r), after: { name: r.name, enabled: on } });
      return ok({ id: r.id, enabled: on });
    }

    if (op === "duplicate") {
      const r = await loadRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const copy = cleanRule({ ...r, name: `${r.name} (salinan)`.slice(0, 120) });
      const id = await insertRule(bid, copy, me);
      await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_create", object_type: "rule", object_id: id, object_name: copy.name,
        after: { name: copy.name, enabled: false, copied_from: r.name } });
      return ok({ id });
    }

    if (op === "delete") {
      const r = await loadRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      await db.prepare(`UPDATE ads_proposals SET status = 'expired', decided_at = now() WHERE rule_id = ? AND status = 'pending'`).run(r.id);
      await db.prepare(`UPDATE ads_rule_executions SET result = 'expired', decided_at = now() WHERE rule_id = ? AND result = 'pending_approval'`).run(r.id);
      await db.prepare("DELETE FROM ads_rules WHERE id = ? AND brand_user_id = ?").run(r.id, bid);
      await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_delete", object_type: "rule", object_id: r.id, object_name: r.name, before: ruleSnap(r) });
      return ok({ deleted: r.id });
    }

    if (op === "import") {
      const r = importCode(String(b?.code ?? ""));
      // Mark the copy so it is never a same-named twin of the rule it came from (as Smart+ does).
      const suf = " (import)";
      if (!r.name.endsWith(suf)) r.name = r.name.slice(0, 120 - suf.length).trimEnd() + suf;
      const id = await insertRule(bid, r, me, "Diimport: tetapkan akaun iklan dan ikat sasaran sebelum menghidupkan.");
      await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_import", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false } });
      return ok({ id });
    }

    if (op === "smart") {
      const i = b?.input ?? {};
      const n = (v: unknown) => Number(v);
      const nums = [n(i.target_cpo), n(i.max_cpo), n(i.zero_cap), n(i.extra_budget), n(i.start_budget)];
      if (nums.some((x) => !Number.isFinite(x) || x <= 0 || x > 1e9)) return fail("Isi semua nombor strategi harian (lebih daripada 0).");
      if (n(i.target_cpo) > n(i.max_cpo)) return fail("Sasaran kos setiap pesanan mesti tidak melebihi kos maksimum setiap pesanan.");
      const creative = i.creative && Number.isFinite(n(i.creative.test_spend)) && n(i.creative.test_spend) > 0 && Number.isFinite(n(i.creative.remove_below_roi)) && n(i.creative.remove_below_roi) > 0
        ? { test_spend: n(i.creative.test_spend), remove_below_roi: n(i.creative.remove_below_roi) } : null;
      const tg = { advertiser_id: b?.targets?.advertiser_id ?? null, store_id: b?.targets?.store_id ?? null, campaign_ids: Array.isArray(b?.targets?.campaign_ids) ? b.targets.campaign_ids.map(String).slice(0, 10) : [] };
      const rules = smartGenerate({ target_cpo: n(i.target_cpo), max_cpo: n(i.max_cpo), zero_cap: n(i.zero_cap), extra_budget: n(i.extra_budget), start_budget: n(i.start_budget), creative }, tg);
      for (const r of rules) {
        const bad = await checkTargets(bid, r);
        if (bad) return fail(bad);
      }
      const made: number[] = [];
      for (const r of rules) {
        const id = await insertRule(bid, r, me);
        made.push(id);
        await logAppEvent(bid, actor, { platform: "gmv_max", action: "rule_create", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false, strategy: true } });
      }
      return ok({ ids: made });
    }

    if (op === "dry_run") {
      let r: RuleRow | null;
      if (b?.rule) {
        // The editor's unsaved draft: validated like a save, evaluated, never stored.
        const draft = cleanRule(b.rule);
        const bad = await checkTargets(bid, draft);
        if (bad) return fail(bad);
        r = {
          ...draft, id: Number(b?.id) || 0, brand_user_id: bid, enabled: false, created_by: me.id, created_name: me.name, created_at: "", updated_at: "",
          last_run_at: null, last_triggered_at: null, next_run_at: null, note: null,
        };
      } else r = await loadRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const d = await dryRun(r);
      return ok({
        ...d, error: serverText(d.error), warnings: d.warnings.map((w) => serverText(w) ?? w),
        rows: d.rows.map((x) => ({ ...x, note: serverText(x.note), snaps: x.snaps.map((g) => g.map((c) => ({ ...c, note: serverText(c.note ?? null) }))) })),
      });
    }

    if (op === "approve_preview") return ok({ rows: (await previewApprovals(bid, ids)).map((r) => ({ ...r, warnings: r.warnings.map((w) => serverText(w) ?? w), error: serverText(r.error) })) });
    if (op === "approve") return ok({ results: (await approve(bid, ids, actor)).map((r) => ({ ...r, message: serverText(r.message) })) });
    if (op === "reject") return ok({ rejected: await reject(bid, ids, actor) });

    if (op === "mode") {
      const mode = b?.mode === "auto" ? "auto" : b?.mode === "suggest" ? "suggest" : null;
      if (!mode) return fail("Permintaan tidak sah.");
      const before = await rulesMode(bid);
      await setRulesMode(bid, mode, me.id);
      await db
        .prepare(
          `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, action, before, after, mode, status)
           VALUES (?, ?, ?, ?, 'gmv_max', 'rules_mode', ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
        )
        .run(bid, me.id, me.name, actor.role, JSON.stringify({ rules_mode: before }), JSON.stringify({ rules_mode: mode }), adsWriteModeFor(bid));
      return ok({ mode });
    }

    if (op === "webhook") {
      // Logged as channel + masked host only (webhookInfo) — never the URL, which works as a password.
      const hook = (w: Awaited<ReturnType<typeof webhookInfo>>) => (w.set ? { channel: w.kind, hint: w.hint } : null);
      const was = await webhookInfo(bid);
      const url = typeof b?.url === "string" ? b.url.trim() : "";
      if (!url) {
        await saveWebhook(bid, null, null, me.id);
        if (was.set) await logAppEvent(bid, actor, { platform: "all", action: "webhook_remove", object_type: "webhook", before: hook(was) });
        return ok({ webhook: await webhookInfo(bid) });
      }
      const kind = String(b?.kind ?? "");
      const bad = checkWebhook(kind, url);
      if (bad) return fail(bad, 400, { k: kind });
      await saveWebhook(bid, kind as WebhookKind, url, me.id);
      const now = await webhookInfo(bid);
      await logAppEvent(bid, actor, { platform: "all", action: "webhook_set", object_type: "webhook", before: hook(was), after: hook(now) });
      return ok({ webhook: now });
    }
    if (op === "webhook_test") {
      const r = await postWebhook(bid, `[NL Affiliate] Ujian webhook Peraturan Auto — ${me.name}`);
      if (!r) return fail("Tiada webhook disimpan.");
      await notify(bid, { kind: "rule_test", title: "Ujian notifikasi Peraturan Auto", link: "/brand?tab=gmv-rules" });
      return ok({ ok: r.ok, error: r.error });
    }
    return fail("Permintaan tidak sah.");
  } catch (e: any) {
    if (e instanceof RuleError) return fail(e.message, 400, e.params);
    return fail(String(e?.message || e), 500);
  }
}

