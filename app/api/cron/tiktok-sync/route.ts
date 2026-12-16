import { NextResponse } from "next/server";
import db from "@/lib/db";
import { flushApiCalls, pruneRateTables } from "@/lib/ttLimit";
import { getSetting } from "@/lib/settings";
import { repairDue, syncBrand } from "@/lib/tiktokSync";
import { reconDue, reconWindow, runSpendRecon } from "@/lib/spendRecon";
import { syncShop } from "@/lib/tiktokShopSync";
import { brandsOnAir, pullLiveNow } from "@/lib/livePull";
import { refreshBrandAgg, staleAggBrands } from "@/lib/brandAgg";
import { evaluateAlerts, pruneHealth, recordSync } from "@/lib/syncHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Supabase pg_cron + pg_net call this URL:
 *   (none)      every 2 min  — full sync, spread out: each connection is synced about every 10 min
 *               (due 8 min after its last sync), but one slot takes at most ~1/5 of all connections,
 *               so the report calls of a cycle are spread over 5 slots instead of one burst at :x0
 *               (that burst ran into the shared per-minute budget and made runs fail as "rate")
 *   ?live=1     every 2 min  — brands with a LIVE on air: today's LIVEs (LIVE Sekarang)
 *   ?history=1  every 10 min — creative checks + the 90-day back-fill of new connections; between
 *               01:00 and 07:00 MYT the dispatcher also runs one week of each open repair job,
 *               and from 08:30 MYT the daily spend check of each brand (lib/spendRecon.ts)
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
/** Jobs one worker gets through per run (sizing only). */
const PER_WORKER: Record<Kind, number> = { full: 4, live: 5, history: 1 };
/** The full-sync cron fires every 2 min: 5 slots per 10-minute cycle. */
const FULL_SLOTS = 5;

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
  /** Pre-aggregate refresh after the job: "built 840ms", "fresh", "locked", "moved"… */
  agg?: string;
};

