import db from "@/lib/db";
import { adsWriteModeFor, runWrite, type Actor, type WriteMode } from "@/lib/adsWrite";
import { campaignState, planGmvAction, verifyCampaign, type CampaignState, type GmvAction } from "@/lib/adsGmv";
import { listSessions, type BoostSession } from "@/lib/adsSession";
import { brandLinks, dropCampaignCache } from "@/lib/adsControl";
import { COPY_OPEN_MSG, copyProtectedUntil, createCopyJob, openCopyJob, planCopy, type CopyRoi } from "@/lib/adsBatch";
import { localParts, validTz } from "@/lib/roiProtection";
import { decryptToken, encryptToken } from "@/lib/tiktokAds";
import { freshenForRule, type FreshNeed } from "@/lib/tiktokSync";
import {
  METRIC, WINDOWS, COMPARES, condText, condsOf, durMs, isGroup, ruleSummary, ACTION_LABEL, pairReady, targetPairs,
  type Action, type Branch, type Cond, type DayRange, type Group, type RuleInput, type RuleScope,
} from "@/lib/adsRules";
import {
  campaignAttrs, dataAt, dataContext, hourly, hourSpan, loadObjects, neededMetrics, perf, productCard, widestDays, zeroVals,
  type DataCtx, type Obj, type Vals,
} from "@/lib/adsRuleData";

/**
 * Auto Rules engine (P2, GMV Max).
 *
 *  - Targets are (ad account, store) pairs, each "all campaigns of the rule's type (new ones too)" or picked
 *    campaigns. A check runs every pair; Any / Top N pick per pair (Top N ranks within one account + store).
 *  - A check ("tick") runs one rule: fresh numbers (lib/adsRuleData.ts), branches in order (an object
 *    belongs to the first branch whose conditions match), then the branch's match mode (All / Any / Top N),
 *    then every action on every selected object — unless a skip applies (each logged as Skipped):
 *      once per target per day · same rule within one check interval · priority conflict (a higher-priority
 *      rule acted on the same object in the last 5 min) · already in the target state · campaign paused
 *      (creative scope) · Copy & Rebuild protection days · ROI protection (rule's "Lindungi ROI protection").
 *  - Mode per brand (Sambungan → "Peraturan Auto"): Cadangan (default) = a proposal (ads_proposals, rule_id
 *    set) the brand approves in Tasks & Logs; unapproved proposals expire at the rule's next check.
 *    Auto penuh = act at once — still ONLY through lib/adsWrite.ts runWrite (kill switch, brand switch,
 *    scope, ads:write limiter, audit). While ADS_WRITE_MODE is not "live" runWrite only rehearses
 *    (dry_run): nothing reaches TikTok.
 *  - "Send group notification" = an in-app notification (+ the brand's optional outbound webhook). No WhatsApp.
 */

export type RuleRow = RuleInput & {
  id: number; brand_user_id: number; enabled: boolean; created_by: number | null; created_name: string | null;
  created_at: string; updated_at: string; last_run_at: string | null; last_triggered_at: string | null; next_run_at: string | null;
  note: string | null;
};

export const RULE_COLS = `id, brand_user_id, rule_type, scope, name, enabled, trigger_mode, check_interval_min, effective_start, effective_end,
  timezone, priority, targets, unconditional, branches, protect_roi, template, note, created_by, created_name,
  created_at::text AS created_at, updated_at::text AS updated_at, last_run_at::text AS last_run_at,
  last_triggered_at::text AS last_triggered_at, next_run_at::text AS next_run_at`;

const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
export function toRule(r: any): RuleRow {
  return {
    ...r, id: Number(r.id), brand_user_id: Number(r.brand_user_id), created_by: r.created_by == null ? null : Number(r.created_by),
    targets: obj(r.targets) ?? {}, branches: obj(r.branches) ?? [], check_interval_min: Number(r.check_interval_min), priority: Number(r.priority),
  };
}

export async function loadRule(bid: number, id: number): Promise<RuleRow | null> {
  const r = await db.prepare(`SELECT ${RULE_COLS} FROM ads_rules WHERE id = ? AND brand_user_id = ? AND engine = 'gmv_max'`).get<any>(id, bid);
  return r ? toRule(r) : null;
}

/* ── Brand settings ─────────────────────────────────────────────── */

export type RulesMode = "suggest" | "auto";
export async function rulesMode(bid: number): Promise<RulesMode> {
  const r = await db.prepare("SELECT rules_mode FROM brand_ads_control WHERE brand_user_id = ?").get<{ rules_mode: string }>(bid).catch(() => null);
  return r?.rules_mode === "auto" ? "auto" : "suggest";
}
export async function setRulesMode(bid: number, mode: RulesMode, by: number) {
  await db
    .prepare(
      `INSERT INTO brand_ads_control (brand_user_id, rules_mode, updated_at, updated_by) VALUES (?, ?, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET rules_mode = EXCLUDED.rules_mode, updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(bid, mode, by);
}

export const WEBHOOK_KINDS = ["slack", "discord", "lark", "dingtalk", "wecom"] as const;
export type WebhookKind = (typeof WEBHOOK_KINDS)[number];
const WEBHOOK_HOSTS: Record<WebhookKind, RegExp> = {
  slack: /^hooks\.slack\.com$/i,
  discord: /^(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)$/i,
  lark: /^open\.(larksuite|feishu)\.(com|cn)$/i,
  dingtalk: /^oapi\.dingtalk\.com$/i,
  wecom: /^qyapi\.weixin\.qq\.com$/i,
};
/** Only the five services' own webhook hosts (https) — never an arbitrary URL. */
export function checkWebhook(kind: string, url: string): string | null {
  if (!(WEBHOOK_KINDS as readonly string[]).includes(kind)) return "Pilih jenis webhook.";
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return "URL webhook tidak sah.";
  }
  if (u.protocol !== "https:" || !WEBHOOK_HOSTS[kind as WebhookKind].test(u.hostname)) return "URL ini bukan webhook {k} yang sah.";
  return null;
}
export async function webhookInfo(bid: number): Promise<{ kind: WebhookKind | null; set: boolean; hint: string | null }> {
  const r = await db.prepare("SELECT rule_webhook_enc, rule_webhook_kind FROM brand_ads_control WHERE brand_user_id = ?")
    .get<{ rule_webhook_enc: string | null; rule_webhook_kind: string | null }>(bid).catch(() => null);
  if (!r?.rule_webhook_enc) return { kind: null, set: false, hint: null };
  let hint: string | null = null;
  try {
    const u = new URL(decryptToken(r.rule_webhook_enc));
    hint = `${u.hostname}/…${u.pathname.slice(-4)}`;
  } catch {
    hint = null;
  }
  return { kind: (r.rule_webhook_kind as WebhookKind) ?? null, set: true, hint };
}
export async function saveWebhook(bid: number, kind: WebhookKind | null, url: string | null, by: number) {
  await db
    .prepare(
      `INSERT INTO brand_ads_control (brand_user_id, rule_webhook_enc, rule_webhook_kind, updated_at, updated_by) VALUES (?, ?, ?, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET rule_webhook_enc = EXCLUDED.rule_webhook_enc, rule_webhook_kind = EXCLUDED.rule_webhook_kind,
         updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(bid, url ? encryptToken(url.trim()) : null, url ? kind : null, by);
}

/** Post one text line to the brand's webhook (5 s, never throws). */
export async function postWebhook(bid: number, text: string): Promise<{ ok: boolean; error: string | null } | null> {
  const r = await db.prepare("SELECT rule_webhook_enc, rule_webhook_kind FROM brand_ads_control WHERE brand_user_id = ?")
    .get<{ rule_webhook_enc: string | null; rule_webhook_kind: string | null }>(bid).catch(() => null);
  if (!r?.rule_webhook_enc || !r.rule_webhook_kind) return null;
  const kind = r.rule_webhook_kind as WebhookKind;
  let url: string;
  try {
    url = decryptToken(r.rule_webhook_enc);
  } catch {
    return { ok: false, error: "webhook tidak dapat dibaca" };
  }
  if (checkWebhook(kind, url)) return { ok: false, error: "webhook tidak sah" };
  const body = kind === "slack" ? { text }
    : kind === "discord" ? { content: text.slice(0, 1900) }
    : kind === "lark" ? { msg_type: "text", content: { text } }
    : { msgtype: "text", text: { content: text } };
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000), redirect: "error" });
    return { ok: res.ok, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (e: any) {
    return { ok: false, error: String(e?.name === "TimeoutError" ? "timeout" : e?.message || e).slice(0, 120) };
  }
}

