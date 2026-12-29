import { AsyncLocalStorage } from "node:async_hooks";
import db from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";

/**
 * TikTok rate limits, shared by the Marketing API (ads) and Shop API clients.
 *
 *  - Shared budget (all brands, all serverless instances): calls of a limited endpoint group
 *    (GROUPS) each take a ticket from tt_rate_acquire() in Postgres before they go out. Live first,
 *    then the 10-min / daily syncs, then history, then repair; inside a tier the brands take turns
 *    (round-robin, work-conserving). A caller that cannot get a slot within its time budget gives up
 *    with RateLimited, like a TikTok rate-limit answer, and the run tries again later.
 *  - Pacing: in this process, calls of one scope (an advertiser / a shop) are spaced SCOPE_GAP ms
 *    apart and every call of the API APP_GAP ms apart, so a sync never bursts.
 *  - Rate-limit answer (HTTP 429 / "too many requests"): wait Retry-After (capped) and retry at
 *    most twice; after that the scope is cooled down for every run (tiktok_rate_limits), so other
 *    runs fail fast for that scope instead of adding to a retry storm. Other scopes go on.
 *  - Every rate-limit answer is counted per hour per API (tiktok_rate_hits) for monitoring.
 *  - Every HTTP attempt is counted per minute per endpoint, brand and lane (tiktok_api_calls).
 */
export type TtApi = "ads" | "shop";

const APP_GAP = 40;
const SCOPE_GAP = 110;
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 4_000;
const DEFAULT_COOL_S = 60;
/**
 * Endpoints TikTok limits on their own ("Request too frequent." on /gmv_max/store/list/ after ~12
 * quick calls across a brand's ad accounts, WARONGSIHAT 21-12 19:20): spaced in this process, and a
 * refusal cools only that endpoint for the ad account, so the account's reports keep syncing.
 */
const OWN_GAP: Record<string, number> = { "/gmv_max/store/list/": 500 };

/** User-safe text (Sambungan shows it; the progress bar reads it as "Tertangguh — TikTok hadkan permintaan"). */
export const RATE_LIMIT_MESSAGE = "TikTok hadkan permintaan (terlalu banyak permintaan) — cuba semula dalam 10 minit";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const next = new Map<string, number>();

/* ── Who is calling: brand + lane (set by the syncs; read by the budget and the counter) ── */

export type TtLane = "live" | "sync" | "history" | "repair" | "ui";
type TtCtx = { bid: number; lane: TtLane; deadline: number };
const ctxStore = new AsyncLocalStorage<TtCtx>();
/** Queue tier per lane: lower goes first. A brand page waiting on TikTok counts as live. */
const TIER: Record<TtLane, number> = { live: 0, ui: 0, sync: 1, history: 2, repair: 3 };

/** Run `fn` with every TikTok call inside it counted for this brand and lane, and bounded by budgetMs. */
export function withTtContext<T>(bid: number, lane: TtLane, budgetMs: number, fn: () => Promise<T>): Promise<T> {
  return ctxStore.run({ bid, lane, deadline: Date.now() + budgetMs }, fn);
}
const currentCtx = (): TtCtx => ctxStore.getStore() ?? { bid: 0, lane: "ui", deadline: Date.now() + 15_000 };

/* ── Safety fuses (tt_rate_acquire in Postgres) ──
 * Real work runs as fast as it needs. Each TikTok limit has ONE fuse at 95% of the official
 * figure, because a refusal (40100) suspends that endpoint for ~5 minutes for every brand.
 * Tier order (live > ui > sync > history > repair) only matters once a fuse is reached: waiting
 * calls are then granted lowest tier first. Marketing API, Advanced tier (approved 17 Dec 2026):
 * 20 QPS / 1,200 QPM / 1,728,000 QPD per endpoint. /gmv_max/report/get/ has its own, lower cap per
 * rate tier (REPORT_TIERS; settings "tt_rate_tier" picks it — "advanced" until TikTok approves the
 * Premium application of 21 Dec 2026). The tier sets that endpoint's minute, second and daily fuse.
 * Writes and every other endpoint keep the shares they had: 30/min, 2/s and 882/min, 10/s.
 * shop:analytics — no documented TikTok limit; our cap stays at 600/min, 10/s.
 * A refusal on ads:report lowers that fuse by 10% (settings "tt_fuse", read every 30 s); the
 * admin "Penggunaan API" card shows and resets it. */
