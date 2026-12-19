import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { adsWriteModeFor, type Actor } from "@/lib/adsWrite";
import { logAppEvent, ruleSnap } from "@/lib/adsAudit";
import { getConn, smartAccounts } from "@/lib/adsSmart";
import { localParts } from "@/lib/roiProtection";
import { rulesMode, webhookInfo } from "@/lib/adsRuleEngine";
import { RuleError, cleanTtRule, ttHasTargets, ttImportCode, ttSmartGenerate, TT_LOG_ACTIONS, type TtRuleInput } from "@/lib/ttRules";
import { listLabels, ownLabelIds, resolveTtTargets } from "@/lib/adsLabels";
import {
  TT_RULE_COLS, loadTtRule, toTtRule, ttApprove, ttDryRun, ttPreviewApprovals, ttReject, type TtRuleRow,
} from "@/lib/ttRuleEngine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Iklan TTAM → Peraturan Auto (A5; engine "ads"). Brand logins and admins only (never a marketer).
 * Mode (Cadangan / Auto penuh) and the webhook are brand-wide: /api/brand/ads/rules (view=mode, op=mode|webhook).
 *   GET  ?view=list                    rules + executions (7 d) + pending counts, mode, write mode
 *   GET  ?view=rule&id=                one rule
 *   GET  ?view=targets                 the brand's ad accounts (target picker)
 *   GET  ?view=execs&…filters          Log Aktiviti → Pelaksanaan Peraturan
 *   GET  ?view=today                   "Automasi Hari Ini" counts + 24 h / 15 d trend
 *   POST { op: "save", rule, id? }     create (saved DISABLED) / update
 *   POST { op: "toggle", id, enabled } · { op: "duplicate" | "delete", id }
 *   POST { op: "import", code }        share code → saved disabled, no accounts
 *   POST { op: "smart", input, advertiser_ids }  4 starter rules → saved disabled
 *   POST { op: "dry_run", id | rule }  Condition Dry Run (never writes)
 *   POST { op: "approve_preview" | "approve" | "reject", ids }
 */
const ok = (j: unknown) => NextResponse.json(j, { headers: { "Cache-Control": "no-store" } });

async function auth() {
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me || ctx.viaMarketer) return null;
  const actor: Actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  return { bid: ctx.brandUserId, me, actor };
}

async function accounts(bid: number) {
  const conn = await getConn(bid);
  if (!conn) return null;
  return { demo: !!conn.demo, list: await smartAccounts(bid, !!conn.demo) };
}

/** Target accounts and labels must be the brand's own. */
async function checkTargets(bid: number, r: TtRuleInput): Promise<string | null> {
  const labels = r.targets.label_ids ?? [];
  if (labels.length && (await ownLabelIds(bid, labels)).length !== labels.length) return "Label tidak dijumpai.";
  if (!r.targets.advertiser_ids.length) return null;
  const acc = await accounts(bid);
  if (!acc) return "Sambung akaun iklan TikTok dahulu di tab Sambungan.";
  const mine = new Set(acc.list.map((a) => a.advertiser_id));
  if (r.targets.advertiser_ids.some((a) => !mine.has(a))) return "Akaun iklan ini bukan milik brand ini.";
  return null;
}
const labelsLite = async (bid: number) => (await listLabels(bid)).map((l) => ({ id: l.id, name: l.name, advertiser_ids: l.advertiser_ids }));

async function insertRule(bid: number, r: TtRuleInput, me: { id: number; name: string }, note: string | null = null): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO ads_rules (brand_user_id, engine, rule_type, scope, name, enabled, trigger_mode, check_interval_min, effective_start, effective_end,
          timezone, status_filter, priority, targets, unconditional, branches, protect_roi, template, note, created_by, created_name)
       VALUES (?, 'ads', 'standard_ads', ?, ?, false, ?, ?, ?, ?, ?, ?::text::jsonb, 0, ?::text::jsonb, false, ?::text::jsonb, false, ?, ?, ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      bid, r.scope, r.name, r.trigger_mode, r.check_interval_min, r.effective_start, r.effective_end, r.timezone, JSON.stringify(r.status_filter),
      JSON.stringify(r.targets), JSON.stringify(r.branches), r.template ?? null, note, me.id, me.name
    );
  return Number(row?.id);
}