export async function notify(bid: number, n: { kind: string; title: string; body?: string | null; params?: Record<string, unknown>; link?: string | null; ruleId?: number | null }) {
  await db
    .prepare(
      `INSERT INTO brand_notifications (brand_user_id, kind, title, body, params, link, rule_id) VALUES (?, ?, ?, ?, ?::text::jsonb, ?, ?)`
    )
    .run(bid, n.kind, n.title, n.body ?? null, JSON.stringify(n.params ?? {}), n.link ?? null, n.ruleId ?? null)
    .catch(() => null);
}

/* ── Condition evaluation ───────────────────────────────────────── */

export type CondSnap = {
  metric: string; label: string; op: string; threshold: number | string;
  actual: number | string | null; a?: number | null; b?: number | null; ok: boolean; note?: string | null;
  /** "N jam lepas": the span read, e.g. "19:00–20:01" (Malaysia time). */
  span?: string | null;
  /** The condition itself, so a screen can word it in the viewer's language. */
  cond?: Cond;
};

const round = (n: number | null, d = 4) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const winRange = (c: Pick<Cond, "window" | "custom">): DayRange =>
  c.window === "custom" && c.custom ? c.custom : WINDOWS.find((w) => w.key === c.window)?.range ?? { from: 0, to: 0 };

async function windowValue(ctx: DataCtx, o: Obj, metric: string, w: { gran: "daily" | "hourly"; hours?: number | null; range: DayRange }): Promise<number | null> {
  const m = METRIC[metric];
  if (!m) return null;
  if (m.group === "pc") {
    const pc = (await productCard(ctx, w.range)).get(o.campaign_id) ?? zeroVals();
    if (metric === "product_card_cost") return pc.cost ?? 0;
    if (metric === "product_card_orders") return pc.orders ?? 0;
    if (metric === "product_card_cpa") return pc.cost_per_order ?? null;
    if (metric === "product_card_roi") return pc.roi ?? 0;
    const all = (await perf(ctx, w.range)).get(o.id)?.cost ?? 0;
    return all > 0 ? ((pc.cost ?? 0) / all) * 100 : null;
  }
  const hm = w.gran === "hourly" ? await hourly(ctx, w.hours ?? 3) : null;
  // "*" = the value of an object the window has no row for (LIVE rooms not on air then: no data); otherwise 0.
  const pm = hm ?? await perf(ctx, w.range);
  const vals: Vals = pm.get(o.id) ?? pm.get("*") ?? zeroVals();
  if (metric === "target_roi_achievement") {
    const tg = Number(o.attrs.roas_bid);
    return tg > 0 && vals.roi != null ? (vals.roi / tg) * 100 : null;
  }
  const v = vals[metric];
  return v === undefined ? null : v;
}

function cmpNum(op: string, a: number | null, b: number): boolean {
  if (a == null || !Number.isFinite(a)) return false;
  const x = Math.round(a * 10000) / 10000, y = Math.round(b * 10000) / 10000;
  return op === "greater" ? x > y : op === "greater_or_equal" ? x >= y : op === "less" ? x < y
    : op === "less_or_equal" ? x <= y : op === "equal" ? x === y : op === "not_equal" ? x !== y : false;
}

const T0 = (k: string, p?: Record<string, string | number>) => (p ? k.replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? "")) : k);

export async function evalCond(ctx: DataCtx, o: Obj, c: Cond): Promise<CondSnap> {
  const m = METRIC[c.metric];
  const base = { metric: c.metric, label: condText(c, T0), op: c.op, threshold: c.value, cond: c };
  if (!m) return { ...base, actual: null, ok: false, note: "Metrik tidak dikenali." };
  if (m.unavailable) return { ...base, actual: null, ok: false, note: m.tip ?? "TikTok belum memberikan data ini melalui API — syarat ini tidak akan dipenuhi." };
  if (m.kind === "name" || m.kind === "id" || m.kind === "enum") {
    const raw = m.kind === "id" ? o.id : o.attrs[c.metric];
    const actual = raw == null ? null : String(raw);
    let ok = false;
    if (actual != null) {
      const v = String(c.value);
      if (c.op === "like") ok = actual.toLowerCase().includes(v.toLowerCase());
      else if (c.op === "not_like") ok = !actual.toLowerCase().includes(v.toLowerCase());
      else if (c.op === "str_equal") ok = actual.trim().toLowerCase() === v.trim().toLowerCase();
      else if (c.op === "str_not_equal") ok = actual.trim().toLowerCase() !== v.trim().toLowerCase();
      else if (c.op === "in") ok = v.split(",").includes(actual);
      else if (c.op === "not_in") ok = !v.split(",").includes(actual);
      else if (c.op === "enum_equal") ok = actual === v;
      else if (c.op === "enum_not_equal") ok = actual !== v;
    } else if (c.op === "enum_not_equal" || c.op === "not_in" || c.op === "not_like" || c.op === "str_not_equal") ok = false;
    return { ...base, actual, ok, note: actual == null ? "Tiada data." : null };
  }
  const thr = Number(c.value);
  if (!m.windowed) {
    const raw = o.attrs[c.metric];
    const actual = raw == null || raw === "" ? null : Number(raw);
    return { ...base, actual: round(actual), ok: cmpNum(c.op, actual, thr), note: actual == null ? "Tiada data." : null };
  }
  if (c.compare !== "value") {
    const cm = COMPARES.find((x) => x.key === c.compare);
    const ra = c.compare === "custom" ? c.cmp_a! : cm!.a!, rb = c.compare === "custom" ? c.cmp_b! : cm!.b!;
    const a = await windowValue(ctx, o, c.metric, { gran: "daily", range: ra });
    const b = await windowValue(ctx, o, c.metric, { gran: "daily", range: rb });
    const change = a == null || b == null || b === 0 ? null : ((a - b) / Math.abs(b)) * 100;
    return { ...base, actual: round(change, 2), a: round(a), b: round(b), ok: cmpNum(c.op, change, thr), note: change == null ? "Tiada asas perbandingan (nilai B kosong)." : null };
  }
  const actual = await windowValue(ctx, o, c.metric, { gran: c.gran, hours: c.hours, range: winRange(c) });
  const span = c.gran === "hourly" ? hourSpan(ctx.now, c.hours ?? 3) : null;
  return { ...base, actual: round(actual), ok: cmpNum(c.op, actual, thr), note: actual == null ? "Tiada data." : null, ...(span ? { span } : {}) };
}

async function evalGroup(ctx: DataCtx, o: Obj, g: Group, out: CondSnap[]): Promise<boolean> {
  const res: boolean[] = [];
  for (const it of g.items) res.push(isGroup(it) ? await evalGroup(ctx, o, it, out) : (out.push(await evalCond(ctx, o, it)), out[out.length - 1].ok));
  if (!res.length) return true;
  return g.logic === "OR" ? res.some(Boolean) : res.every(Boolean);
}

/** Fetch every window the rule uses once, up front (sequential: one limiter queue). */
async function prefetch(ctx: DataCtx, r: RuleInput) {
  const seen = new Set<string>();
  const run = async (key: string, fn: () => Promise<unknown>) => {
    if (seen.has(key)) return;
    seen.add(key);
    await fn();
  };
  for (const b of r.branches) {
    const cs = r.unconditional ? [] : condsOf(b.conditions);
    for (const c of cs) {
      const m = METRIC[c.metric];
      if (!m?.windowed || m.unavailable) continue;
      const ranges: DayRange[] = c.compare === "value" ? (c.gran === "hourly" ? [] : [winRange(c)])
        : c.compare === "custom" ? [c.cmp_a!, c.cmp_b!] : [COMPARES.find((x) => x.key === c.compare)!.a!, COMPARES.find((x) => x.key === c.compare)!.b!];
      if (c.gran === "hourly") await run(`h${c.hours}`, () => hourly(ctx, c.hours ?? 3));
      for (const rg of ranges) {
        await run(`p${rg.from}-${rg.to}`, () => perf(ctx, rg));
        if (m.group === "pc") await run(`pc${rg.from}-${rg.to}`, () => productCard(ctx, rg));
      }
    }
  }
}

/* ── One check ─────────────────────────────────────────────────── */

type Assigned = { obj: Obj; branch: number; snaps: CondSnap[]; ctx: DataCtx };
export type DryRow = { id: string; name: string; branch: number | null; would: boolean; snaps: CondSnap[][]; note: string | null; where: string | null };