/** Bring a brand's pre-aggregates up to date when there is time left in this run. */
async function aggAfter(bid: number, t0: number, budget: number): Promise<string | undefined> {
  if (budget - (Date.now() - t0) < 8_000) return "no-time";
  const r = await refreshBrandAgg(bid).catch((e) => ({ built: false, reason: String(e?.message || e).slice(0, 120), ms: 0 }));
  return r.built ? `built ${r.ms}ms` : r.reason;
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

/** Due full-sync jobs, oldest first: GMV Max connections and TikTok Shop connections in one queue. */
async function dueFull(): Promise<{ src: "ads" | "shop"; bid: number; wait_s: number | null; locked: boolean }[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM (
         SELECT 'ads' AS src, brand_user_id AS bid, demo, last_sync_at,
                (sync_lock_until IS NOT NULL AND sync_lock_until > now()) AS locked,
                EXTRACT(EPOCH FROM now() - last_sync_at)::int AS wait_s
           FROM tiktok_ads_connections
          WHERE last_sync_at IS NULL OR last_sync_at < now() - interval '8 minutes'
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
    .all<{ src: "ads" | "shop"; bid: number; locked: boolean; wait_s: number | null }>();
  return rows.map((r) => ({ src: r.src, bid: Number(r.bid), locked: !!r.locked, wait_s: r.wait_s == null ? null : Number(r.wait_s) }));
}

async function historyTodo(): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_ads_connections
        WHERE NOT demo AND access_token_enc IS NOT NULL
        ORDER BY history_status IN ('pending', 'running') DESC, brand_user_id`
    )
    .all<{ brand_user_id: number }>();
  return rows.map((r) => Number(r.brand_user_id));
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

async function workFull(worker: number, t0: number, quota: number): Promise<JobResult[]> {
  const out: JobResult[] = [];
  const done = new Set<string>();
  let first = true;
  while (done.size < quota && BUDGET_MS - (Date.now() - t0) >= 12_000) {
    const due = (await dueFull()).filter((j) => !done.has(`${j.src}:${j.bid}`));
    const free = due.filter((j) => !j.locked);
    if (!free.length) {
      // Only locked jobs left (usually a LIVE pull, a few seconds): wait for them, while time allows.
      if (!due.length || BUDGET_MS - (Date.now() - t0) < 16_000) break;
      await sleep(2_000);
      continue;
    }
    // Workers start on different jobs; after that everyone takes the oldest free one.
    const job = first ? free[Math.min(worker, free.length - 1)] : free[0];
    first = false;
    const left = BUDGET_MS - (Date.now() - t0);
    const s = Date.now();
    const r: { ok: boolean; skipped?: boolean; error?: string; rooms?: number } = job.src === "ads"
      ? await syncBrand(job.bid, Math.min(40_000, left - 4_000)).catch((e) => ({ ok: false, rooms: 0, error: String(e?.message || e) }))
      : await syncShop(job.bid, Math.min(30_000, left - 4_000)).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (r.skipped) {
      // Another worker (or a LIVE pull) took it a moment ago.
      await sleep(300);
      continue;
    }
    done.add(`${job.src}:${job.bid}`);
    const ms = Date.now() - s;
    await logRun(job.bid, job.src, worker, job.wait_s, ms, r.ok, r.error);
    out.push({ brand: job.bid, source: job.src, ok: r.ok, ms, rooms: r.rooms, error: r.error, agg: await aggAfter(job.bid, t0, BUDGET_MS) });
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
  for (const bid of order) {
    const remaining = 50_000 - (Date.now() - t0);
    if (remaining < 15_000) break;
    const s = Date.now();
    const r: { ok: boolean; skipped?: boolean; error?: string } = await syncBrand(bid, Math.min(44_000, remaining - 4_000), "history")
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (r.skipped) continue;
    const ms = Date.now() - s;
    await logRun(bid, "history", worker, null, ms, r.ok, r.error);
    out.push({ brand: bid, source: "history", ok: r.ok, ms, error: r.error, agg: await aggAfter(bid, t0, 50_000) });
  }
  return out;
}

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
        await runSpendRecon(bid, after.prev.from, to, left - 4_000).catch(() => null);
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
  const kind: Kind = url.searchParams.get("live") === "1" ? "live" : url.searchParams.get("history") === "1" ? "history" : "full";
  const isWorker = url.searchParams.has("worker");
  const worker = isWorker ? Math.max(1, Math.min(MAX_WORKERS - 1, Number(url.searchParams.get("worker")) || 1)) : 0;

  // Dispatcher: start the extra workers this cycle needs (same secret, own time budget each).
  // Full sync: this slot's share of the due jobs, split over the workers (quota per run).
  const spawned: Promise<unknown>[] = [];
  let quota = isWorker ? Math.max(1, Math.min(PER_WORKER.full, Number(url.searchParams.get("quota")) || PER_WORKER.full)) : PER_WORKER.full;
  if (!isWorker) {
    let due = await countDue(kind).catch(() => 0);
    if (kind === "full") due = Math.min(due, await fullSlotCap());
    const n = Math.min(MAX_WORKERS, Math.max(1, Math.ceil(due / PER_WORKER[kind])));
    if (kind === "full") quota = Math.max(1, Math.ceil(due / n));
    for (let k = 1; k < n; k++) {
      const q = new URLSearchParams(kind === "full" ? {} : { [kind]: "1" });
      q.set("worker", String(k));
      if (kind === "full") q.set("quota", String(quota));
      spawned.push(
        fetch(`${url.origin}${url.pathname}?${q}`, {
          method: "POST", headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(57_000),
        })
          .then((r) => r.json())
          .then((j) => ({ worker: k, ms: j?.ms, results: j?.results ?? [], error: j?.error }))
          .catch((e) => ({ worker: k, error: String(e?.message || e).slice(0, 120) }))
      );
    }
    // Housekeeping once per 10 minutes (the full cron fires every 2).
    if (kind === "full" && new Date().getUTCMinutes() % 10 < 2) {
      await db.prepare("DELETE FROM brand_sync_runs WHERE started_at < now() - interval '3 days'").run().catch(() => null);
      await pruneRateTables();
      await pruneHealth();
    }
  }

  // Night repair goes first in the dispatcher's history slot: the history pass fills whatever time it gets.
  const results = kind === "history" && !isWorker ? [...(await workRepair(t0)), ...(await workRecon(t0))] : [];
  results.push(...(kind === "live" ? await workLive(worker, t0) : kind === "history" ? await workHistory(worker, t0) : await workFull(worker, t0, quota)));
  if (!isWorker) results.push(...(await aggCatchUp(t0, kind === "history" ? 50_000 : BUDGET_MS)));
  // Sync health: stale / token alerts (admin → Semakan Data → Kesihatan Sync).
  if (!isWorker && kind === "full") await evaluateAlerts("full");
  if (!isWorker && kind === "live") await evaluateAlerts("live", await brandsOnAir().catch(() => []));
  const others = await Promise.all(spawned);
  await flushApiCalls();
  return NextResponse.json({ ok: true, kind, worker, workers: 1 + spawned.length, ms: Date.now() - t0, results, others });
}

export const GET = handle;
export const POST = handle;
