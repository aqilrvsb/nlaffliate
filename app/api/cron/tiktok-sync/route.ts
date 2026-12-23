import { NextResponse } from "next/server";
import db from "@/lib/db";
import { flushApiCalls, groupConfig, pruneRateTables, recoverFuse, reportDayState } from "@/lib/ttLimit";
import { getSetting } from "@/lib/settings";
import { CRE_DRAIN_BRAND_MS, CRE_DRAIN_SLOT_MS, creDrainOrder, gapActiveBrand, repairDue, syncBrand } from "@/lib/tiktokSync";
import { reconDue, reconWindow, runSpendRecon } from "@/lib/spendRecon";
import { claimRedoLease, markRedo, nextRedoWindow, redoPending, redoSlotOpen, releaseRedoLease } from "@/lib/reconRedo";
import { syncShop } from "@/lib/tiktokShopSync";
import { brandsOnAir, pullLiveNow } from "@/lib/livePull";
import { refreshBrandAgg, staleAggBrands } from "@/lib/brandAgg";
import { evaluateAlerts, pruneHealth, recordSync } from "@/lib/syncHealth";
import { evaluateApiLimits, rollupUsage } from "@/lib/apiUsage";
import { LEVELS, atLeast, currentLevel, pruneDbHealth, sampleDbHealth, type Level } from "@/lib/dbHealth";
import { runRetention, type RetentionResult } from "@/lib/retention";
import { runCreativeRollup, type RollupResult } from "@/lib/creativeMonthly";
import { ADS_CADENCE_SQL, waRetryOutcome, watchdogPass } from "@/lib/watchdog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Supabase pg_cron + pg_net call this URL:
 *   (none)      every 2 min  — full sync, spread out: each connection is synced about every 10 min
 *               (due 8 min after its last sync), but one slot takes at most ~1/5 of all connections
 *               and ~100 GMV Max report calls (each brand's measured calls per cycle), so a cycle's
 *               calls are spread over 5 slots instead of one burst at :x0 (that burst ran into the
 *               shared per-minute budget and made runs fail as "rate"). The dispatcher hands each
 *               worker its own jobs, heaviest first, so a big brand starts at the top of a run.
 *   ?live=1     every 2 min  — brands with a LIVE on air: today's LIVEs (LIVE Sekarang)
 *   ?history=1  every 10 min — creative checks + the 90-day back-fill of new connections; between
 *               01:00 and 07:00 MYT the dispatcher also runs one week of each open repair job,
 *               and from 07:00 MYT the daily spend check of each brand (lib/spendRecon.ts)
 *
 * Scale-out: the call that pg_cron makes is the dispatcher. It counts the due work and starts
 * up to MAX_WORKERS-1 extra workers (the same URL with &worker=N, same secret), each its own
 * function run with its own time budget, then works itself and gathers their results. Every
 * worker takes jobs from one fair queue — (brand, source) synced longest ago first; per-brand
 * DB locks (sync_lock_until) keep two workers off the same brand — so with 10–30 brands every
 * brand still gets its turn each cycle, and one slow or failing brand only costs its own job.
 * Each job is logged in brand_sync_runs (duration, how stale it was when picked, error).
 * After each job the brand's pre-aggregates (lib/brandAgg.ts) are brought up to date, and the
 * dispatcher finishes with a catch-up pass over brands whose data moved outside the cron
 * (e.g. "Muat semula"). Until then the Brand reads simply compute from the source tables.
 * Auth: `Authorization: Bearer <secret>` where the secret is env CRON_SECRET or the `cron_secret` setting.
 */
type Kind = "full" | "live" | "history";
const BUDGET_MS = 48_000;
const MAX_WORKERS = 5;
/** Full-sync lane only: up to this many workers per 2-min slot (load-tested at 60 and 100 brands); LIVE / history keep
 *  MAX_WORKERS, and so does the full lane while the database is amber or worse (lib/dbHealth.ts). */
const MAX_FULL_WORKERS = 10;
/** One full-sync worker is kept for TikTok Shop jobs so they never queue behind GMV Max jobs (up to this many; the rest share). */
const SHOP_RESERVED_JOBS = 9;
/** Jobs one worker gets through per run (sizing only). */
const PER_WORKER: Record<Kind, number> = { full: 4, live: 5, history: 1 };
/** The full-sync cron fires every 2 min: 5 slots per 10-minute cycle. */
const FULL_SLOTS = 5;

/**
 * GMV Max report calls one slot's jobs may use together (slotAdsBudget, sized from the rate tier since
 * Premium, 22 Dec 2026; it was a fixed 100). A job that would overshoot waits for the next slot (2 min),
 * where it is first in line.
 */
/** Floor (one ordinary brand) and ceiling (about 90 report calls per full-lane worker inside one 48-s run). */
const SLOT_MIN_CALLS = 40;
const SLOT_MAX_CALLS = 90 * MAX_FULL_WORKERS;
/** Per-minute room kept for brand pages and buttons on top of the measured LIVE peak. */
const UI_RESERVE_PER_MIN = 60;
/** Share of the sync lanes' daily room the full-sync slots may plan with (rules, freshness and the
 *  spend check use the same lane). */
const FULL_DAY_SHARE = 0.8;
type SlotBudget = { calls: number; minute: number; day: number; live_peak: number; used: number; paused: boolean };
/**
 * This slot's report-call budget: the smaller of
 *  - minute room: the report fuse − the LIVE / page peak per minute of the last hour − UI_RESERVE_PER_MIN
 *    (a slot's calls land within about one minute);
 *  - day room: what the sync lanes may still use today (90% guard), less what LIVE / pages are expected to
 *    take beyond their own 10% before the UTC reset at that hour's pace, spread over the slots left, × FULL_DAY_SHARE.
 * Clamped to SLOT_MIN_CALLS..SLOT_MAX_CALLS. paused = the daily guard has stopped the sync lane until 08:00 MYT.
 */
async function slotAdsBudget(): Promise<SlotBudget> {
  const g = await groupConfig("ads:report");
  const day = await reportDayState();
  const live = await db
    .prepare(
      `SELECT COALESCE(MAX(n), 0)::int AS peak, COALESCE(SUM(n), 0)::int AS hour FROM (
         SELECT minute, SUM(grants) AS n FROM tt_rate_stats
          WHERE grp = 'ads:report' AND tier = 0 AND minute > now() - interval '60 minutes' GROUP BY 1) x`
    )
    .get<{ peak: number; hour: number }>()
    .catch(() => null);
  const peak = Number(live?.peak ?? 0);
  const minute = Math.max(0, g.perMin - peak - UI_RESERVE_PER_MIN);
  const now = new Date();
  const msLeft = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
  const slotsLeft = Math.max(1, Math.ceil(msLeft / 120_000));
  const liveRest = (Number(live?.hour ?? 0) / 60) * (msLeft / 60_000);
  const dayLeft = day.dayFuse - day.used - Math.max(0, liveRest - (day.perDay - day.dayFuse));
  const dayRoom = Math.max(0, Math.floor((dayLeft / slotsLeft) * FULL_DAY_SHARE));
  const calls = Math.max(SLOT_MIN_CALLS, Math.min(SLOT_MAX_CALLS, minute, dayRoom));
  return { calls, minute, day: dayRoom, live_peak: peak, used: day.used, paused: day.paused };
}
/** Calls assumed for a brand with no recent measurement. */
const DEFAULT_ADS_CALLS = 40;
/** Least time left in a run to start a job (else it stays due and leads the next slot). */
const MIN_START_MS = { ads: 34_000, shop: 12_000 } as const;

type FullJob = { src: "ads" | "shop"; bid: number; wait_s: number | null; locked: boolean; demo: boolean };
const jobKey = (j: { src: string; bid: number }) => `${j.src}:${j.bid}`;
/** "ads:112,shop:120" (a worker's assigned jobs) → jobs; wait_s / locked are re-read when run. */
const parseJobs = (v: string | null): FullJob[] =>
  (v ?? "").split(",").map((x) => x.split(":")).filter(([src, bid]) => (src === "ads" || src === "shop") && Number(bid) > 0)
    .map(([src, bid]) => ({ src: src as "ads" | "shop", bid: Number(bid), wait_s: null, locked: false, demo: false }));

/**
 * Each brand's GMV Max report calls per full-sync job: its largest run of the last 70 minutes
 * (a run fits inside its 2-minute slot; runs grow through the day as rooms and creatives add up,
 * and a run cut short undercounts, so the recent maximum is the safe size).
 */
async function adsCallEstimate(): Promise<Map<number, number>> {
  const rows = await db
    .prepare(
      `SELECT brand_user_id AS b, MAX(n)::int AS n FROM (
         SELECT brand_user_id, floor(extract(epoch FROM minute) / 120) AS slot, SUM(grants) AS n
           FROM tt_rate_stats
          WHERE grp = 'ads:report' AND tier = 1 AND minute > now() - interval '70 minutes'
          GROUP BY 1, 2) x
        GROUP BY 1`
    )
    .all<{ b: number; n: number }>()
    .catch(() => []);
  return new Map(rows.map((r) => [Number(r.b), Number(r.n)]));
}

/**
 * This slot's jobs, oldest first: at most fullSlotCap() jobs, and GMV Max jobs only while their
 * estimated report calls fit slotAdsBudget() (the first one always goes) — none while the daily guard
 * has paused the sync lane (until the UTC reset, 08:00 MYT; TikTok Shop jobs go on). Then split over workers
 * by estimated time, heaviest first, so every big GMV Max job starts at the top of a run.
 */
async function planFullSlot(maxWorkers = MAX_FULL_WORKERS): Promise<{ jobs: FullJob[][]; calls: number; budget?: SlotBudget }> {
  const free = (await dueFull()).filter((j) => !j.locked);
  const cap = await fullSlotCap();
  const est = await adsCallEstimate();
  const budget = await slotAdsBudget();
  const calls = (j: FullJob) => (j.src !== "ads" || j.demo ? 0 : est.get(j.bid) ?? DEFAULT_ADS_CALLS);
  const picked: FullJob[] = [];
  let total = 0;
  for (const j of free) {
    if (picked.length >= cap) break;
    if (budget.paused && j.src === "ads" && !j.demo) continue;
    const n = calls(j);
    if (n > 0 && total > 0 && total + n > budget.calls) continue;
    total += n;
    picked.push(j);
  }
  const cost = (j: FullJob) => (j.src === "ads" ? 2_000 + calls(j) * 350 : 4_000);
  // Reserved shop worker: when the slot has both kinds, the first SHOP_RESERVED_JOBS shop jobs get a list of their own.
  const shopJobs = picked.filter((j) => j.src === "shop");
  const reserve = shopJobs.length > 0 && picked.length > shopJobs.length ? shopJobs.slice(0, SHOP_RESERVED_JOBS) : [];
  const pool = picked.filter((j) => !reserve.includes(j));
  const n = Math.min(maxWorkers - (reserve.length ? 1 : 0), Math.max(1, pool.length));
  const lists: FullJob[][] = Array.from({ length: n }, () => []);
  const load = new Array<number>(n).fill(0);
  for (const j of [...pool].sort((a, b) => cost(b) - cost(a))) {
    const k = load.indexOf(Math.min(...load));
    lists[k].push(j);
    load[k] += cost(j);
  }
  if (reserve.length) { lists.push(reserve); load.push(reserve.reduce((s, j) => s + cost(j), 0)); }
  // The dispatcher (list 0) also does housekeeping and the catch-up pass: give it the lightest list.
  const order = lists.map((l, i) => i).sort((a, b) => load[a] - load[b]);
  return { jobs: order.map((i) => lists[i]), calls: total, budget };
}

/** Most full-sync jobs one slot may run: a fifth of all connections (+1), at least 4. */
async function fullSlotCap(): Promise<number> {
  const r = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM tiktok_ads_connections)
             + (SELECT COUNT(*) FROM tiktok_shop_connections WHERE demo OR access_token_enc IS NOT NULL) AS n`
    )
    .get<{ n: number }>()
    .catch(() => null);
  return Math.max(4, Math.ceil(Number(r?.n ?? 0) / FULL_SLOTS) + 1);
}

type JobResult = {
  brand: number; source: string; ok: boolean; ms: number;
  error?: string; rooms?: number; pulled?: boolean; changed?: boolean;
  /** The daily guard paused it (not a failure). */
  paused?: boolean;
  /** Pre-aggregate refresh after the job: "built 840ms", "fresh", "locked", "moved"… */
  agg?: string;
  /** A spend re-check (lib/reconRedo.ts): its days, and the rows written. */
  redo?: string; recon_rows?: number;
};

/** Bring a brand's pre-aggregates up to date when there is time left in this run. */
async function aggAfter(bid: number, t0: number, budget: number): Promise<string | undefined> {
  if (budget - (Date.now() - t0) < 8_000) return "no-time";
  const r = await refreshBrandAgg(bid).catch((e) => ({ built: false, reason: String(e?.message || e).slice(0, 120), ms: 0 }));
  return r.built ? `built ${r.ms}ms${"window" in r && r.window && r.window !== "all" ? ` from ${r.window}` : " all"}` : r.reason;
}

/** Dispatcher's last step: brands whose pre-aggregate no longer matches their data. */
async function aggCatchUp(t0: number, budget: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const stale = await staleAggBrands().catch(() => [] as number[]);
  for (const bid of stale) {
    if (budget - (Date.now() - t0) < 10_000) break;
    const s = Date.now();
    const agg = await aggAfter(bid, t0, budget);
    out.push({ brand: bid, source: "agg", ok: agg !== undefined && !/error|timeout/i.test(agg), ms: Date.now() - s, agg });
  }
  return out;
}

async function logRun(bid: number, source: string, worker: number, waitS: number | null, ms: number, ok: boolean, error?: string) {
  await db
    .prepare("INSERT INTO brand_sync_runs (brand_user_id, source, worker, wait_s, ms, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(bid, source, worker, waitS, Math.round(ms), ok, error ? error.slice(0, 300) : null)
    .catch(() => null);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Spread brands inside the minute: a brand's first TikTok call waits until t0 + (its hash % spread),
 *  so every cron tick no longer bursts at second :00 (refusals clustered there, 19–21 Dec). */
async function startOffset(bid: number, t0: number, spreadMs: number) {
  const h = ((bid * 2654435761) >>> 0) % spreadMs;
  const wait = t0 + h - Date.now();
  if (wait > 0) await sleep(wait);
}

/** Full-sync cadence while a LIVE is on air (setting sync_onair_min, default 15; the 2-minute LIVE lane keeps its rooms fresh). */
async function onAirMinutes(): Promise<number> {
  return Math.min(30, Math.max(5, Number(await getSetting("sync_onair_min").catch(() => null)) || 15));
}

/** Due full-sync jobs, oldest first: GMV Max connections and TikTok Shop connections in one queue. */
async function dueFull(): Promise<FullJob[]> {
  const onAirMin = await onAirMinutes();
  const rows = await db
    .prepare(
      `SELECT * FROM (
         SELECT 'ads' AS src, brand_user_id AS bid, demo, last_sync_at,
                (sync_lock_until IS NOT NULL AND sync_lock_until > now()) AS locked,
                EXTRACT(EPOCH FROM now() - last_sync_at)::int AS wait_s
           FROM tiktok_ads_connections c
          WHERE (demo OR access_token_enc IS NOT NULL)
            -- Adaptive cadence (GMV Max report quota): 15 min while a LIVE is on air (sync_onair_min; the
            -- 2-minute pass keeps its rooms fresh), 15 min while the totals still move, else 30 min by day and
            -- 60 min at night (00:00–07:00 MYT). Demo brands (no TikTok call) keep 8 min. (lib/watchdog.ts ADS_CADENCE_SQL)
            AND (last_sync_at IS NULL OR last_sync_at < now() - ${ADS_CADENCE_SQL})
         UNION ALL
         SELECT 'shop', brand_user_id, demo, last_sync_at,
                (sync_lock_until IS NOT NULL AND sync_lock_until > now()),
                EXTRACT(EPOCH FROM now() - last_sync_at)::int
           FROM tiktok_shop_connections
          WHERE (demo OR access_token_enc IS NOT NULL)
            AND (last_sync_at IS NULL OR last_sync_at < now() - interval '8 minutes')) q
        ORDER BY demo, last_sync_at NULLS FIRST, src
        LIMIT 60`
    )
    .all<{ src: "ads" | "shop"; bid: number; locked: boolean; wait_s: number | null; demo: boolean }>(onAirMin);
  return rows.map((r) => ({ src: r.src, bid: Number(r.bid), locked: !!r.locked, demo: !!r.demo, wait_s: r.wait_s == null ? null : Number(r.wait_s) }));
}

async function historyTodo(): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_ads_connections
        WHERE NOT demo AND access_token_enc IS NOT NULL
        ORDER BY history_status IN ('pending', 'running') DESC, brand_user_id`
    )
    .all<{ brand_user_id: number }>();
  const ids = rows.map((r) => Number(r.brand_user_id));
  // The brand whose gap is re-read tonight (lib/tiktokSync pullGap) goes first, so its run gets the slot's time.
  const gap = await gapActiveBrand().catch(() => null);
  return gap && ids.includes(gap) ? [gap, ...ids.filter((b) => b !== gap)] : ids;
}