type Prepared = {
  ctx: DataCtx; objects: Obj[]; assigned: Assigned[]; perBranch: Assigned[][]; snapsByObj: Map<string, CondSnap[][]>;
  states: Map<string, CampaignState | null>; sessions: Map<string, BoostSession[]>;
};

/** One data context of a check: one pair (campaign scope), or one campaign of a pair (product, creative, LIVE room). */
type Unit = { pair: number; adv: string; store: string; tz: string; cids: string[]; where: string | null };
/** "All campaigns" reads at most this many campaigns per pair; product / creative / LIVE-room checks at most MAX_UNITS campaigns per check. */
const MAX_ALL_CAMPAIGNS = 200, MAX_UNITS = 30;
const NO_TARGET = "Tiada sasaran — pilih akaun iklan, kedai dan kempen dahulu.";
const GONE = "Akaun iklan atau kedai sasaran tidak lagi disambung untuk brand ini.";

/** Every campaign of one type in one ad account + store seen in the last 60 days, not deleted ("all campaigns, new ones too"). */
async function storeCampaigns(bid: number, adv: string, store: string, demo: boolean, type: "PRODUCT" | "LIVE"): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT campaign_id FROM (SELECT DISTINCT ON (campaign_id) campaign_id, operation_status FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND demo = ? AND promotion_type = ? AND stat_date >= ?::date - 60
          ORDER BY campaign_id, stat_date DESC) x
        WHERE operation_status IS DISTINCT FROM 'DELETE' ORDER BY campaign_id LIMIT ?`
    )
    .all<{ campaign_id: string }>(bid, adv, store, demo, type, localParts(new Date(), "Asia/Kuala_Lumpur").day, MAX_ALL_CAMPAIGNS);
  return rows.map((r) => String(r.campaign_id));
}

/** The rule's pairs as data contexts to check. Pairs no longer connected are reported in `errors` and left out. */
async function ruleUnits(r: RuleRow): Promise<{ units: Unit[]; errors: string[] }> {
  const pairs = targetPairs(r.targets).filter(pairReady);
  if (!pairs.length) return { units: [], errors: [NO_TARGET] };
  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(r.brand_user_id);
  if (!conn) return { units: [], errors: [GONE] };
  const demo = !!conn.demo;
  const links = await brandLinks(r.brand_user_id, demo);
  const type = r.rule_type === "gmv_max_live" ? "LIVE" : "PRODUCT";
  const units: Unit[] = [];
  const errors = new Set<string>();
  for (const [i, p] of pairs.entries()) {
    const l = links.find((x) => x.advertiser_id === p.advertiser_id && x.store_id === p.store_id);
    if (!l) { errors.add(GONE); continue; }
    const tz = await db.prepare("SELECT timezone FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ?").get<{ timezone: string | null }>(r.brand_user_id, p.advertiser_id);
    const cids = p.all ? await storeCampaigns(r.brand_user_id, p.advertiser_id, p.store_id, demo, type) : p.campaign_ids;
    const where = pairs.length > 1 ? `${l.advertiser_name || p.advertiser_id} · ${l.store_name || p.store_id}` : null;
    const base = { pair: i, adv: p.advertiser_id, store: p.store_id, tz: validTz(tz?.timezone), where };
    if (!cids.length) continue;
    if (r.scope === "campaign") units.push({ ...base, cids });
    else for (const cid of cids) units.push({ ...base, cids: [cid] });
  }
  if (units.length > MAX_UNITS) {
    errors.add("Terlalu banyak kempen untuk satu semakan — hanya 30 kempen pertama disemak.");
    units.length = MAX_UNITS;
  }
  if (!units.length && !errors.size) errors.add("Tiada kempen dalam kedai sasaran buat masa ini.");
  return { units, errors: [...errors] };
}

/** The widest "last N hours" the rule uses (conditions and Top N), 0 = none. */
function ruleHours(r: RuleInput): number {
  let h = 0;
  for (const b of r.branches) {
    if (!r.unconditional) for (const c of condsOf(b.conditions)) if (c.gran === "hourly") h = Math.max(h, c.hours ?? 3);
    if (b.top_n?.gran === "hourly") h = Math.max(h, b.top_n.hours ?? 3);
  }
  return h;
}

/** Numbers older than this (no refresh, sync behind) are flagged "data lama" in the dry run and the log. */
const STALE_MIN = 30;

/**
 * Real brands: re-read today's product / creative numbers and the Product hours of the rule's campaigns
 * when older than 8 min (lib/tiktokSync.ts freshenForRule, single flight per campaign). One call per
 * (ad account, store). Returns true when any part could not be refreshed (rate limit, no time left).
 */
/**
 * A demo brand rebuilds its sample data (delete + insert) inside its sync lock: wait for it, so a check never
 * reads the half-empty tables in between. False = still rebuilding after maxMs.
 */
const DEMO_BUSY = "Data demo sedang dibina semula — semakan ini dilangkau; ia disemak semula pada kitaran seterusnya.";
async function demoSettled(bid: number, maxMs: number): Promise<boolean> {
  const until = Date.now() + Math.max(0, maxMs);
  for (;;) {
    const r = await db.prepare("SELECT (demo AND sync_lock_until > now()) AS busy FROM tiktok_ads_connections WHERE brand_user_id = ?")
      .get<{ busy: boolean | null }>(bid).catch(() => null);
    if (!r?.busy) return true;
    if (Date.now() >= until) return false;
    await new Promise((res) => setTimeout(res, 1000));
  }
}

async function freshenUnits(r: RuleRow, units: Unit[], budgetMs: number): Promise<boolean> {
  if (budgetMs < 2000) return false;
  const hours = ruleHours(r);
  const type = r.rule_type === "gmv_max_live" ? "LIVE" : "PRODUCT";
  const level = hours && (r.scope === "product" || (r.scope === "campaign" && type === "PRODUCT")) ? (r.scope === "product" ? "product" : "campaign") : null;
  if (r.scope !== "product" && r.scope !== "creative" && !level) return false;
  const groups = new Map<string, Unit[]>();
  for (const u of units) groups.set(`${u.adv}|${u.store}`, [...(groups.get(`${u.adv}|${u.store}`) ?? []), u]);
  const t0 = Date.now();
  let stale = false;
  for (const list of groups.values()) {
    const u = list[0];
    const now = localParts(new Date(), u.tz);
    // The window reaches into yesterday when it is wider than the hours elapsed today.
    const days = [now.day, ...(hours > Number(now.time.slice(0, 2)) + 1 ? [localParts(new Date(Date.now() - 86_400_000), u.tz).day] : [])];
    const need: FreshNeed = { products: r.scope === "product", creatives: r.scope === "creative", hours: level ? { level, days } : null };
    const left = budgetMs - (Date.now() - t0);
    const res = left < 2000 ? { stale: true } : await freshenForRule(r.brand_user_id, u.adv, u.store, [...new Set(list.flatMap((x) => x.cids))], need, left)
      .catch(() => ({ stale: true }));
    stale ||= res.stale;
  }
  return stale;
}

/** "Data pada HH:MM" of a check: the oldest refresh time over its units. */
async function checkDataAt(r: RuleRow, preps: { p: Prepared }[]): Promise<string | null> {
  const hourlyUsed = ruleHours(r) > 0;
  const ats: string[] = [];
  for (const x of preps) {
    const at = await dataAt(x.p.ctx, hourlyUsed).catch(() => null);
    if (at) ats.push(at);
  }
  return ats.sort()[0] ?? null;
}
const olderThan = (iso: string | null, min: number) => !!iso && Date.now() - Date.parse(iso) > min * 60_000;

/** Load numbers, objects and branch assignment for one unit (no skips, no actions). */
async function prepare(r: RuleRow, u: Unit): Promise<Prepared> {
  const cids = u.cids;
  const type = r.rule_type === "gmv_max_live" ? "LIVE" : "PRODUCT";
  const ctx = await dataContext(r.brand_user_id, u.adv, u.store, u.tz, type, r.scope, cids, neededMetrics(r));
  await prefetch(ctx, r);
  const objects = await loadObjects(ctx, widestDays(r));
  const states = new Map<string, CampaignState | null>();
  const sessions = new Map<string, BoostSession[]>();
  // Heating conditions (Heat Session Status, Heating Budget…) need the campaign's boost sessions: one session-list
  // read per check, only for creative rules that test them. Every other session lookup waits for an action (a write).
  const usesHeat = r.scope === "creative" && !r.unconditional && r.branches.some((b) => condsOf(b.conditions).some((c) => METRIC[c.metric]?.group === "heat"));
  if (usesHeat) {
    const cid = cids[0];
    const s = await campaignState(r.brand_user_id, u.adv, cid);
    states.set(cid, s);
    sessions.set(cid, s ? (await listSessions(r.brand_user_id, s)).sessions : []);
  }
  if (r.scope === "creative") {
    const ss = sessions.get(cids[0]) ?? [];
    for (const o of objects) {
      const s = ss.find((x) => x.kind === "creative_boost" && x.item_id === o.id);
      o.attrs.has_heat_session = s ? "true" : "false";
      o.attrs.heat_budget = s?.budget ?? null;
      const start = s?.start_local ? Date.parse(`${s.start_local.replace(" ", "T")}:00Z`) : NaN;
      // start_local is account wall clock: compare against "now" in the same clock.
      const nowLocal = localParts(new Date(), ctx.tz);
      const nowMs = Date.parse(`${nowLocal.day}T${nowLocal.time}:00Z`);
      o.attrs.heat_duration_hours = s && Number.isFinite(start) ? Math.max(0, (nowMs - start) / 3_600_000) : null;
    }
  }
  const assigned: Assigned[] = [];
  const snapsByObj = new Map<string, CondSnap[][]>();
  for (const o of objects) {
    const all: CondSnap[][] = [];
    let hit: number | null = null;
    for (let i = 0; i < r.branches.length; i++) {
      const snaps: CondSnap[] = [];
      const ok = r.unconditional ? true : await evalGroup(ctx, o, r.branches[i].conditions, snaps);
      all.push(snaps);
      if (ok) { hit = i; break; }
    }
    snapsByObj.set(o.id, all);
    if (hit !== null) assigned.push({ obj: o, branch: hit, snaps: all[hit], ctx });
  }
  const perBranch = r.branches.map((_, i) => assigned.filter((a) => a.branch === i));
  return { ctx, objects, assigned, perBranch, snapsByObj, states, sessions };
}

/** Prepared units grouped by pair (Any / Top N pick per pair). */
function byPair(preps: { u: Unit; p: Prepared }[]): { u: Unit; p: Prepared }[][] {
  const m = new Map<number, { u: Unit; p: Prepared }[]>();
  for (const x of preps) m.set(x.u.pair, [...(m.get(x.u.pair) ?? []), x]);
  return [...m.values()];
}
/** One object across units (a product or video can sit in two campaigns). */
const objKey = (o: Obj) => `${o.campaign_id}:${o.id}`;

/** Match mode: All → every match; Any → one; Top N → rank by the sort metric. `list` = one pair's matches (per account + store). */
async function select(b: Branch, list: Assigned[]): Promise<Assigned[]> {
  if (b.match === "any_match") return list.slice(0, 1);
  if (b.match !== "top_n_match" || !b.top_n) return list;
  const tn = b.top_n;
  const m = METRIC[tn.metric];
  const scored = await Promise.all(list.map(async (a) => ({
    a,
    v: m?.windowed
      ? await windowValue(a.ctx, a.obj, tn.metric, { gran: tn.gran ?? "daily", hours: tn.hours, range: tn.window === "custom" && tn.custom ? tn.custom : WINDOWS.find((w) => w.key === tn.window)?.range ?? { from: 0, to: 0 } })
      : (a.obj.attrs[tn.metric] == null ? null : Number(a.obj.attrs[tn.metric])),
  })));
  scored.sort((x, y) => {
    const xv = x.v ?? (tn.order === "desc" ? -Infinity : Infinity), yv = y.v ?? (tn.order === "desc" ? -Infinity : Infinity);
    return tn.order === "desc" ? yv - xv : xv - yv;
  });
  return scored.slice(0, tn.count).map((s) => s.a);
}

/** Condition Dry Run: actual vs threshold per object, which branch matched and whether it would act. Never writes. */
export async function dryRun(r: RuleRow): Promise<{
  rows: DryRow[]; error: string | null; warnings: string[]; demo: boolean; tz: string | null; today: string | null;
  /** When the numbers were last refreshed (ISO), and whether they are older than they should be. */
  data_at: string | null; data_stale: boolean;
}> {
  const { units, errors } = await ruleUnits(r);
  if (!units.length) return { rows: [], error: errors[0] ?? NO_TARGET, warnings: [], demo: false, tz: null, today: null, data_at: null, data_stale: false };
  if (!(await demoSettled(r.brand_user_id, 20_000))) return { rows: [], error: DEMO_BUSY, warnings: [], demo: true, tz: null, today: null, data_at: null, data_stale: false };
  const refreshFailed = await freshenUnits(r, units, 25_000);
  const preps: { u: Unit; p: Prepared }[] = [];
  for (const u of units) preps.push({ u, p: await prepare(r, u) });
  const data_at = await checkDataAt(r, preps);
  const demo0 = preps[0].p.ctx.demo;
  const data_stale = !demo0 && (refreshFailed || olderThan(data_at, STALE_MIN));
  const warnings = [...errors, ...new Set(preps.flatMap((x) => [...x.p.ctx.warn]))];
  const chosen = new Set<string>();
  for (const group of byPair(preps))
    for (let i = 0; i < r.branches.length; i++)
      for (const a of await select(r.branches[i], group.flatMap((x) => x.p.perBranch[i]))) chosen.add(objKey(a.obj));
  // Product / creative / room rows: name their campaign too (one product can sit in two campaigns).
  const camp = new Map<Prepared, string>();
  if (r.scope !== "campaign")
    for (const { p } of preps) {
      const cid = p.ctx.campaignIds[0];
      camp.set(p, (await campaignAttrs(p.ctx)).get(cid)?.name ?? cid);
    }
  const rows: DryRow[] = preps.flatMap(({ u, p }) => p.objects.map((o) => {
    const a = p.assigned.find((x) => x.obj.id === o.id);
    const would = chosen.has(objKey(o));
    return {
      id: o.id, name: o.name, branch: a ? a.branch : null, would, snaps: p.snapsByObj.get(o.id) ?? [],
      where: [u.where, camp.get(p)].filter(Boolean).join(" · ") || null,
      note: a && !would ? "Dipadankan tetapi tidak dipilih oleh mod padanan (Satu sahaja / Top N)." : null,
    };
  }));
  rows.sort((x, y) => Number(y.would) - Number(x.would) || (x.branch ?? 99) - (y.branch ?? 99));
  const first = preps[0].p.ctx;
  const tzs = new Set(preps.map((x) => x.p.ctx.tz));
  return {
    rows: rows.slice(0, 300), error: null, warnings, demo: first.demo, tz: tzs.size > 1 ? null : first.tz, today: tzs.size > 1 ? null : first.today,
    data_at, data_stale,
  };
}

/* ── Executions ─────────────────────────────────────────────────── */

type ExecIn = {
  rule: RuleRow; runId: number; ctx: DataCtx; o: Obj; branch: number; action: Action; snaps: CondSnap[];
  result: "success" | "failed" | "skipped" | "pending_approval"; reason?: string | null; error?: string | null;
  before?: unknown; after?: unknown; warnings?: string[]; mode?: string | null; proposalId?: number | null; auditId?: number | null;
  value?: unknown; logCode?: string;
};
async function logExec(e: ExecIn): Promise<number> {
  // Same skip as the last time for this rule + target + action today: keep the earlier row (no repeat write every check).
  if (e.result === "skipped") {
    const last = await db
      .prepare(
        `SELECT id, result, reason FROM ads_rule_executions WHERE rule_id = ? AND campaign_id = ? AND object_id = ? AND action_code = ? AND account_day = ?::date
          ORDER BY executed_at DESC LIMIT 1`
      )
      .get<{ id: number; result: string; reason: string | null }>(e.rule.id, e.o.campaign_id, e.o.id, e.logCode ?? e.action.code, e.ctx.today);
    if (last && last.result === "skipped" && (last.reason ?? null) === (e.reason ?? null)) return Number(last.id);
  }
  const r = await db
    .prepare(
      `INSERT INTO ads_rule_executions (brand_user_id, rule_id, run_id, rule_name, engine, scope, advertiser_id, store_id, campaign_id,
          object_type, object_id, object_name, branch_idx, action_code, action_value, conditions, before, after, warnings, result,
          reason, error, mode, account_day, proposal_id, audit_id)
       VALUES (?, ?, ?, ?, 'gmv_max', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb,
               ?, ?, ?, ?, ?::date, ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      e.rule.brand_user_id, e.rule.id, e.runId, e.rule.name, e.rule.scope, e.ctx.adv, e.ctx.store, e.o.campaign_id,
      e.rule.scope, e.o.id, e.o.name, e.branch, e.logCode ?? e.action.code, JSON.stringify(e.value ?? e.action), JSON.stringify(e.snaps),
      JSON.stringify(e.before ?? null), JSON.stringify(e.after ?? null), JSON.stringify(e.warnings ?? []), e.result,
      e.reason ?? null, e.error ? String(e.error).slice(0, 500) : null, e.mode ?? null, e.ctx.today, e.proposalId ?? null, e.auditId ?? null
    );
  return Number(r?.id);
}

