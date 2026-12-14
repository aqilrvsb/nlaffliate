import db from "@/lib/db";

/**
 * TikTok rate limits, shared by the Marketing API (ads) and Shop API clients.
 *
 *  - Pacing: in this process, calls of one scope (an advertiser / a shop) are spaced SCOPE_GAP ms
 *    apart and every call of the API APP_GAP ms apart, so a sync never bursts.
 *  - Rate-limit answer (HTTP 429 / "too many requests"): wait Retry-After (capped) and retry at
 *    most twice; after that the scope is cooled down for every run (tiktok_rate_limits), so other
 *    runs fail fast for that scope instead of adding to a retry storm. Other scopes go on.
 *  - Every rate-limit answer is counted per hour per API (tiktok_rate_hits) for monitoring.
 *  - Every HTTP attempt is counted per minute per endpoint (tiktok_api_calls): calls/day, peak/min.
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
type Tally = { m: string; a: TtApi; e: string; n: number; l: number };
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
  const k = `${m}|${api}|${endpoint}`;
  const t = tally.get(k) ?? { m, a: api, e: endpoint, n: 0, l: 0 };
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
          `INSERT INTO tiktok_api_calls (minute, api, endpoint, n, limited)
           SELECT (x->>'m')::timestamptz, x->>'a', x->>'e', (x->>'n')::int, (x->>'l')::int
           FROM jsonb_array_elements(?::text::jsonb) x
           ON CONFLICT (minute, api, endpoint) DO UPDATE
             SET n = tiktok_api_calls.n + EXCLUDED.n, limited = tiktok_api_calls.limited + EXCLUDED.limited`
        )
        .run(JSON.stringify(rows));
      if (Date.now() - lastPrune > 3_600_000) {
        lastPrune = Date.now();
        await db.prepare(`DELETE FROM tiktok_api_calls WHERE minute < now() - make_interval(days => ?)`).run(KEEP_DAYS);
      }
    } catch {
      // Put the counts back (merged with anything counted meanwhile); cap so a dead DB can't grow it forever.
      for (const r of rows) {
        if (tally.size >= 2_000) break;
        const k = `${r.m}|${r.a}|${r.e}`;
        const t = tally.get(k);
        if (t) { t.n += r.n; t.l += r.l; } else tally.set(k, r);
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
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
  for (let attempt = 0; ; attempt++) {
    const until = await cooledUntil(api, scope);
    if (until > Date.now()) throw new RateLimited();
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