async function countDue(kind: Kind): Promise<number> {
  if (kind === "live") return (await brandsOnAir()).length;
  if (kind === "history") {
    const r = await db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE history_status IN ('pending', 'running'))::int AS n FROM tiktok_ads_connections
          WHERE NOT demo AND access_token_enc IS NOT NULL`
      )
      .get<{ n: number }>();
    return r?.n ?? 0;
  }
  return (await dueFull()).filter((j) => !j.locked).length;
}

async function workFull(worker: number, t0: number, assigned: FullJob[], light = false): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const pending = [...assigned];
  while (pending.length) {
    const left = BUDGET_MS - (Date.now() - t0);
    const due = new Map((await dueFull()).map((j) => [jobKey(j), j]));
    // Next assigned job that is still due, free, and has the time it needs (jobs synced
    // meanwhile, e.g. by "Muat semula", are simply dropped).
    const idx = pending.findIndex((j) => {
      const d = due.get(jobKey(j));
      return !!d && !d.locked && left >= MIN_START_MS[j.src];
    });
    if (idx < 0) {
      // Only locked jobs left (usually a LIVE pull, a few seconds): wait for them, while time allows.
      const waiting = pending.some((j) => due.get(jobKey(j))?.locked && left >= MIN_START_MS[j.src] + 2_000);
      if (!waiting) break;
      await sleep(2_000);
      continue;
    }
    const job = due.get(jobKey(pending.splice(idx, 1)[0]))!;
    if (job.src === "ads") await startOffset(job.bid, t0, 20_000);
    const s = Date.now();
    const r: { ok: boolean; skipped?: boolean; error?: string; rooms?: number; paused?: boolean } = job.src === "ads"
      ? await syncBrand(job.bid, Math.min(44_000, left - 3_000), "full", { light }).catch((e) => ({ ok: false, rooms: 0, error: String(e?.message || e) }))
      : await syncShop(job.bid, Math.min(30_000, left - 4_000), "full", { light }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (r.skipped) {
      // Another worker (or a LIVE pull) took it a moment ago.
      await sleep(300);
      continue;
    }
    const ms = Date.now() - s;
    await logRun(job.bid, job.src, worker, job.wait_s, ms, r.ok, r.paused ? "paused: daily guard" : r.error);
    out.push({ brand: job.bid, source: job.src, ok: r.ok, ms, rooms: r.rooms, error: r.error, paused: r.paused || undefined,
      agg: await aggAfter(job.bid, t0, BUDGET_MS) });
  }
  return out;
}

async function workLive(worker: number, t0: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const list = await brandsOnAir();
  // Each worker starts at its own offset; pullLiveNow's per-brand claim makes the others skip it.
  const order = [...list.slice(worker), ...list.slice(0, worker)];
  for (const bid of order) {
    if (BUDGET_MS - (Date.now() - t0) < 14_000) break;
    await startOffset(bid, t0, 15_000);
    if (BUDGET_MS - (Date.now() - t0) < 14_000) break;
    const s = Date.now();
    const r = await pullLiveNow(bid, 20_000).catch(() => null);
    if (!r || !r.pulled) continue;
    const ms = Date.now() - s;
    await logRun(bid, "live", worker, null, ms, true);
    out.push({ brand: bid, source: "live", ok: true, ms, pulled: r.pulled, changed: r.changed, agg: await aggAfter(bid, t0, BUDGET_MS) });
  }
  return out;
}

async function workHistory(worker: number, t0: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const todo = await historyTodo();
  const order = [...todo.slice(worker), ...todo.slice(0, worker)];
  let gapRan = false;
  for (const bid of order) {
    const remaining = 50_000 - (Date.now() - t0);
    if (remaining < 15_000) break;
    const s = Date.now();
    const r: { ok: boolean; skipped?: boolean; error?: string; paused?: boolean; gap_ran?: boolean } =
      await syncBrand(bid, Math.min(44_000, remaining - 4_000), "history")
        .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (r.gap_ran) gapRan = true;
    if (r.skipped) continue;
    const ms = Date.now() - s;
    await logRun(bid, "history", worker, null, ms, r.ok, r.paused ? "paused: daily guard" : r.error);
    out.push({ brand: bid, source: "history", ok: r.ok, ms, error: r.error, paused: r.paused || undefined, agg: await aggAfter(bid, t0, 50_000) });
  }
  // Creative backlog drain (lib/tiktokSync, B2): only in a slot where no gap re-pull ran, and only after every brand's
  // own pass above, so it never takes their time. Least-recently drained brand first; at most CRE_DRAIN_BRAND_MS per
  // brand and CRE_DRAIN_SLOT_MS per slot, leaving DRAIN_RESERVE_MS of the slot's 50 s for the agg catch-up after it.
  // A rate refusal or the daily guard ends it (the drain itself also stops at database amber).
  if (!gapRan && worker === 0) {
    let drainLeft = CRE_DRAIN_SLOT_MS;
    for (const bid of await creDrainOrder().catch(() => [] as number[])) {
      const remaining = 50_000 - (Date.now() - t0);
      const cap = Math.min(CRE_DRAIN_BRAND_MS, drainLeft, remaining - DRAIN_RESERVE_MS);
      if (cap < 5_000) break;
      const s = Date.now();
      const r: { ok: boolean; skipped?: boolean; error?: string; paused?: boolean; drained_ms?: number; limited?: boolean } =
        await syncBrand(bid, Math.min(44_000, remaining - 4_000), "history", { drainOnly: true, drainMs: cap })
          .catch((e) => ({ ok: false, error: String(e?.message || e) }));
      const ms = Date.now() - s;
      drainLeft -= ms;
      if (!r.skipped && (r.drained_ms || r.error)) {
        await logRun(bid, "drain", worker, null, ms, r.ok, r.error);
        out.push({ brand: bid, source: "drain", ok: r.ok, ms, error: r.error, paused: r.paused || undefined });
      }
      if (r.limited || r.paused) break;
    }
  }
  return out;
}
/** History slot: time the creative drain leaves at the end of the slot's 50 s (aggCatchUp needs 10 s of it). */
const DRAIN_RESERVE_MS = 14_000;

/**
 * Repair jobs (tiktok_repair_jobs): 01:00–07:00 MYT only, dispatcher only, lowest priority in the
 * shared budget. Skipped this slot when report/get already ran over 120 calls/min in the last
 * 5 minutes (the night's other slots, or the next night, pick it up).
 */
async function workRepair(t0: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const hour = (new Date().getUTCHours() + 8) % 24;
  if (hour < 1 || hour >= 7) return out;
  const busy = await db
    .prepare(
      `SELECT COUNT(*)::int AS n FROM tt_rate_tickets
        WHERE grp = 'ads:report' AND granted_at > now() - interval '5 minutes'`
    )
    .get<{ n: number }>()
    .catch(() => null);
  if ((busy?.n ?? 0) > 600) return out;
  for (const bid of await repairDue().catch(() => [] as number[])) {
    const remaining = 50_000 - (Date.now() - t0);
    if (remaining < 15_000) break;
    const s = Date.now();
    const before = await weeksDone(bid);
    const r: { ok: boolean; skipped?: boolean; error?: string } = await syncBrand(bid, Math.min(34_000, remaining - 10_000), "repair")
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (r.skipped) continue;
    const ms = Date.now() - s;
    await logRun(bid, "repair", 0, null, ms, r.ok, r.error);
    out.push({ brand: bid, source: "repair", ok: r.ok, ms, error: r.error });
    // A week just finished: re-check its spend at once (Semakan Data turns green when it worked).
    const after = await weeksDone(bid);
    if (after && before && after.weeks > before.weeks && after.prev) {
      const left = 50_000 - (Date.now() - t0);
      if (left > 12_000) {
        const to = after.prev.to < after.job_to ? after.prev.to : after.job_to;
        // markRun false: the day's own daily check (tiktok_recon_runs) still runs.
        await runSpendRecon(bid, after.prev.from, to, left - 4_000, { markRun: false }).catch(() => null);
      }
    }
  }
  return out;
}

/** Weeks a brand's open/last repair job has finished, and the range of the last one. */
async function weeksDone(bid: number) {
  const r = await db
    .prepare(
      `SELECT weeks_done, to_char(cursor - 7, 'YYYY-MM-DD') AS f, to_char(cursor - 1, 'YYYY-MM-DD') AS t,
              to_char(to_date, 'YYYY-MM-DD') AS job_to
         FROM tiktok_repair_jobs WHERE brand_user_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get<{ weeks_done: number; f: string | null; t: string | null; job_to: string }>(bid)
    .catch(() => null);
  if (!r) return null;
  return { weeks: Number(r.weeks_done) || 0, job_to: r.job_to, prev: r.f && r.t ? { from: r.f, to: r.t } : null };
}