/** Planner errors that mean "nothing to do" (logged as Skipped, not Failed). */
const ALREADY_RX = /sama seperti sekarang|sudah aktif|sudah dihentikan sementara|sudah dibuang|Hanya video yang dibuang|sudah ada sesi|sudah dipadam|Tiada perubahan/i;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;
function applyChange(code: string, cur: number | null, v: number): number {
  const kind = code.split(":")[1], unit = code.split(":")[2];
  if (kind === "set" || code === "roas:set") return v;
  if (cur == null) throw new Error("Nilai semasa tidak diketahui.");
  if (kind === "inc") return unit === "%" ? cur * (1 + v / 100) : cur + v;
  return unit === "%" ? cur * (1 - v / 100) : cur - v;
}
function endLocal(a: Action, tz: string): string {
  const ms = durMs(a);
  if (!ms) return "";
  const p = localParts(new Date(Date.now() + ms), tz);
  return `${p.day}T${p.time}`;
}

/** The planner call (lib/adsGmv.ts) for one rule action on one object. null = nothing to do (with a reason). */
async function toPlannerCall(r: RuleRow, ctx: DataCtx, o: Obj, a: Action, state: CampaignState, sessions: BoostSession[]):
  Promise<{ action: GmvAction; value: any; logCode?: string } | { skip: string }> {
  const code = a.code;
  if (code === "ENABLE") return state.status === "ENABLE" ? { skip: "Kempen sudah aktif." } : { action: "status", value: { operation_status: "ENABLE" } };
  if (code === "DISABLE") return state.status !== "ENABLE" ? { skip: "Kempen sudah dihentikan sementara." } : { action: "status", value: { operation_status: "DISABLE" } };
  if (code === "DELETE") return { action: "delete", value: { confirm_name: state.name } };
  if (code.startsWith("budget:")) {
    const b = r2(applyChange(code, state.budget, Number(a.value)));
    if (!(b > 0)) throw new Error("Bajet baharu mesti lebih daripada 0.");
    return { action: "budget_roi", value: { budget: b } };
  }
  if (code.startsWith("roas:")) {
    if (state.bid_type === "NO_BID") throw new Error("Kempen Max Delivery tiada ROI target.");
    const v = r1(applyChange(code, state.roas_bid, Number(a.value)));
    if (!(v > 0)) throw new Error("ROI target baharu mesti lebih daripada 0.");
    return { action: "budget_roi", value: { roas_bid: v } };
  }
  if (code === "creative:remove" || code === "creative:add_back") {
    if (state.status !== "ENABLE") return { skip: "Kempen dihentikan sementara — tindakan kreatif hanya untuk kempen aktif." };
    const st = String(o.attrs.creative_delivery_status ?? "");
    if (code === "creative:remove" && st === "EXCLUDED") return { skip: "Video ini sudah dibuang dari kempen." };
    if (code === "creative:add_back") {
      if (st !== "EXCLUDED") return { skip: "Hanya video yang dibuang boleh dipulihkan." };
      const recent = await db
        .prepare(
          `SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND campaign_id = ? AND object_id = ? AND action_code = 'creative:remove'
             AND result = 'success' AND executed_at > now() - interval '2 hours' LIMIT 1`
        )
        .get(r.id, o.campaign_id, o.id);
      if (recent) return { skip: "Dibuang oleh peraturan ini kurang 2 jam lalu — tidak ditambah semula secara automatik." };
    }
    return { action: "creative", value: { item_id: o.id, op: code === "creative:remove" ? "REMOVE" : "ADD" } };
  }
  if (code.startsWith("product_session:")) {
    const s = sessions.find((x) => x.kind === "max_delivery" && x.spu_id === o.id);
    if (code === "product_session:create_no_bid") {
      if (s) return { skip: "Produk ini sudah ada sesi max delivery aktif." };
      // TikTok refuses Max Delivery on a product with a video in Creative Boost (and the reverse).
      if (sessions.some((x) => x.kind === "creative_boost" && x.spu_id === o.id)) return { skip: "Produk ini ada video dalam creative boost — max delivery dilangkau." };
      return { action: "session_create", value: { kind: "max_delivery", spu_id: o.id, budget: a.budget ?? 50, end_local: endLocal(a, ctx.tz) } };
    }
    if (!s) return { skip: "Tiada sesi Max Delivery aktif untuk produk ini." };
    if (code === "product_session:delete_no_bid") return { action: "session_delete", value: { session_id: s.session_id } };
    return { action: "session_update", value: { session_id: s.session_id, budget: a.budget ?? 50, end_local: endLocal(a, ctx.tz) } };
  }
  if (code.startsWith("creative_session:")) {
    if (state.status !== "ENABLE") return { skip: "Kempen dihentikan sementara — tindakan kreatif hanya untuk kempen aktif." };
    // A video this rule removed in the last 2 h: its heating is left alone (no start, top-up or end).
    const removed = await db
      .prepare(
        `SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND campaign_id = ? AND object_id = ? AND action_code = 'creative:remove'
           AND result = 'success' AND executed_at > now() - interval '2 hours' LIMIT 1`
      )
      .get(r.id, o.campaign_id, o.id);
    if (removed) return { skip: "Dibuang oleh peraturan ini kurang 2 jam lalu — heating video ini tidak diubah." };
    const s = sessions.find((x) => x.kind === "creative_boost" && x.item_id === o.id);
    if (code === "creative_session:create_heat") {
      if (s) return { skip: "Video ini sudah ada sesi heating aktif." };
      return { action: "session_create", value: { kind: "creative_boost", item_id: o.id, spu_id: o.item_group_id ?? "", budget: a.budget ?? 50, end_local: endLocal(a, ctx.tz) } };
    }
    if (!s) return { skip: "Tiada sesi heating aktif untuk video ini." };
    if (code === "creative_session:delete_heat") return { action: "session_delete", value: { session_id: s.session_id } };
    const mode = a.heat_mode ?? "inc%";
    if (mode === "set") return { action: "session_update", value: { session_id: s.session_id, budget: a.budget ?? 50, end_local: endLocal(a, ctx.tz) } };
    const nb = r2(applyChange(`heat:${mode.slice(0, 3)}:${mode.slice(3)}`, s.budget, Number(a.value)));
    if (!(nb > 0)) throw new Error("Bajet heating baharu mesti lebih daripada 0.");
    return { action: "session_update", value: { session_id: s.session_id, budget: nb }, logCode: `heat_budget:${mode.slice(0, 3)}:${mode.slice(3)}` };
  }
  throw new Error("Tindakan tidak dikenali.");
}