const myDay = () => localParts(new Date(), "Asia/Kuala_Lumpur").day;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const t = serverT();
  const a = await auth();
  if (!a) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const { bid } = a;
  const u = new URL(req.url);
  const view = u.searchParams.get("view") ?? "list";

  if (view === "rule") {
    const r = await loadTtRule(bid, Number(u.searchParams.get("id")));
    return r ? ok({ rule: r }) : NextResponse.json({ error: t("Peraturan tidak dijumpai.") }, { status: 404 });
  }

  if (view === "targets") {
    const acc = await accounts(bid);
    return ok({ demo: acc?.demo ?? false, accounts: acc?.list ?? [], connected: !!acc, labels: await labelsLite(bid) });
  }

  if (view === "execs") {
    const q = (k: string) => (u.searchParams.get(k) ?? "").trim();
    const page = Math.max(1, Number(q("page")) || 1);
    const ruleIds = q("rules").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 50);
    const act = TT_LOG_ACTIONS[Number(q("action"))];
    const codes = q("action") !== "" && act ? act.codes : [];
    const rows = await db
      .prepare(
        `SELECT e.id, e.rule_id, e.rule_name, e.scope, e.advertiser_id, e.campaign_id, e.object_type, e.object_id, e.object_name, e.branch_idx,
                e.action_code, e.action_value, e.conditions, e.before, e.after, e.warnings, e.result, e.reason, e.error, e.mode,
                e.executed_at::text AS executed_at, e.decided_name, e.decided_at::text AS decided_at, e.audit_id, e.proposal_id,
                CASE WHEN e.branch_idx IS NULL THEN NULL ELSE r.branches -> e.branch_idx::int ->> 'match' END AS match_mode,
                CASE WHEN e.branch_idx IS NULL THEN NULL ELSE (r.branches -> e.branch_idx::int -> 'top_n' ->> 'count')::int END AS top_n,
                COUNT(*) OVER () AS total
           FROM ads_rule_executions e
           LEFT JOIN ads_rules r ON r.id = e.rule_id AND r.brand_user_id = e.brand_user_id
          WHERE e.brand_user_id = ? AND e.engine = 'ads'
            AND (cardinality(?::bigint[]) = 0 OR e.rule_id = ANY(?::bigint[]))
            AND (?::text = '' OR e.advertiser_id = ?::text)
            AND (?::text = '' OR e.object_type = ?::text)
            AND (?::text = '' OR e.result = ?::text)
            AND (cardinality(?::text[]) = 0 OR e.action_code = ANY(?::text[]))
            AND (?::text = '' OR e.object_id ILIKE '%' || ?::text || '%' OR e.campaign_id ILIKE '%' || ?::text || '%')
            AND (?::text = '' OR e.executed_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
            AND (?::text = '' OR e.executed_at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
          ORDER BY (e.result = 'pending_approval') DESC, e.executed_at DESC, e.id DESC
          LIMIT 50 OFFSET ?`
      )
      .all<any>(
        bid, ruleIds, ruleIds, q("adv"), q("adv"), q("level"), q("level"), q("result"), q("result"), codes, codes,
        q("target"), q("target"), q("target"),
        DAY.test(q("from")) ? q("from") : "", DAY.test(q("from")) ? q("from") : "1970-01-01",
        DAY.test(q("to")) ? q("to") : "", DAY.test(q("to")) ? q("to") : "1970-01-01",
        (page - 1) * 50
      );
    const rules = await db.prepare("SELECT id, name FROM ads_rules WHERE brand_user_id = ? AND engine = 'ads' ORDER BY name").all<{ id: number; name: string }>(bid);
    const pend = await db
      .prepare("SELECT COUNT(*)::int AS n FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'ads' AND result = 'pending_approval'")
      .get<{ n: number }>(bid);
    return ok({
      rows: rows.map(({ total: _t, ...r }) => ({ ...r, id: Number(r.id), reason: serverText(r.reason), error: serverText(r.error) })),
      total: Number(rows[0]?.total ?? 0), page, pending: Number(pend?.n ?? 0), rules: rules.map((r) => ({ id: Number(r.id), name: r.name })),
    });
  }

  if (view === "today") {
    const day = myDay();
    const counts = await db
      .prepare(
        `SELECT result, COUNT(*)::int AS n FROM ads_rule_executions
          WHERE brand_user_id = ? AND engine = 'ads' AND executed_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' GROUP BY result`
      )
      .all<{ result: string; n: number }>(bid, day);
    const hours = await db
      .prepare(
        `SELECT to_char(date_trunc('hour', executed_at AT TIME ZONE 'Asia/Kuala_Lumpur'), 'YYYY-MM-DD HH24') AS k,
                COUNT(*) FILTER (WHERE result = 'success')::int AS success, COUNT(*) FILTER (WHERE result = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE result = 'skipped')::int AS skipped, COUNT(*) FILTER (WHERE result IN ('pending_approval', 'expired', 'rejected'))::int AS pending
           FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'ads' AND executed_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`
      )
      .all(bid);
    const days = await db
      .prepare(
        `SELECT ((executed_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date)::text AS k,
                COUNT(*) FILTER (WHERE result = 'success')::int AS success, COUNT(*) FILTER (WHERE result = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE result = 'skipped')::int AS skipped, COUNT(*) FILTER (WHERE result IN ('pending_approval', 'expired', 'rejected'))::int AS pending
           FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'ads' AND executed_at > now() - interval '15 days' GROUP BY 1 ORDER BY 1`
      )
      .all(bid);
    return ok({ counts: Object.fromEntries(counts.map((c) => [c.result, c.n])), hours, days });
  }

  // list
  const rows = await db
    .prepare(
      `SELECT ${TT_RULE_COLS},
              r.auto_off_reason, to_char(r.auto_off_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS auto_off_at,
              (SELECT COUNT(*)::int FROM ads_rule_executions e WHERE e.rule_id = r.id AND e.executed_at > now() - interval '7 days'
                 AND e.result IN ('success', 'failed', 'partial')) AS exec7,
              (SELECT COUNT(*)::int FROM ads_rule_executions e WHERE e.rule_id = r.id AND e.result = 'pending_approval') AS pending
         FROM ads_rules r WHERE brand_user_id = ? AND engine = 'ads' ORDER BY enabled DESC, id DESC`
    )
    .all<any>(bid);
  const acc = await accounts(bid);
  return ok({
    rules: rows.map((r) => ({ ...toTtRule(r), exec7: Number(r.exec7), pending: Number(r.pending) })),
    accounts: acc?.list ?? [], demo: acc?.demo ?? false, labels: await labelsLite(bid),
    mode: await rulesMode(bid), write_mode: adsWriteModeFor(bid), webhook: await webhookInfo(bid),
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
      const r = cleanTtRule(b?.rule);
      const bad = await checkTargets(bid, r);
      if (bad) return fail(bad);
      if (b?.id) {
        const cur = await loadTtRule(bid, Number(b.id));
        if (!cur) return fail("Peraturan tidak dijumpai.", 404);
        const noTargets = !ttHasTargets(r.targets);
        await db
          .prepare(
            `UPDATE ads_rules SET scope = ?, name = ?, trigger_mode = ?, check_interval_min = ?, effective_start = ?, effective_end = ?,
                timezone = ?, status_filter = ?::text::jsonb, targets = ?::text::jsonb, branches = ?::text::jsonb, updated_at = now(),
                enabled = enabled AND NOT ?, next_run_at = CASE WHEN enabled AND NOT ? THEN now() ELSE next_run_at END
              WHERE id = ? AND brand_user_id = ? AND engine = 'ads'`
          )
          .run(r.scope, r.name, r.trigger_mode, r.check_interval_min, r.effective_start, r.effective_end, r.timezone,
            JSON.stringify(r.status_filter), JSON.stringify(r.targets), JSON.stringify(r.branches), noTargets, noTargets, cur.id, bid);
        await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_update", object_type: "rule", object_id: cur.id, object_name: r.name,
          before: ruleSnap(cur), after: { name: r.name, enabled: cur.enabled && !noTargets } });
        return ok({ id: cur.id });
      }
      const id = await insertRule(bid, r, me);
      await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_create", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false } });
      return ok({ id });
    }

    if (op === "toggle") {
      const r = await loadTtRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const on = !!b?.enabled;
      if (on && !ttHasTargets(r.targets))
        return fail("Tiada akaun iklan sasaran — peraturan tidak akan berjalan. Edit peraturan dan pilih akaun iklan dahulu.");
      if (on) {
        const bad = await checkTargets(bid, r);
        if (bad) return fail(bad);
        if (!(await resolveTtTargets(bid, r.targets)).ids.length)
          return fail("Label sasaran belum ada akaun iklan — ikat akaun iklan pada label di tab Label.");
      }
      await db.prepare(`UPDATE ads_rules SET enabled = ?, next_run_at = CASE WHEN ? THEN now() ELSE NULL END, runner_until = NULL, updated_at = now(),
                                auto_off_reason = CASE WHEN ? THEN NULL ELSE auto_off_reason END, auto_off_at = CASE WHEN ? THEN NULL ELSE auto_off_at END
                          WHERE id = ? AND brand_user_id = ? AND engine = 'ads'`)
        .run(on, on, on, on, r.id, bid);
      if (on !== r.enabled)
        await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_toggle", object_type: "rule", object_id: r.id, object_name: r.name,
          before: ruleSnap(r), after: { name: r.name, enabled: on } });
      return ok({ id: r.id, enabled: on });
    }

    if (op === "duplicate") {
      const r = await loadTtRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const copy = cleanTtRule({ ...r, name: `${r.name} (salinan)`.slice(0, 120) });
      const id = await insertRule(bid, copy, me);
      await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_create", object_type: "rule", object_id: id, object_name: copy.name,
        after: { name: copy.name, enabled: false, copied_from: r.name } });
      return ok({ id });
    }

    if (op === "delete") {
      const r = await loadTtRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      await db.prepare(`UPDATE ads_proposals SET status = 'expired', decided_at = now() WHERE rule_id = ? AND status = 'pending'`).run(r.id);
      await db.prepare(`UPDATE ads_rule_executions SET result = 'expired', decided_at = now() WHERE rule_id = ? AND result = 'pending_approval'`).run(r.id);
      await db.prepare("DELETE FROM ads_rules WHERE id = ? AND brand_user_id = ? AND engine = 'ads'").run(r.id, bid);
      await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_delete", object_type: "rule", object_id: r.id, object_name: r.name, before: ruleSnap(r) });
      return ok({ deleted: r.id });
    }

    if (op === "import") {
      const r = ttImportCode(String(b?.code ?? ""));
      // Mark the copy so it is never a same-named twin of the rule it came from.
      const suf = " (import)";
      if (!r.name.endsWith(suf)) r.name = r.name.slice(0, 120 - suf.length).trimEnd() + suf;
      const id = await insertRule(bid, r, me, "Diimport: pilih akaun iklan sasaran sebelum menghidupkan.");
      await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_import", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false } });
      return ok({ id });
    }

    if (op === "smart") {
      const i = b?.input ?? {};
      const advs = (Array.isArray(b?.advertiser_ids) ? b.advertiser_ids : []).map(String).slice(0, 10);
      const rules = ttSmartGenerate({ max_cpa: Number(i.max_cpa), max_cpc: Number(i.max_cpc), zero_cap: Number(i.zero_cap), test_budget: Number(i.test_budget) }, advs);
      for (const r of rules) {
        const bad = await checkTargets(bid, r);
        if (bad) return fail(bad);
      }
      const made: number[] = [];
      for (const r of rules) {
        const id = await insertRule(bid, r, me);
        made.push(id);
        await logAppEvent(bid, actor, { platform: "smart_plus", action: "rule_create", object_type: "rule", object_id: id, object_name: r.name, after: { name: r.name, enabled: false, strategy: true } });
      }
      return ok({ ids: made });
    }

    if (op === "dry_run") {
      let r: TtRuleRow | null;
      if (b?.rule) {
        const draft = cleanTtRule(b.rule);
        const bad = await checkTargets(bid, draft);
        if (bad) return fail(bad);
        r = {
          ...draft, id: Number(b?.id) || 0, brand_user_id: bid, enabled: false, priority: 0, created_by: me.id, created_name: me.name,
          created_at: "", updated_at: "", last_run_at: null, last_triggered_at: null, next_run_at: null, note: null,
        };
      } else r = await loadTtRule(bid, Number(b?.id));
      if (!r) return fail("Peraturan tidak dijumpai.", 404);
      const d = await ttDryRun(r);
      return ok({
        ...d, error: serverText(d.error), warning: serverText(d.warning),
        rows: d.rows.map((x) => ({ ...x, note: serverText(x.note), snaps: x.snaps.map((g) => g.map((c) => ({ ...c, note: serverText(c.note ?? null) }))) })),
      });
    }

    if (op === "approve_preview") return ok({ rows: (await ttPreviewApprovals(bid, ids)).map((r) => ({ ...r, warnings: r.warnings.map((w) => serverText(w) ?? w), error: serverText(r.error) })) });
    if (op === "approve") return ok({ results: (await ttApprove(bid, ids, actor)).map((r) => ({ ...r, message: serverText(r.message) })) });
    if (op === "reject") return ok({ rejected: await ttReject(bid, ids, actor) });
    return fail("Permintaan tidak sah.");
  } catch (e: any) {
    if (e instanceof RuleError) return fail(e.message, 400, e.params);
    return fail(String(e?.message || e), 500);
  }
}