/** Daily spend check (admin "Semakan Data"), dispatcher only, sync priority: a few brands per slot. */
async function workRecon(t0: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  for (const bid of await reconDue().catch(() => [] as number[])) {
    const remaining = 50_000 - (Date.now() - t0);
    if (remaining < 20_000) break;
    const s = Date.now();
    const { from, to } = reconWindow();
    const r = await runSpendRecon(bid, from, to, Math.min(35_000, remaining - 5_000))
      .catch((e) => ({ rows: 0, error: String(e?.message || e).slice(0, 200) }));
    const ms = Date.now() - s;
    await logRun(bid, "recon", 0, null, ms, !r.error, r.error);
    await recordSync(bid, "gmvmax", "recon", { ok: !r.error, error: r.error });
    out.push({ brand: bid, source: "recon", ok: !r.error, ms, error: r.error });
  }
  return out;
}

/** Budget of one spend re-check window (its own function run, maxDuration 60 s). */
const REDO_BUDGET_MS = 42_000;

/** One spend re-check window (lib/reconRedo.ts) — a run of its own, started by the history dispatcher. */
async function workRedo(level: Level): Promise<JobResult[]> {
  if (atLeast(level, "amber") || !redoSlotOpen()) return [];
  // One re-check at a time: a slow window never overlaps the next slot's (its queries run one after another).
  const lease = await claimRedoLease().catch(() => null);
  if (!lease) return [];
  try {
    const w = await nextRedoWindow().catch(() => null);
    if (!w) return [];
    const s = Date.now();
    const r = await runSpendRecon(w.bid, w.from, w.to, REDO_BUDGET_MS, { markRun: false })
      .catch((e) => ({ rows: 0, error: String(e?.message || e).slice(0, 200) }));
    await markRedo(w.bid, w.from, w.to, s, r.error).catch(() => null);
    const ms = Date.now() - s;
    await logRun(w.bid, "recon", 0, null, ms, !r.error, r.error ? `semak semula ${w.from}..${w.to}: ${r.error}` : undefined);
    return [{ brand: w.bid, source: "recon", ok: !r.error, ms, error: r.error, redo: `${w.from}..${w.to}`, recon_rows: r.rows }];
  } finally {
    await releaseRedoLease(lease);
  }
}