/** The campaign an action changes (campaign / live-room scope: the campaign; product / creative: its campaign). */
const targetKey = (scope: RuleScope, o: Obj) => (scope === "campaign" || scope === "live_room" ? `campaign:${o.campaign_id}` : `${scope}:${o.campaign_id}:${o.id}`);

/** The log codes one rule action is written under. */
const codesOf = (code: string) => code === "creative_session:update_heat"
  ? [code, "heat_budget:inc:$", "heat_budget:inc:%", "heat_budget:dec:$", "heat_budget:dec:%"] : [code];

/**
 * Per action: once per target per day, and the interval protection. Only actions actually carried out
 * (success) count — an unapproved proposal expired at this check, so it is proposed again.
 */
async function actionSkip(r: RuleRow, o: Obj, ctx: DataCtx, code: string): Promise<string | null> {
  if (r.trigger_mode === "stop_once_daily") {
    const done = await db
      .prepare(`SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND campaign_id = ? AND object_id = ? AND action_code = ANY(?::text[]) AND account_day = ?::date AND result = 'success' LIMIT 1`)
      .get(r.id, o.campaign_id, o.id, codesOf(code), ctx.today);
    if (done) return "Sudah dilaksana hari ini (sekali sehari bagi setiap sasaran).";
  }
  const recent = await db
    .prepare(
      `SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND campaign_id = ? AND object_id = ? AND action_code = ANY(?::text[]) AND result = 'success'
         AND executed_at > now() - make_interval(mins => ?) LIMIT 1`
    )
    .get(r.id, o.campaign_id, o.id, codesOf(code), Math.max(1, r.check_interval_min - 1));
  if (recent) return "Perlindungan selang: peraturan ini sudah bertindak ke atas sasaran ini dalam selang semakan yang sama.";
  return null;
}