type Group = { perMin: number; perSec: number; tierCaps: number[]; ownCaps: number[] };
/** /gmv_max/report/get/ caps per TikTok rate tier (official figures). */
export const REPORT_TIERS = {
  advanced: { perMin: 360, perSec: 12, perDay: 120_000 },
  premium: { perMin: 600, perSec: 20, perDay: 200_000 },
} as const;
export type RateTier = keyof typeof REPORT_TIERS;
export const TT_LIMITS = {
  app: { perMin: 1200, perSec: 20, perDay: 1_728_000 },
  report: REPORT_TIERS.advanced,
} as const;
/** Report calls stop for the sync / history / repair lanes at this share of the report daily cap,
 *  so LIVE and brand pages keep the rest of the UTC day. */
const REPORT_DAY_SHARE = 0.9;
/** History / repair (back-fills, night repairs) stop earlier, at 70% (lib/backfill's guard). */
const REPORT_DAY_SHARE_LOW = 0.7;
const FUSE = 0.95;
const fuse = (n: number) => Math.floor(n * FUSE);
const flat = (n: number) => [n, n, n, n];
const fused = (perMin: number, perSec: number): Group => ({ perMin, perSec, tierCaps: flat(perMin), ownCaps: flat(perMin) });
const APP_MIN = fuse(TT_LIMITS.app.perMin);          // 1,140
const APP_SEC = fuse(TT_LIMITS.app.perSec);          // 19
const WRITE_MIN = 30, WRITE_SEC = 2;
const reportGroup = (t: RateTier) => fused(fuse(REPORT_TIERS[t].perMin), fuse(REPORT_TIERS[t].perSec)); // 342/11, 570/19
export const QPD_FUSE = fuse(TT_LIMITS.app.perDay);  // 1,641,600
export const GROUPS: Record<string, Group> = {
  "ads:report": reportGroup("advanced"),
  // Ads WRITES (lib/adsWrite.ts): only human clicks, at most 30 a minute app-wide.
  "ads:write": fused(WRITE_MIN, WRITE_SEC),
  // Every other Marketing API call: the share it had before the report tiers (1,140 − 228 − 30).
  "ads:other": fused(APP_MIN - 228 - WRITE_MIN, APP_SEC - 7 - WRITE_SEC),
  "shop:analytics": fused(600, 10),
};
/** Marketing API write endpoints (…/create/, …/update/, …/status/update/, …/delete/, …/appeal/). */
const ADS_WRITE_RX = /\/(create|update|delete|appeal)\/$/;
const groupOf = (api: TtApi, endpoint: string): string | null =>
  api === "ads" && endpoint === "/gmv_max/report/get/" ? "ads:report"
    : api === "ads" && ADS_WRITE_RX.test(endpoint) && !endpoint.startsWith("/changelog/") ? "ads:write"
    : api === "ads" ? "ads:other"
    : api === "shop" && endpoint.startsWith("/analytics/") ? "shop:analytics" : null;

/* Fuse overrides (settings "tt_fuse" = {"ads:report": {"perMin": …, "perSec": …, "at": ISO, "why": …}}). */
type FuseOverride = { perMin: number; perSec: number; at: string; why: string };
let overrides: Record<string, FuseOverride> = {};
let rateTier: RateTier = "advanced";
let overridesRead = 0;
/** The read in flight: concurrent callers wait for it instead of taking the module defaults
 *  (a cold instance used to answer "advanced" to the second caller while the first read ran). */