async function handle(req: Request) {
  const auth = req.headers.get("authorization") || "";
  const given = auth.replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given))
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const t0 = Date.now();
  const url = new URL(req.url);
  // Spend re-checks (lib/reconRedo.ts): a run of their own, started by the history dispatcher.
  if (url.searchParams.get("redo") === "1") {
    const lr = url.searchParams.get("lvl") as Level | null;
    const lv: Level = lr && LEVELS.includes(lr) ? lr : await currentLevel();
    const redo = await workRedo(lv);
    await flushApiCalls();
    return NextResponse.json({ ok: true, kind: "redo", level: lv, ms: Date.now() - t0, results: redo });
  }
  const kind: Kind = url.searchParams.get("live") === "1" ? "live" : url.searchParams.get("history") === "1" ? "history" : "full";
  const isWorker = url.searchParams.has("worker");
  const worker = isWorker ? Math.max(1, Math.min((kind === "full" ? MAX_FULL_WORKERS : MAX_WORKERS) - 1, Number(url.searchParams.get("worker")) || 1)) : 0;

  // Database back-pressure (lib/dbHealth.ts): this run obeys the last reading's level (≤ 1 min old); the dispatcher
  // takes this minute's reading alongside its work (awaited before it answers). Workers get the level from it.
  const lp = url.searchParams.get("lvl") as Level | null;
  const level: Level = isWorker ? (lp && LEVELS.includes(lp) ? lp : "green") : await currentLevel();
  const sampled = isWorker ? null : sampleDbHealth();
  // black: the LIVE pass runs every other turn (it fires every 2 min, odd minutes).
  if (kind === "live" && level === "black" && Math.floor(Date.now() / 120_000) % 2 === 1) {
    await sampled;
    return NextResponse.json({ ok: true, kind, worker, level, skipped: "db-black" });
  }
  // red or worse: no history lane (back-fill, repair, spend check, creative checks) this slot.
  if (kind === "history" && atLeast(level, "red")) {
    await sampled;
    return NextResponse.json({ ok: true, kind, worker, level, skipped: "db-" + level });
  }
  const light = kind === "full" && level === "red";

  // Dispatcher: start the extra workers this cycle needs (same secret, own time budget each).
  // Full sync: the dispatcher plans the slot (lib: planFullSlot) and hands each worker its jobs.
  const spawned: Promise<unknown>[] = [];
  let myJobs: FullJob[] = isWorker && kind === "full" ? parseJobs(url.searchParams.get("jobs")) : [];
  let waRetry: number[] = [];
  let slot: { calls: number; budget?: SlotBudget } | null = null;
  // This run's watchdog pass, in the answer (pg_net keeps it): proof it ran, also when there was nothing to heal.
  let watchdog: { released: number; requeue: string[]; wa: number[]; outbox: { stalled: boolean; waiting: number; stuck: number } | null } | "error" | null = null;
  if (!isWorker) {
    // black: the full sync skips this slot (housekeeping, alerts and the watchdog still run).
    const plan = kind === "full"
      ? level === "black"
        ? { jobs: [] as FullJob[][], calls: 0, budget: undefined as SlotBudget | undefined }
        : await planFullSlot(atLeast(level, "amber") ? MAX_WORKERS : MAX_FULL_WORKERS).catch(() => ({ jobs: [] as FullJob[][], calls: 0, budget: undefined as SlotBudget | undefined }))
      : null;
    const due = plan ? plan.jobs.flat().length : await countDue(kind).catch(() => 0);
    const n = plan ? Math.max(1, plan.jobs.length) : Math.min(MAX_WORKERS, Math.max(1, Math.ceil(due / PER_WORKER[kind])));
    if (plan) { myJobs = plan.jobs[0] ?? []; slot = { calls: plan.calls, budget: plan.budget }; }
    // Watchdog (lib/watchdog.ts) at minutes 6, 16, 26…: stale locks, stuck syncs first in line, missed WhatsApp slots.
    if (kind === "full" && new Date().getUTCMinutes() % 10 === 6) {
      const wd = await watchdogPass(await onAirMinutes()).catch(() => null);
      watchdog = wd ? { released: wd.released, requeue: wd.requeue.map((j) => `${j.src}:${j.bid}`), wa: wd.wa, outbox: wd.outbox } : "error";
      if (wd && level !== "black") {
        const planned = new Set((plan?.jobs ?? []).flat().map(jobKey));
        const extra = wd.requeue.filter((j) => !planned.has(jobKey(j)))
          .map((j): FullJob => ({ src: j.src, bid: j.bid, wait_s: null, locked: false, demo: false }));
        myJobs = [...extra, ...myJobs];
      }
      if (wd?.wa.length) {
        waRetry = wd.wa;
        // The WhatsApp cron itself, in its own function run (its last_slot claim keeps it to one send).
        spawned.push(
          fetch(`${url.origin}/api/cron/live-wa-report`, {
            method: "POST", headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(58_000),
          })
            .then((r) => r.json())
            .then((j) => ({ wa_retry: waRetry, results: j?.results ?? [] }))
            .catch((e) => ({ wa_retry: waRetry, error: String(e?.message || e).slice(0, 120) }))
        );
      }
    }
    for (let k = 1; k < n; k++) {
      const q = new URLSearchParams(kind === "full" ? {} : { [kind]: "1" });
      q.set("worker", String(k));
      if (level !== "green") q.set("lvl", level);
      if (plan) q.set("jobs", plan.jobs[k].map(jobKey).join(","));
      spawned.push(
        fetch(`${url.origin}${url.pathname}?${q}`, {
          method: "POST", headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(57_000),
        })
          .then((r) => r.json())
          .then((j) => ({ worker: k, ms: j?.ms, results: j?.results ?? [], error: j?.error }))
          .catch((e) => ({ worker: k, error: String(e?.message || e).slice(0, 120) }))
      );
    }
    // Spend re-checks: their own run with its own time budget, so the gap re-pull and the creative drain keep theirs.
    if (kind === "history" && !atLeast(level, "amber") && redoSlotOpen() && (await redoPending().catch(() => false))) {
      const q = new URLSearchParams({ redo: "1" });
      if (level !== "green") q.set("lvl", level);
      spawned.push(
        fetch(`${url.origin}${url.pathname}?${q}`, {
          method: "POST", headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(57_000),
        })
          .then((r) => r.json())
          .then((j) => ({ redo: j?.results ?? [], ms: j?.ms }))
          .catch((e) => ({ redo: "error", error: String(e?.message || e).slice(0, 120) }))
      );
    }
    // Housekeeping once per 10 minutes (the full cron fires every 2).
    if (kind === "full" && new Date().getUTCMinutes() % 10 < 2) {
      await db.prepare("DELETE FROM brand_sync_runs WHERE started_at < now() - interval '3 days'").run().catch(() => null);
      await pruneRateTables();
      await pruneHealth();
      await pruneDbHealth();
    }
  }

  // Night repair goes first in the dispatcher's history slot: the history pass fills whatever time it gets.
  // amber: the night repair jobs (back-fill of old weeks) wait; the 90-day back-fills wait in lib/backfill.ts.
  const results = kind === "history" && !isWorker
    ? [...(atLeast(level, "amber") ? [] : await workRepair(t0)), ...(await workRecon(t0))]
    : [];
  // Night clean-up of old creative rows (lib/retention.ts): 00:00–07:00 MYT, skips itself at amber or worse.
  const retention: RetentionResult | null = kind === "history" && !isWorker
    ? await runRetention(46_000 - (Date.now() - t0)).catch((e) => ({ retention: "error", error: String(e?.message || e).slice(0, 160) }))
    : null;
  // Night roll-up of closed months into the monthly per-creative table (lib/creativeMonthly.ts), after the clean-up.
  const rollup: RollupResult | null = kind === "history" && !isWorker
    ? await runCreativeRollup(44_000 - (Date.now() - t0)).catch((e) => ({ rollup: "error", error: String(e?.message || e).slice(0, 160) }))
    : null;
  results.push(...(kind === "live" ? await workLive(worker, t0) : kind === "history" ? await workHistory(worker, t0) : await workFull(worker, t0, myJobs, light)));
  // black: no catch-up pass (pre-aggregates after each job still run).
  if (!isWorker && level !== "black") results.push(...(await aggCatchUp(t0, kind === "history" ? 50_000 : BUDGET_MS)));
  // Sync health: stale / token alerts (admin → Semakan Data → Kesihatan Sync).
  if (!isWorker && kind === "full") await evaluateAlerts("full");
  // TikTok API limits: owner alert + daily usage summary (admin → Penggunaan API).
  if (!isWorker && kind === "full") { await flushApiCalls(); await evaluateApiLimits(); await rollupUsage().catch(() => null); await recoverFuse().catch(() => null); }
  if (!isWorker && kind === "live") await evaluateAlerts("live", await brandsOnAir().catch(() => []));
  const others = await Promise.all(spawned);
  await sampled;
  if (waRetry.length) await waRetryOutcome(waRetry).catch(() => null);
  await flushApiCalls();
  return NextResponse.json({ ok: true, kind, worker, level, workers: 1 + spawned.length, ms: Date.now() - t0, slot, watchdog, retention, rollup, results, others });
}

export const GET = handle;
export const POST = handle;