/** Per object: a higher-priority rule acted on the same target (this invocation, or in the last 5 minutes). */
async function skipReason(r: RuleRow, o: Obj, acted: Map<string, number>): Promise<string | null> {
  const key = targetKey(r.scope, o);
  const mine = acted.get(key);
  if (mine !== undefined && mine > r.priority) return "Konflik keutamaan: peraturan lain yang lebih utama sudah bertindak ke atas sasaran ini.";
  const other = await db
    .prepare(
      `SELECT 1 AS x FROM ads_rule_executions e JOIN ads_rules o ON o.id = e.rule_id
        WHERE e.brand_user_id = ? AND e.engine = 'gmv_max' AND e.rule_id <> ? AND o.priority > ? AND e.result IN ('success', 'pending_approval')
          AND e.executed_at > now() - interval '5 minutes'
          AND ((? IN ('campaign', 'live_room') AND e.scope IN ('campaign', 'live_room') AND e.campaign_id = ?)
            OR (e.scope = ? AND e.campaign_id = ? AND e.object_id = ?))
        LIMIT 1`
    )
    .get(r.brand_user_id, r.id, r.priority, r.scope, o.campaign_id, r.scope, o.campaign_id, o.id);
  if (other) return "Konflik keutamaan: peraturan lain yang lebih utama sudah bertindak ke atas sasaran ini.";
  return null;
}