let overridesLoad: Promise<void> | null = null;
function loadOverrides(): Promise<void> {
  if (!overridesLoad) {
    overridesLoad = (async () => {
      try {
        const [v, t] = await Promise.all([getSetting("tt_fuse"), getSetting("tt_rate_tier")]);
        overrides = v ? JSON.parse(v) : {};
        rateTier = t === "premium" ? "premium" : "advanced";
      } catch {
        /* keep the last known */
      } finally {
        overridesRead = Date.now();
        overridesLoad = null;
      }
    })();
  }
  return overridesLoad;
}
async function readOverrides(force = false): Promise<Record<string, FuseOverride>> {
  if (force) {
    // A forced read sees every write made before it: wait out a read already running, then read again.
    if (overridesLoad) await overridesLoad;
    await loadOverrides();
  } else if (overridesLoad || Date.now() - overridesRead > 30_000) {
    await loadOverrides();
  }
  return overrides;
}
/** The group's base fuse (ads:report follows the rate tier). */
const baseGroup = (grp: string): Group => (grp === "ads:report" ? reportGroup(rateTier) : GROUPS[grp]);
/** The group's fuse now (base, or the override). */
export async function groupConfig(grp: string): Promise<Group> {
  const o = (await readOverrides())[grp];
  return o && o.perMin > 0 && o.perSec > 0 ? fused(o.perMin, o.perSec) : baseGroup(grp);
}
export async function baseConfig(grp: string): Promise<Group> {
  await readOverrides();
  return baseGroup(grp);
}
/** The rate tier now and its report caps. */
export async function reportLimits(): Promise<{ tier: RateTier; perMin: number; perSec: number; perDay: number; dayFuse: number }> {
  await readOverrides();
  const l = REPORT_TIERS[rateTier];
  return { tier: rateTier, ...l, dayFuse: Math.floor(l.perDay * REPORT_DAY_SHARE) };
}
/** Switch the rate tier (one setting) and clear an automatic drop of the report fuse. */
export async function setRateTier(t: RateTier) {
  await setSetting("tt_rate_tier", t);
  const cur = { ...(await readOverrides(true)) };
  delete cur["ads:report"];
  await setSetting("tt_fuse", JSON.stringify(cur));
  overrides = cur;
  rateTier = t;
}
export async function fuseOverrides() {
  return readOverrides(true);
}
/**
 * TikTok refused a fused report call: lower that fuse by 10% (at most every 10 min, never under
 * 100/min). Only when the app is busy: a refusal while we send under half the fuse is TikTok
 * limiting one ad account ("Request too frequent."), so only that account is cooled, not every brand.
 */
async function lowerFuse(grp: string) {
  if (grp !== "ads:report") return;
  const cur = await readOverrides(true);
  const o = cur[grp];
  if (o && o.why !== "recover" && Date.now() - Date.parse(o.at) < 10 * 60_000) return;
  const g = await groupConfig(grp);
  const busy = await db
    .prepare("SELECT COUNT(*)::int AS n FROM tt_rate_tickets WHERE grp = ? AND granted_at IS NOT NULL AND granted_at > now() - interval '60 seconds'")
    .get<{ n: number }>(grp)
    .catch(() => null);
  if (busy && Number(busy.n) < g.perMin * 0.5) return;
  const next = { ...cur, [grp]: { perMin: Math.max(100, Math.floor(g.perMin * 0.9)), perSec: Math.max(2, Math.floor(g.perSec * 0.9)),
    at: new Date().toISOString(), why: "40100" } };
  await setSetting("tt_fuse", JSON.stringify(next)).catch(() => null);
  overrides = next;
}
/**
 * Dispatcher, every run: a lowered report fuse climbs back 10% after each 10 minutes without a
 * TikTok refusal (a refusal lowers it again and restarts the clock), up to the rate tier's fuse.
 */
