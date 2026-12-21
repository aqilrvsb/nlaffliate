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
 * 20 QPS / 1,200 QPM / 1,728,000 QPD per app. /gmv_max/report/get/ has its own endpoint cap,
 * last measured at 240/min / 8/s (Basic) — treated as the limit until real demand proves more.
 * The three Marketing API groups share the app fuse: report + write + other ≤ 1,140/min, 19/s.
 * shop:analytics — no documented TikTok limit; our cap stays at 600/min, 10/s.
 * A refusal on ads:report lowers that fuse by 10% (settings "tt_fuse", read every 30 s); the
 * admin "Penggunaan API" card shows and resets it. */
type Group = { perMin: number; perSec: number; tierCaps: number[]; ownCaps: number[] };
export const TT_LIMITS = {
  app: { perMin: 1200, perSec: 20, perDay: 1_728_000 },
  report: { perMin: 240, perSec: 8 },
} as const;
const FUSE = 0.95;
const fuse = (n: number) => Math.floor(n * FUSE);
const flat = (n: number) => [n, n, n, n];
const fused = (perMin: number, perSec: number): Group => ({ perMin, perSec, tierCaps: flat(perMin), ownCaps: flat(perMin) });
const APP_MIN = fuse(TT_LIMITS.app.perMin);          // 1,140
const APP_SEC = fuse(TT_LIMITS.app.perSec);          // 19
const REPORT_MIN = fuse(TT_LIMITS.report.perMin);    // 228
const REPORT_SEC = fuse(TT_LIMITS.report.perSec);    // 7
const WRITE_MIN = 30, WRITE_SEC = 2;
export const QPD_FUSE = fuse(TT_LIMITS.app.perDay);  // 1,641,600
export const GROUPS: Record<string, Group> = {
  "ads:report": fused(REPORT_MIN, REPORT_SEC),
  // Ads WRITES (lib/adsWrite.ts): only human clicks, at most 30 a minute app-wide.
  "ads:write": fused(WRITE_MIN, WRITE_SEC),
  // Every other Marketing API call: what is left of the app fuse.
  "ads:other": fused(APP_MIN - REPORT_MIN - WRITE_MIN, APP_SEC - REPORT_SEC - WRITE_SEC),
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
let overridesRead = 0;
async function readOverrides(force = false): Promise<Record<string, FuseOverride>> {
  if (force || Date.now() - overridesRead > 30_000) {
    overridesRead = Date.now();
    try {
      const v = await getSetting("tt_fuse");
      overrides = v ? JSON.parse(v) : {};
    } catch {
      /* keep the last known */
    }
  }
  return overrides;
}
/** The group's fuse now (base, or the override). */
export async function groupConfig(grp: string): Promise<Group> {
  const o = (await readOverrides())[grp];
  return o && o.perMin > 0 && o.perSec > 0 ? fused(o.perMin, o.perSec) : GROUPS[grp];
}
export async function fuseOverrides() {
  return readOverrides(true);
}
/** TikTok refused a fused report call: lower that fuse by 10% (at most every 10 min, never under 100/min). */
async function lowerFuse(grp: string) {
  if (grp !== "ads:report") return;
  const cur = await readOverrides(true);
  const o = cur[grp];
  if (o && Date.now() - Date.parse(o.at) < 10 * 60_000) return;
  const g = await groupConfig(grp);
  const next = { ...cur, [grp]: { perMin: Math.max(100, Math.floor(g.perMin * 0.9)), perSec: Math.max(2, Math.floor(g.perSec * 0.9)),
    at: new Date().toISOString(), why: "40100" } };
  await setSetting("tt_fuse", JSON.stringify(next)).catch(() => null);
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
let dayCalls = { at: 0, n: 0 };
async function overDailyQuota(api: TtApi, tier: number): Promise<boolean> {
  if (api !== "ads" || tier === 0) return false;
  if (Date.now() - dayCalls.at > 60_000) {
    dayCalls.at = Date.now();
    const r = await db
      .prepare("SELECT COALESCE(SUM(n), 0)::int AS n FROM tiktok_api_calls_day WHERE day = (now() AT TIME ZONE 'UTC')::date AND api = 'ads'")
      .get<{ n: number }>()
      .catch(() => null);
    if (r) dayCalls.n = Number(r.n) || 0;
  }
  return dayCalls.n >= QPD_FUSE;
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

function tallyCall(api: TtApi, endpoint: string, limited: boolean) {
  const m = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const { bid, lane } = currentCtx();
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
  tally = new Map();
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
           INSERT INTO tiktok_api_calls_day (day, api, n, limited)
           SELECT (m AT TIME ZONE 'UTC')::date, a, SUM(n), SUM(l) FROM x GROUP BY 1, 2
           ON CONFLICT (day, api) DO UPDATE
             SET n = tiktok_api_calls_day.n + EXCLUDED.n, limited = tiktok_api_calls_day.limited + EXCLUDED.limited`
        )
        .run(JSON.stringify(rows));
      if (Date.now() - lastPrune > 3_600_000) {
        lastPrune = Date.now();
        await db.prepare(`DELETE FROM tiktok_api_calls WHERE minute < now() - make_interval(days => ?)`).run(KEEP_DAYS);
        await db.prepare(`DELETE FROM tiktok_api_calls_day WHERE day < (now() AT TIME ZONE 'UTC')::date - 90`).run();
      }
    } catch {
      // Put the counts back (merged with anything counted meanwhile); cap so a dead DB can't grow it forever.
      for (const r of rows) {
        if (tally.size >= 2_000) break;
        const k = `${r.m}|${r.a}|${r.e}|${r.b}|${r.ln}`;
        const t = tally.get(k);
        if (t) { t.n += r.n; t.l += r.l; } else tally.set(k, r);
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

/** Retry-After in seconds (header is seconds or an HTTP date), or null. */
export function retryAfterSecs(h: string | null): number | null {
  if (!h) return null;
  const n = Number(h);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, (t - Date.now()) / 1000) : null;
}

// HTTP 429; TikTok's rate-limit codes — 40100 Marketing API "requests made too frequently",
// 36009004 Shop API "too many requests" (the two code spaces don't overlap); or TikTok's own
// wording ("Too many requests", "request frequency exceeds the limit", QPS / rate limit).
const RATE_CODES = new Set([40100, 36009004]);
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
  call: () => Promise<{ limited: true; retryAfter: number | null } | { limited: false; value: T }>,
  path = "?"
): Promise<T> {
  const endpoint = endpointKey(path);
  const grp = groupOf(api, endpoint);
  for (let attempt = 0; ; attempt++) {
    const until = await cooledUntil(api, scope);
    if (until > Date.now()) throw new RateLimited();
    // Every attempt (retries too) takes its turn in the shared budget.
    if (await overDailyQuota(api, TIER[currentCtx().lane])) throw new RateLimited();
    if (grp) await acquire(grp, await groupConfig(grp), currentCtx());
    await pace(`${api}:app`, APP_GAP);
    if (scope) await pace(`${api}:${scope}`, SCOPE_GAP);
    let r: Awaited<ReturnType<typeof call>>;
    try {
      r = await call();
    } catch (e) {
      tallyCall(api, endpoint, false);
      await maybeFlush();
      throw e;
    }
    tallyCall(api, endpoint, r.limited);
    await maybeFlush();
    if (!r.limited) return r.value;
    await countHit(api);
    if (grp) await lowerFuse(grp);
    if (attempt >= MAX_RETRIES) {
      await cool(api, scope, r.retryAfter ?? DEFAULT_COOL_S);
      throw new RateLimited();
    }
    const wait = r.retryAfter != null ? r.retryAfter * 1000 : 800 * 2 ** attempt + Math.random() * 400;
    if (wait > MAX_WAIT_MS) {
      // TikTok asks for longer than a run can wait: cool the scope and move on.
      await cool(api, scope, wait / 1000);
      throw new RateLimited();
    }
    await sleep(wait);
  }
}