/** Replace campaigns rebuilt by Copy & Rebuild with their copies in this rule's picked campaigns ("all campaigns" finds copies itself). */
async function followRebuilds(r: RuleRow): Promise<RuleRow> {
  const pairs = targetPairs(r.targets);
  const cids = pairs.flatMap((p) => (p.all ? [] : p.campaign_ids));
  if (!cids.length) return r;
  const rows = await db
    .prepare(
      `SELECT config->>'source_id' AS src, config->>'new_campaign_id' AS nc FROM ads_batch_jobs
        WHERE brand_user_id = ? AND kind = 'copy' AND status = 'completed' AND config->>'source_id' = ANY(?::text[])
          AND COALESCE(config->>'new_campaign_id', '') <> ''
        ORDER BY created_at`
    )
    .all<{ src: string; nc: string }>(r.brand_user_id, cids);
  if (!rows.length) return r;
  const map = new Map(rows.map((x) => [x.src, x.nc]));
  const targets = { pairs: pairs.map((p) => (p.all ? p : { ...p, campaign_ids: [...new Set(p.campaign_ids.map((c) => map.get(c) ?? c))] })) };
  await db.prepare("UPDATE ads_rules SET targets = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(targets), r.id);
  return { ...r, targets };
}

function inWindow(r: RuleRow, now = new Date()): boolean {
  if (!r.effective_start && !r.effective_end) return true;
  const t = localParts(now, r.timezone || "Asia/Kuala_Lumpur").time;
  const s = r.effective_start ?? "00:00", e = r.effective_end ?? "23:59";
  return s <= e ? t >= s && t <= e : t >= s || t <= e;
}

export type RunResult = { runId: number | null; status: "ok" | "error" | "skipped"; objects: number; matched: number; actions: number; error: string | null };

/** One check of one rule. `acted` = target keys acted on earlier in this invocation → their rule's priority. */
export async function runRule(rule: RuleRow, acted: Map<string, number> = new Map(), deadline = Date.now() + 40_000): Promise<RunResult> {
  const bid = rule.brand_user_id;
  const reschedule = () => db
    .prepare("UPDATE ads_rules SET last_run_at = now(), next_run_at = now() + make_interval(mins => check_interval_min), runner_until = NULL WHERE id = ?")
    .run(rule.id);
  if (!inWindow(rule)) {
    await db.prepare("UPDATE ads_rules SET next_run_at = now() + make_interval(mins => check_interval_min), runner_until = NULL WHERE id = ?").run(rule.id);
    return { runId: null, status: "skipped", objects: 0, matched: 0, actions: 0, error: null };
  }
  const mode = await rulesMode(bid);
  const wmode: WriteMode = adsWriteModeFor(bid);
  const run = await db
    .prepare(`INSERT INTO ads_rule_runs (brand_user_id, rule_id, kind, status, rules_mode, write_mode) VALUES (?, ?, 'tick', 'running', ?, ?) RETURNING id`)
    .get<{ id: number }>(bid, rule.id, mode, wmode);
  const runId = Number(run?.id);
  // Unapproved proposals of this rule expire at its next check.
  await db.prepare(
    `UPDATE ads_proposals SET status = 'expired', decided_at = now() WHERE rule_id = ? AND status = 'pending'`
  ).run(rule.id);
  await db.prepare(
    `UPDATE ads_rule_executions SET result = 'expired', decided_at = now() WHERE rule_id = ? AND result = 'pending_approval'`
  ).run(rule.id);

  let objects = 0, matched = 0, actions = 0;
  let dataAtIso: string | null = null, dataStale = false;
  const finish = async (status: "ok" | "error" | "skipped", error: string | null) => {
    await db.prepare(`UPDATE ads_rule_runs SET status = ?, objects = ?, matched = ?, actions = ?, error = ?, data_at = ?::timestamptz, data_stale = ?, finished_at = now() WHERE id = ?`)
      .run(status, objects, matched, actions, error ? error.slice(0, 500) : null, dataAtIso, dataStale, runId);
    await reschedule();
    if (actions > 0) await db.prepare("UPDATE ads_rules SET last_triggered_at = now() WHERE id = ?").run(rule.id);
    return { runId, status, objects, matched, actions, error };
  };

  let r: RuleRow;
  const preps: { u: Unit; p: Prepared }[] = [];
  let unitErrors: string[] = [];
  try {
    r = await followRebuilds(rule);
    const { units, errors } = await ruleUnits(r);
    unitErrors = errors;
    if (!units.length) return finish("skipped", errors[0] ?? NO_TARGET);
    if (!(await demoSettled(bid, Math.min(15_000, deadline - Date.now() - 20_000)))) return finish("skipped", DEMO_BUSY);
    // Leave ~10 s of the cron's time for the check and its actions.
    const refreshFailed = await freshenUnits(r, units, Math.min(15_000, deadline - Date.now() - 10_000));
    for (const u of units) preps.push({ u, p: await prepare(r, u) });
    dataAtIso = await checkDataAt(r, preps);
    dataStale = !preps[0]?.p.ctx.demo && (refreshFailed || olderThan(dataAtIso, STALE_MIN));
  } catch (e: any) {
    return finish("error", String(e?.message || e));
  }
  objects = preps.reduce((n, x) => n + x.p.objects.length, 0);
  matched = preps.reduce((n, x) => n + x.p.assigned.length, 0);

  const actor: Actor = { id: r.created_by ?? bid, name: `Peraturan Auto: ${r.name}`.slice(0, 120), role: "rule" };
  const notifyHits: string[] = [];
  const roiSkips: string[] = [];
  const doneThisRun = new Set<string>();

  // Campaign IDs are unique across ad accounts: one state / session cache for the whole check.
  const states = new Map<string, CampaignState | null>(preps.flatMap((x) => [...x.p.states]));
  const sessions = new Map<string, BoostSession[]>(preps.flatMap((x) => [...x.p.sessions]));
  const stateOf = async (adv: string, cid: string) => {
    if (!states.has(cid)) states.set(cid, await campaignState(bid, adv, cid));
    return states.get(cid) ?? null;
  };
  // Boost sessions: read only when a session action is about to be planned.
  const sessOf = async (cid: string, state: CampaignState) => {
    if (!sessions.has(cid)) sessions.set(cid, (await listSessions(bid, state)).sessions);
    return sessions.get(cid) ?? [];
  };

  for (const group of byPair(preps)) for (let bi = 0; bi < r.branches.length; bi++) {
    const branch = r.branches[bi];
    const pick = await select(branch, group.flatMap((x) => x.p.perBranch[bi]));
    for (const a of pick) {
      const o = a.obj;
      const ctx = a.ctx;
      const objSkip = await skipReason(r, o, acted);
      for (const act of branch.actions) {
        const base = { rule: r, runId, ctx, o, branch: bi, action: act, snaps: a.snaps };
        const skip = objSkip ?? await actionSkip(r, o, ctx, act.code);
        if (skip) { await logExec({ ...base, result: "skipped", reason: skip }); continue; }
        if (act.code === "notify:webhook") {
          notifyHits.push(o.name);
          await logExec({ ...base, result: "success", reason: "Notifikasi dalam aplikasi dihantar." });
          actions++;
          continue;
        }
        const dupKey = `${targetKey(r.scope, o)}|${act.code}`;
        if (doneThisRun.has(dupKey)) { await logExec({ ...base, result: "skipped", reason: "Sasaran ini sudah ditindak dalam semakan ini." }); continue; }
        try {
          const state = await stateOf(ctx.adv, o.campaign_id);
          if (!state) throw new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
          if (state.status === "DELETE") { await logExec({ ...base, result: "skipped", reason: "Kempen ini sudah dipadam." }); continue; }

          if (act.code === "campaign:copy_rebuild") {
            // Only running campaigns are rebuilt by a rule (a paused one is left for a human to decide).
            if (state.status !== "ENABLE") { await logExec({ ...base, result: "skipped", reason: "Kempen sumber tidak aktif — Salin & Bina Semula hanya untuk kempen yang sedang berjalan." }); continue; }
            if (await openCopyJob(bid, o.campaign_id)) { await logExec({ ...base, result: "skipped", reason: COPY_OPEN_MSG }); continue; }
            const until = await copyProtectedUntil(bid, o.campaign_id);
            if (until) { await logExec({ ...base, result: "skipped", reason: `Hari perlindungan Salin & Bina Semula sehingga ${until}.` }); continue; }
            if (r.protect_roi && state.status === "ENABLE") {
              // Copy & Rebuild pauses the source first: same ROI-protection effect as a pause.
              const pause = await planGmvAction(bid, ctx.adv, o.campaign_id, "status", { operation_status: "DISABLE" }, state);
              if (pause.protection.loses) {
                roiSkips.push(state.name);
                await logExec({ ...base, result: "skipped", reason: pause.protection.reason ?? "Menghentikan sementara kempen menggugurkan ROI protection untuk hari ini." });
                continue;
              }
            }
            const d = localParts(new Date(), ctx.tz).day;
            const newName = `${state.name} · rebuild ${d.slice(8, 10)}-${d.slice(5, 7)}`.slice(0, 512);
            const roi: CopyRoi = { mode: act.roi_mode ?? "same", value: act.value ?? null };
            const value = { protect_days: act.protect_days ?? 3, new_name: newName, roi_mode: roi.mode, roi_value: roi.value };
            if (mode === "suggest") {
              const pid = await propose(r, ctx, o, state, "copy_rebuild", value, { campaign_id: o.campaign_id }, { new_name: newName }, []);
              const eid = await logExec({ ...base, result: "pending_approval", proposalId: pid, value, after: { new_name: newName } });
              await linkProposal(pid, eid);
            } else {
              const plan = await planCopy(bid, ctx.adv, o.campaign_id, newName, roi);
              const job = await createCopyJob(bid, actor, ctx.adv, plan, act.protect_days ?? 3);
              await logExec({ ...base, result: "success", value, after: { job_id: job, new_name: newName }, warnings: plan.warnings, mode: wmode === "live" ? "live" : "dry_run" });
            }
            doneThisRun.add(dupKey); acted.set(targetKey(r.scope, o), r.priority); actions++;
            continue;
          }

          const sess = act.code.includes("_session:") ? await sessOf(o.campaign_id, state) : [];
          const call = await toPlannerCall(r, ctx, o, act, state, sess);
          if ("skip" in call) { await logExec({ ...base, result: "skipped", reason: call.skip }); continue; }
          let plan;
          try {
            plan = await planGmvAction(bid, ctx.adv, o.campaign_id, call.action, call.value, state);
          } catch (e: any) {
            const msg = String(e?.message || e);
            await logExec({ ...base, result: ALREADY_RX.test(msg) ? "skipped" : "failed", reason: ALREADY_RX.test(msg) ? msg : null, error: ALREADY_RX.test(msg) ? null : msg, value: call.value, logCode: call.logCode });
            continue;
          }
          if (plan.protection.loses && r.protect_roi) {
            roiSkips.push(state.name);
            await logExec({ ...base, result: "skipped", reason: plan.protection.reason ?? "Tindakan ini menggugurkan ROI protection hari ini.", before: plan.before, after: plan.after, value: call.value, logCode: call.logCode });
            continue;
          }
          if (mode === "suggest") {
            const pid = await propose(r, ctx, o, state, call.action, call.value, plan.before, plan.after, plan.warnings);
            const eid = await logExec({ ...base, result: "pending_approval", proposalId: pid, before: plan.before, after: plan.after, warnings: plan.warnings, value: call.value, logCode: call.logCode });
            await linkProposal(pid, eid);
          } else {
            const w = await runWrite({
              bid, actor, platform: "gmv_max", advertiserId: ctx.adv, objectType: "campaign", objectId: o.campaign_id, objectName: plan.objectName,
              action: call.action, before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
              verify: (token) => verifyCampaign(token, ctx.adv, o.campaign_id, call.action),
            });
            const ok = w.status === "ok" || w.status === "dry_run";
            await logExec({
              ...base, result: ok ? "success" : "failed", before: plan.before, after: plan.after, warnings: plan.warnings, value: call.value,
              logCode: call.logCode, mode: w.mode, auditId: w.auditId, error: ok ? null : w.message,
            });
            if (ok) await dropCampaignCache(bid, ctx.adv).catch(() => null);
            // A change already made: the next action on this campaign plans against fresh state.
            if (ok && w.status === "ok") states.delete(o.campaign_id);
            if (!ok) continue;
          }
          doneThisRun.add(dupKey); acted.set(targetKey(r.scope, o), r.priority); actions++;
        } catch (e: any) {
          await logExec({ ...base, result: "failed", error: String(e?.message || e) });
        }
      }
    }
  }

  if (notifyHits.length) {
    const list = notifyHits.slice(0, 10).join(", ") + (notifyHits.length > 10 ? ` +${notifyHits.length - 10}` : "");
    await notify(bid, { kind: "rule", title: "Peraturan \"{r}\" dicetuskan: {list}", params: { r: r.name, list }, link: "/brand?tab=gmv-log", ruleId: r.id });
    await postWebhook(bid, `[NL Affiliate] Peraturan "${r.name}" dicetuskan: ${list}`);
  }
  if (roiSkips.length) {
    const list = [...new Set(roiSkips)].slice(0, 10).join(", ");
    await notify(bid, { kind: "rule_roi_skip", title: "Peraturan \"{r}\": tindakan dilangkau — kempen dalam ROI protection hari ini ({list})", params: { r: r.name, list }, link: "/brand?tab=gmv-log", ruleId: r.id });
  }
  if (mode === "suggest") {
    const pend = await db.prepare("SELECT COUNT(*)::int AS n FROM ads_rule_executions WHERE run_id = ? AND result = 'pending_approval'").get<{ n: number }>(runId);
    if (pend?.n) await notify(bid, { kind: "rule_pending", title: "Peraturan \"{r}\": {n} cadangan menunggu kelulusan anda", params: { r: r.name, n: pend.n }, link: "/brand?tab=gmv-log&pending=1", ruleId: r.id });
  }
  return finish("ok", unitErrors.length ? unitErrors.join(" · ") : null);
}

async function propose(r: RuleRow, ctx: DataCtx, o: Obj, state: CampaignState, action: string, value: unknown, before: unknown, after: unknown, warnings: string[]): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id, object_name,
          action, value, before, after, warnings, reason, status, currency, rule_id)
       VALUES (?, NULL, ?, 'gmv_max', ?, 'campaign', ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, 'pending', ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      r.brand_user_id, `Peraturan Auto: ${r.name}`.slice(0, 120), ctx.adv, o.campaign_id, state.name, action, JSON.stringify(value ?? {}),
      JSON.stringify(before ?? null), JSON.stringify(after ?? null), JSON.stringify(warnings ?? []), ruleSummary(r, T0).slice(0, 1000), state.currency, r.id
    );
  return Number(row?.id);
}
const linkProposal = (pid: number, eid: number) => db.prepare("UPDATE ads_proposals SET rule_execution_id = ? WHERE id = ?").run(eid, pid);

/* ── Cron ───────────────────────────────────────────────────────── */