export async function recoverFuse() {
  const grp = "ads:report";
  const cur = await readOverrides(true);
  const o = cur[grp];
  if (!o || Date.now() - Date.parse(o.at) < 10 * 60_000) return;
  const base = baseGroup(grp);
  const refused = await db
    .prepare("SELECT COALESCE(SUM(limited), 0)::int AS n FROM tiktok_api_calls WHERE api = 'ads' AND endpoint = '/gmv_max/report/get/' AND minute >= ?::timestamptz")
    .get<{ n: number }>(o.at)
    .catch(() => null);
  if (!refused || Number(refused.n) > 0) return;
  const perMin = Math.min(base.perMin, Math.ceil(o.perMin * 1.1));
  const perSec = Math.min(base.perSec, Math.ceil(o.perSec * 1.1));
  const next = { ...cur };
  if (perMin >= base.perMin && perSec >= base.perSec) delete next[grp];
  else next[grp] = { perMin, perSec, at: new Date().toISOString(), why: "recover" };
  await setSetting("tt_fuse", JSON.stringify(next));
  overrides = next;
}
export async function resetFuse(grp: string) {
  const cur = { ...(await readOverrides(true)) };
  delete cur[grp];
  await setSetting("tt_fuse", JSON.stringify(cur));
  overrides = cur;
}

/* QPD guard: today's Marketing API calls (UTC day), read at most once a minute per instance. At
 * 95% of the daily quota only live / brand-page calls go on. One row per UTC day × API
 * (tiktok_api_calls_day, kept by flushApiCalls) instead of summing ~7k minute rows each time. */
let dayCalls = { at: 0, n: 0, report: 0 };
async function overDailyQuota(api: TtApi, tier: number, grp: string | null): Promise<boolean> {
  if (api !== "ads" || tier === 0) return false;
  if (Date.now() - dayCalls.at > 60_000) {
    dayCalls.at = Date.now();
    const r = await db
      .prepare(
        `SELECT COALESCE(SUM(n) FILTER (WHERE api = 'ads'), 0)::int AS n, COALESCE(SUM(n) FILTER (WHERE api = 'ads:report'), 0)::int AS report
           FROM tiktok_api_calls_day WHERE day = (now() AT TIME ZONE 'UTC')::date AND api IN ('ads', 'ads:report')`
      )
      .get<{ n: number; report: number }>()
      .catch(() => null);
    if (r) dayCalls = { at: dayCalls.at, n: Number(r.n) || 0, report: Number(r.report) || 0 };
  }
  if (dayCalls.n >= QPD_FUSE) return true;
  if (grp !== "ads:report") return false;
  const lim = await reportLimits();
  return dayCalls.report >= (tier >= 2 ? Math.floor(lim.perDay * REPORT_DAY_SHARE_LOW) : lim.dayFuse);
}
/**
 * Today's GMV Max report calls (UTC day, all lanes) against the caps, and whether the sync lane (tier 1)
 * is paused by the daily guard. Read at most once a minute per instance (same cache as the guard).
 */
export async function reportDayState(): Promise<{ used: number; dayFuse: number; perDay: number; paused: boolean }> {
  const paused = await overDailyQuota("ads", 1, "ads:report");
  const lim = await reportLimits();
  return { used: dayCalls.report, dayFuse: lim.dayFuse, perDay: lim.perDay, paused };
}
/** Longest a call waits for its turn (the caller's own deadline may cut it shorter). */
const MAX_QUEUE_WAIT: Record<number, number> = { 0: 25_000, 1: 30_000, 2: 40_000, 3: 40_000 };

async function acquire(grp: string, g: Group, ctx: TtCtx): Promise<void> {
  const tier = TIER[ctx.lane];
  const giveUpAt = Math.min(ctx.deadline - 2_500, Date.now() + MAX_QUEUE_WAIT[tier]);
  const args = (ticket: number | null, giveUp: boolean) =>
    [grp, tier, ctx.bid, ctx.lane, ticket, g.perMin, g.perSec, `{${g.tierCaps.join(",")}}`, `{${g.ownCaps.join(",")}}`, giveUp];
  const SQL = "SELECT ticket, granted, wait_ms FROM tt_rate_acquire(?, ?, ?, ?, ?, ?, ?, ?::int[], ?::int[], ?)";
  let ticket: number | null = null;
  for (;;) {
    let r: { ticket: number; granted: boolean; wait_ms: number } | undefined;
    try {
      r = await db.prepare(SQL).get<{ ticket: number; granted: boolean; wait_ms: number }>(...args(ticket, false));
    } catch {
      return; // budget table unreachable: go on with the in-process pacing only
    }
    if (!r) return;
    ticket = Number(r.ticket);
    if (r.granted) return;
    const wait = Math.max(50, Math.min(1_000, Number(r.wait_ms) || 150));
    if (Date.now() + wait > giveUpAt) {
      await db.prepare(SQL).get(...args(ticket, true)).catch(() => null);
      throw new RateLimited();
    }
    await sleep(wait);
  }
}

/** One TikTok call in flight per ad account / shop in this process (callers queue in order). */
const flights = new Map<string, Promise<void>>();
async function inFlight(key: string): Promise<() => void> {
  const prev = flights.get(key) ?? Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((r) => (done = r));
  const chain = prev.then(() => mine);
  flights.set(key, chain);
  await prev;
  return () => {
    done();
    if (flights.get(key) === chain) flights.delete(key);
  };
}
async function pace(key: string, gap: number) {
  const now = Date.now();
  const at = Math.max(now, next.get(key) ?? 0);
  next.set(key, at + gap);
  if (at > now) await sleep(at - now);
}

let blocks = new Map<string, number>();
let blocksRead = 0;

/** ms timestamp until which the scope (or the whole API) is cooled down; read from the DB at most every 15 s. */
async function cooledUntil(api: TtApi, scope: string | null): Promise<number> {
  if (Date.now() - blocksRead > 15_000) {
    blocksRead = Date.now();
    try {
      const rows = await db
        .prepare("SELECT scope, (EXTRACT(EPOCH FROM blocked_until) * 1000)::float8 AS until FROM tiktok_rate_limits WHERE blocked_until > now()")
        .all<{ scope: string; until: number }>();
      blocks = new Map(rows.map((r) => [r.scope, Number(r.until)]));
    } catch {
      /* keep the last known blocks */
    }
  }
  return Math.max(blocks.get(`${api}:app`) ?? 0, scope ? blocks.get(`${api}:${scope}`) ?? 0 : 0);
}

async function cool(api: TtApi, scope: string | null, secs: number) {
  const key = `${api}:${scope ?? "app"}`;
  const s = Math.min(600, Math.max(10, Math.round(secs)));
  blocks.set(key, Date.now() + s * 1000);
  await db
    .prepare(
      `INSERT INTO tiktok_rate_limits (scope, blocked_until, hits, updated_at) VALUES (?, now() + make_interval(secs => ?), 1, now())
       ON CONFLICT (scope) DO UPDATE SET blocked_until = GREATEST(tiktok_rate_limits.blocked_until, EXCLUDED.blocked_until),
         hits = tiktok_rate_limits.hits + 1, updated_at = now()`
    )
    .run(key, s)
    .catch(() => null);
}

async function countHit(api: TtApi) {
  await db
    .prepare(
      `INSERT INTO tiktok_rate_hits (hour, api, n) VALUES (date_trunc('hour', now()), ?, 1)
       ON CONFLICT (hour, api) DO UPDATE SET n = tiktok_rate_hits.n + 1`
    )
    .run(api)
    .catch(() => null);
}