/** Run every due rule (enabled, next_run_at passed), highest priority first per brand, within budgetMs. */
export async function runDueRules(budgetMs: number): Promise<{ id: number; status: string; actions: number }[]> {
  const t0 = Date.now();
  const claimed = await db
    .prepare(
      `UPDATE ads_rules SET runner_until = now() + interval '3 minutes'
        WHERE id IN (SELECT id FROM ads_rules WHERE engine = 'gmv_max' AND enabled AND next_run_at <= now() AND (runner_until IS NULL OR runner_until < now())
                      ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED)
        RETURNING ${RULE_COLS}`
    )
    .all<any>();
  const rules = claimed.map(toRule).sort((a, b) => a.brand_user_id - b.brand_user_id || b.priority - a.priority || a.id - b.id);
  const out: { id: number; status: string; actions: number }[] = [];
  const actedByBrand = new Map<number, Map<string, number>>();
  for (const r of rules) {
    if (Date.now() - t0 > budgetMs - 12_000) {
      await db.prepare("UPDATE ads_rules SET runner_until = NULL WHERE id = ?").run(r.id);
      continue;
    }
    const acted = actedByBrand.get(r.brand_user_id) ?? new Map<string, number>();
    actedByBrand.set(r.brand_user_id, acted);
    try {
      const res = await runRule(r, acted, t0 + budgetMs);
      out.push({ id: r.id, status: res.status, actions: res.actions });
    } catch (e: any) {
      await db.prepare("UPDATE ads_rules SET runner_until = NULL, next_run_at = now() + make_interval(mins => check_interval_min) WHERE id = ?").run(r.id);
      out.push({ id: r.id, status: `error: ${String(e?.message || e).slice(0, 80)}`, actions: 0 });
    }
  }
  return out;
}

/* ── Approve / reject (Tasks & Logs → Rule Execution) ──────────── */

type PendRow = {
  id: number; rule_id: number | null; rule_name: string; advertiser_id: string; campaign_id: string; object_name: string | null;
  action_code: string; proposal_id: number | null; p_action: string | null; p_value: any; p_status: string | null;
};
async function pending(bid: number, ids: number[]): Promise<PendRow[]> {
  return db
    .prepare(
      `SELECT e.id, e.rule_id, e.rule_name, e.advertiser_id, e.campaign_id, e.object_name, e.action_code, e.proposal_id,
              p.action AS p_action, p.value AS p_value, p.status AS p_status
         FROM ads_rule_executions e LEFT JOIN ads_proposals p ON p.id = e.proposal_id
        WHERE e.brand_user_id = ? AND e.engine = 'gmv_max' AND e.id = ANY(?::bigint[]) AND e.result = 'pending_approval'`
    )
    .all<PendRow>(bid, ids);
}

export type ApprovalPreview = {
  id: number; campaign_id: string; name: string; action: string; before: unknown; after: unknown; warnings: string[]; error: string | null;
  /** The exact TikTok request(s) approving it sends (Copy & Rebuild: the copy's create; the source is paused first). */
  requests: { path: string; body: unknown }[];
};

/** A Copy & Rebuild proposal's ROI choice (proposals saved before WP-16 keep the source's target). */
function proposalRoi(v: any): CopyRoi {
  const mode = v?.roi_mode === "set" || v?.roi_mode === "pct" ? v.roi_mode : "same";
  const n = Number(v?.roi_value);
  return mode === "same" || !Number.isFinite(n) ? { mode: "same" } : { mode, value: n };
}

/** Re-plan each pending action against the campaign as it is NOW (the confirm dialog). */
export async function previewApprovals(bid: number, ids: number[]): Promise<ApprovalPreview[]> {
  const rows = await pending(bid, ids.slice(0, 50));
  const out: ApprovalPreview[] = [];
  for (const e of rows) {
    try {
      if (!e.p_action || e.p_status !== "pending") throw new Error("Cadangan ini sudah tamat tempoh.");
      if (e.p_action === "copy_rebuild") {
        const v = obj<any>(e.p_value) ?? {};
        const plan = await planCopy(bid, e.advertiser_id, e.campaign_id, String(v.new_name ?? ""), proposalRoi(v));
        out.push({ id: e.id, campaign_id: e.campaign_id, name: plan.source.name, action: e.action_code, before: { campaign: plan.source.name }, after: plan.after, warnings: plan.warnings, error: null, requests: [plan.request] });
        continue;
      }
      const plan = await planGmvAction(bid, e.advertiser_id, e.campaign_id, e.p_action as GmvAction, obj(e.p_value) ?? {});
      out.push({ id: e.id, campaign_id: e.campaign_id, name: plan.objectName, action: e.action_code, before: plan.before, after: plan.after, warnings: plan.warnings, error: null, requests: [{ path: plan.path, body: plan.body }] });
    } catch (err: any) {
      out.push({ id: e.id, campaign_id: e.campaign_id, name: e.object_name ?? e.campaign_id, action: e.action_code, before: null, after: null, warnings: [], error: String(err?.message || err), requests: [] });
    }
  }
  return out;
}

/** The brand approved (a human click): plan fresh and write through lib/adsWrite.ts, one at a time. */
export async function approve(bid: number, ids: number[], me: Actor): Promise<{ id: number; result: string; message: string | null }[]> {
  const rows = await pending(bid, ids.slice(0, 50));
  const out: { id: number; result: string; message: string | null }[] = [];
  for (const e of rows) {
    const decide = (result: string, extra: { audit?: number | null; mode?: string | null; error?: string | null; before?: unknown; after?: unknown } = {}) => Promise.all([
      db.prepare(
        `UPDATE ads_rule_executions SET result = ?, decided_at = now(), decided_name = ?, audit_id = COALESCE(?, audit_id), mode = COALESCE(?, mode),
            error = ?, before = COALESCE(?::text::jsonb, before), after = COALESCE(?::text::jsonb, after), executed_at = now() WHERE id = ?`
      ).run(result, me.name, extra.audit ?? null, extra.mode ?? null, extra.error ?? null,
        extra.before === undefined ? null : JSON.stringify(extra.before), extra.after === undefined ? null : JSON.stringify(extra.after), e.id),
      e.proposal_id
        ? db.prepare(`UPDATE ads_proposals SET status = 'approved', decided_at = now(), decided_by = ?, decided_name = ?, audit_id = ? WHERE id = ? AND status = 'pending'`)
            .run(me.id, me.name, extra.audit ?? null, e.proposal_id)
        : Promise.resolve(null),
    ]);
    try {
      if (!e.p_action || e.p_status !== "pending") throw new Error("Cadangan ini sudah tamat tempoh.");
      if (e.p_action === "copy_rebuild") {
        const v = obj<any>(e.p_value) ?? {};
        const plan = await planCopy(bid, e.advertiser_id, e.campaign_id, String(v.new_name ?? ""), proposalRoi(v));
        const job = await createCopyJob(bid, me, e.advertiser_id, plan, Number(v.protect_days ?? 3));
        await decide("success", { after: { job_id: job, new_name: v.new_name }, mode: adsWriteModeFor(bid) === "live" ? "live" : "dry_run" });
        out.push({ id: e.id, result: "success", message: null });
        continue;
      }
      const action = e.p_action as GmvAction;
      const plan = await planGmvAction(bid, e.advertiser_id, e.campaign_id, action, obj(e.p_value) ?? {});
      const w = await runWrite({
        bid, actor: me, platform: "gmv_max", advertiserId: e.advertiser_id, objectType: "campaign", objectId: e.campaign_id, objectName: plan.objectName,
        action, before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
        verify: (token) => verifyCampaign(token, e.advertiser_id, e.campaign_id, action),
      });
      const ok = w.status === "ok" || w.status === "dry_run";
      await decide(ok ? "success" : "failed", { audit: w.auditId, mode: w.mode, error: ok ? null : w.message, before: plan.before, after: plan.after });
      if (ok) await dropCampaignCache(bid, e.advertiser_id).catch(() => null);
      out.push({ id: e.id, result: ok ? "success" : "failed", message: ok ? null : w.message });
    } catch (err: any) {
      const msg = String(err?.message || err);
      await decide("failed", { error: msg });
      out.push({ id: e.id, result: "failed", message: msg });
    }
  }
  return out;
}

export async function reject(bid: number, ids: number[], me: Actor): Promise<number> {
  const rows = await pending(bid, ids.slice(0, 200));
  for (const e of rows) {
    await db.prepare(`UPDATE ads_rule_executions SET result = 'rejected', decided_at = now(), decided_name = ? WHERE id = ?`).run(me.name, e.id);
    if (e.proposal_id)
      await db.prepare(`UPDATE ads_proposals SET status = 'rejected', decided_at = now(), decided_by = ?, decided_name = ? WHERE id = ? AND status = 'pending'`)
        .run(me.id, me.name, e.proposal_id);
  }
  return rows.length;
}

export { ACTION_LABEL };