/* ── Call counter: every HTTP attempt, per minute × API × endpoint (tiktok_api_calls) ──
 * Counted in memory and written as one upsert at most every FLUSH_MS (or when ≥ FLUSH_KEYS keys
 * are waiting), so monitoring never adds a DB round trip per TikTok call. Long-running callers
 * (the sync cron) call flushApiCalls() before they answer. Per-minute rows give both the hourly
 * totals and the peak minute. */
const FLUSH_MS = 5_000;
const FLUSH_KEYS = 50;
const KEEP_DAYS = 14;
type Tally = { m: string; a: TtApi; e: string; b: number; ln: string; n: number; l: number };
let tally = new Map<string, Tally>();
let lastFlush = Date.now();
let lastPrune = 0;
let flushing: Promise<void> | null = null;

/**
 * "/report/integrated/get/" stays; in a path, long ids become ":id" and dates ":date" so one
 * endpoint is one row (version segments like 202309 stay).
 */
export const endpointKey = (path: string) =>
  (path.split("?")[0].replace(/\/\d{10,}(?=\/|$)/g, "/:id").replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/g, "/:date") || "/").slice(0, 120);

/** Per-purpose counts of GMV Max report calls (hour × kind × brand × lane), flushed with the minute rows. */
let kinds = new Map<string, { h: string; e: string; k: string; b: number; ln: string; n: number }>();
function tallyCall(api: TtApi, endpoint: string, limited: boolean, kind: string | null = null) {
  const m = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const { bid, lane } = currentCtx();
  if (kind) {
    const h = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
    const kk = `${h}|${endpoint}|${kind}|${bid}|${lane}`;
    const o = kinds.get(kk) ?? { h, e: endpoint, k: kind, b: bid, ln: lane, n: 0 };
    o.n++;
    kinds.set(kk, o);
  }
  const k = `${m}|${api}|${endpoint}|${bid}|${lane}`;
  const t = tally.get(k) ?? { m, a: api, e: endpoint, b: bid, ln: lane, n: 0, l: 0 };
  t.n++;
  if (limited) t.l++;
  tally.set(k, t);
}

/** Writes the waiting counts (one statement); on failure they are kept for the next flush. Never throws. */
export async function flushApiCalls(): Promise<void> {
  if (flushing) return flushing;
  if (!tally.size) return;
  const rows = [...tally.values()];
  const kindRows = [...kinds.values()];
  tally = new Map();
  kinds = new Map();
  lastFlush = Date.now();
  flushing = (async () => {
    try {
      await db
        .prepare(
          `WITH x AS (
             SELECT (x->>'m')::timestamptz AS m, x->>'a' AS a, x->>'e' AS e, (x->>'b')::int AS b, x->>'ln' AS ln,
                    (x->>'n')::int AS n, (x->>'l')::int AS l
               FROM jsonb_array_elements(?::text::jsonb) x),
           mins AS (
             INSERT INTO tiktok_api_calls (minute, api, endpoint, brand_user_id, lane, n, limited)
             SELECT m, a, e, b, ln, n, l FROM x
             ON CONFLICT (minute, api, endpoint, brand_user_id, lane) DO UPDATE
               SET n = tiktok_api_calls.n + EXCLUDED.n, limited = tiktok_api_calls.limited + EXCLUDED.limited)
           , kd AS (
             INSERT INTO tiktok_api_kinds (hour, endpoint, kind, brand_user_id, lane, n)
             SELECT (k->>'h')::timestamptz, k->>'e', k->>'k', (k->>'b')::int, k->>'ln', (k->>'n')::int
               FROM jsonb_array_elements(?::text::jsonb) k
             ON CONFLICT (hour, endpoint, kind, brand_user_id, lane) DO UPDATE SET n = tiktok_api_kinds.n + EXCLUDED.n)
           INSERT INTO tiktok_api_calls_day (day, api, n, limited)
           SELECT (m AT TIME ZONE 'UTC')::date, a, SUM(n), SUM(l) FROM x GROUP BY 1, 2
           UNION ALL -- the GMV Max report endpoint has its own daily cap
           SELECT (m AT TIME ZONE 'UTC')::date, 'ads:report', SUM(n), SUM(l) FROM x WHERE a = 'ads' AND e = '/gmv_max/report/get/' GROUP BY 1
           ON CONFLICT (day, api) DO UPDATE
             SET n = tiktok_api_calls_day.n + EXCLUDED.n, limited = tiktok_api_calls_day.limited + EXCLUDED.limited`
        )
        .run(JSON.stringify(rows), JSON.stringify(kindRows));
      if (Date.now() - lastPrune > 3_600_000) {
        lastPrune = Date.now();
        await db.prepare(`DELETE FROM tiktok_api_calls WHERE minute < now() - make_interval(days => ?)`).run(KEEP_DAYS);
        await db.prepare(`DELETE FROM tiktok_api_calls_day WHERE day < (now() AT TIME ZONE 'UTC')::date - 90`).run();
        await db.prepare(`DELETE FROM tiktok_api_kinds WHERE hour < now() - interval '8 days'`).run();
        await db.prepare(`DELETE FROM tiktok_api_refusals WHERE at < now() - interval '30 days'`).run();
      }
    } catch {
      // Put the counts back (merged with anything counted meanwhile); cap so a dead DB can't grow it forever.
      for (const r of rows) {
        if (tally.size >= 2_000) break;
        const k = `${r.m}|${r.a}|${r.e}|${r.b}|${r.ln}`;
        const t = tally.get(k);
        if (t) { t.n += r.n; t.l += r.l; } else tally.set(k, r);
      }
      for (const r of kindRows) {
        if (kinds.size >= 2_000) break;
        const k = `${r.h}|${r.e}|${r.k}|${r.b}|${r.ln}`;
        const o = kinds.get(k);
        if (o) o.n += r.n; else kinds.set(k, r);
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** Keep the budget tables small: tickets 1 h (only the last 60 s count), round-robin pointers 2 days, stats 14 days. */
export async function pruneRateTables(): Promise<void> {
  await db.prepare("DELETE FROM tt_rate_tickets WHERE enq_at < now() - interval '1 hour'").run().catch(() => null);
  await db.prepare("DELETE FROM tt_rate_rr WHERE last_grant_at < now() - interval '2 days'").run().catch(() => null);
  await db.prepare("DELETE FROM tt_rate_stats WHERE minute < now() - interval '14 days'").run().catch(() => null);
}

async function maybeFlush() {
  if (tally.size && (tally.size >= FLUSH_KEYS || Date.now() - lastFlush >= FLUSH_MS)) await flushApiCalls();
}

export class RateLimited extends Error {
  constructor() {
    super(RATE_LIMIT_MESSAGE);
  }
}
/** Our own code for "the daily guard paused this lane" (never a TikTok code). */
export const DAILY_PAUSE_CODE = 40199;
export const DAILY_PAUSE_MESSAGE = "Had harian laporan TikTok hampir penuh — sync dijeda sehingga 08:00 MYT";
/**
 * The daily guard refused the call (sync lanes at 90%, history / repair at 70% of the report day cap).
 * Not a rate refusal and not a failure: the lane waits for the UTC reset (08:00 MYT); LIVE / brand pages go on.
 */
export class DailyPaused extends RateLimited {
  constructor() {
    super();
    this.message = DAILY_PAUSE_MESSAGE;
  }
}

/** Retry-After in seconds (header is seconds or an HTTP date), or null. */
export function retryAfterSecs(h: string | null): number | null {
  if (!h) return null;
  const n = Number(h);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, (t - Date.now()) / 1000) : null;
}

// HTTP 429; TikTok's rate-limit codes — 40100 Marketing API "requests made too frequently",
// 36009002 Shop API "too many requests" (the two code spaces don't overlap); or TikTok's own
// wording ("Too many requests", "request frequency exceeds the limit", QPS / rate limit).
/** 40100 Marketing API; 36009002 TikTok Shop "rate limiting or request frequency control" (Partner
 *  Center, Rate limits §4.1). 36009004 is NOT one: it is "Invalid request" (a missing / wrong parameter), seen
 *  30 Dec 2026; counted as a limit it was retried 3 times and rested the whole shop for a minute. */
const RATE_CODES = new Set([40100, 36009002]);
/** What TikTok said when it refused (kept 30 days in tiktok_api_refusals, to tell an app, endpoint
 *  or advertiser limit apart). The message is TikTok's text: no token, no buyer data. */
export type RefusalInfo = { status: number; code: number | null; message: string; requestId: string | null };
function noteRefusal(api: TtApi, endpoint: string, scope: string | null, info?: RefusalInfo, kind: string | null = null) {
  const { bid, lane } = currentCtx();
  db.prepare(
    `INSERT INTO tiktok_api_refusals (api, endpoint, scope, brand_user_id, lane, status, code, message, request_id, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .run(api, endpoint, scope, bid, lane, info?.status ?? null, info?.code ?? null, (info?.message ?? "").slice(0, 300), info?.requestId ?? null, kind)
    .catch(() => null);
}
const RATE_RX = /too many requests|rate.?limit|frequen|qps|request limit/i;
export const isRateLimit = (status: number, code: unknown, message: unknown) =>
  status === 429 || RATE_CODES.has(Number(code)) || RATE_RX.test(String(message ?? ""));

/**
 * Runs one TikTok call under the limits. `call` does the request and reports whether TikTok
 * answered "rate limited" (plus Retry-After); anything else it returns or throws passes through.
 * `path` is the endpoint, for the call counter (each HTTP attempt counts, retries included).
 */
export async function ttLimited<T>(
  api: TtApi, scope: string | null,
  call: () => Promise<{ limited: true; retryAfter: number | null; info?: RefusalInfo } | { limited: false; value: T }>,
  path = "?", kind: string | null = null
): Promise<T> {
  const endpoint = endpointKey(path);
  const grp = groupOf(api, endpoint);
  const own = OWN_GAP[endpoint];
  const coolScope = scope && own ? `${scope}@${endpoint}` : scope;
  for (let attempt = 0; ; attempt++) {
    const until = await cooledUntil(api, coolScope);
    if (until > Date.now()) throw new RateLimited();
    // Every attempt (retries too) takes its turn in the shared budget.
    if (await overDailyQuota(api, TIER[currentCtx().lane], grp)) throw new DailyPaused();
    if (grp) await acquire(grp, await groupConfig(grp), currentCtx());
    await pace(`${api}:app`, APP_GAP);
    if (own) await pace(`${api}:${endpoint}`, own);
    const release = scope ? await inFlight(`${api}:${scope}`) : null;
    if (scope) await pace(`${api}:${scope}`, SCOPE_GAP);
    let r: Awaited<ReturnType<typeof call>>;
    try {
      r = await call();
    } catch (e) {
      release?.();
      tallyCall(api, endpoint, false, kind);
      await maybeFlush();
      throw e;
    }
    release?.();
    tallyCall(api, endpoint, r.limited, kind);
    await maybeFlush();
    if (!r.limited) return r.value;
    await countHit(api);
    noteRefusal(api, endpoint, scope, r.info, kind);
    if (grp) await lowerFuse(grp);
    if (attempt >= MAX_RETRIES) {
      await cool(api, coolScope, r.retryAfter ?? DEFAULT_COOL_S);
      throw new RateLimited();
    }
    const wait = r.retryAfter != null ? r.retryAfter * 1000 : 800 * 2 ** attempt + Math.random() * 400;
    if (wait > MAX_WAIT_MS) {
      // TikTok asks for longer than a run can wait: cool the scope and move on.
      await cool(api, coolScope, wait / 1000);
      throw new RateLimited();
    }
    await sleep(wait);
  }
}
