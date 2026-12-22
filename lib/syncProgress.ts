import db from "@/lib/db";
import { backfillGate } from "@/lib/backfill";

/**
 * First-sync progress per brand — how much of the 90-day history each source has pulled,
 * read from the cursors the sync already keeps (no extra TikTok calls):
 *
 *   shop       TikTok Shop history: tiktok_shop_connections.history_cursor (7-day chunks back
 *              from today − 4; the last 4 days come from the "recent" pass)
 *   ads        GMV Max history: every selected ad-account/store link's history_cursor (chunks back
 *              from today − 2; today + yesterday come from the regular pass), summed
 *   creatives  Data Quality first pass: GMV Max product campaigns of the last 30 days whose creative
 *              status has been read at least once
 *
 * ETA = measured progress per minute over the last hour (brand_sync_samples, one sample per sync
 * run), else the nominal pace of the 10-minute cron.
 */

export type SourceKey = "shop" | "ads" | "creatives";
export type Progress = {
  source: SourceKey;
  status: "running" | "done" | "stalled";
  done: number; need: number; pct: number;
  unit: "days" | "items";
  /** Wall-clock MYT "YYYY-MM-DD HH:MM" estimate, or null. */
  eta: string | null;
  /** What the next run pulls, e.g. "kooreydhab1 · 2026-10-21". */
  step: string | null;
  /** Why it is held up (rate limit / error) — already user-safe text from the sync log; or the back-fill queue
   *  (lib/backfill): queued = waiting its turn (queue_pos), wa = paused around a WhatsApp slot, cap = daily-cap guard. */
  stall: "rate" | "error" | "slow" | "queued" | "wa" | "cap" | "db" | null;
  queue_pos?: number | null;
  stall_text: string | null;
  accounts?: { name: string; done: number; need: number; pct: number; cursor: string | null; finished: boolean; slow: boolean }[];
  /** Internal: minutes left at the nominal cron pace (stripped from the API answer). */
  nominal_min?: number;
};

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const todayMYT = () => ymd(Date.now() + 8 * 3600_000);
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const addDays = (d: string, n: number) => ymd(Date.parse(`${d}T00:00:00Z`) + n * DAY);
const pct = (d: number, n: number) => (n > 0 ? Math.min(100, Math.floor((d / n) * 100)) : 100);
const RATE_RX = /429|too many|rate.?limit|frequency|hadkan|terlalu banyak/i;


async function shopProgress(bid: number, today: string): Promise<Progress | null> {
  const s = await db
    .prepare(
      `SELECT demo, history_status, to_char(history_cursor, 'YYYY-MM-DD') AS cursor, to_char(history_from, 'YYYY-MM-DD') AS hfrom,
              last_recent_sync_at IS NOT NULL AS recent, last_sync_ok, last_error, revoked_at IS NOT NULL AS revoked,
              (SELECT shop_name FROM tiktok_shop_shops sh WHERE sh.brand_user_id = c.brand_user_id AND sh.selected LIMIT 1) AS shop_name
         FROM tiktok_shop_connections c WHERE brand_user_id = ?`
    )
    .get<{ demo: boolean; history_status: string; cursor: string | null; hfrom: string | null; recent: boolean;
      last_sync_ok: boolean | null; last_error: string | null; revoked: boolean; shop_name: string | null }>(bid);
  if (!s || s.demo || s.revoked) return null;
  const target = s.hfrom ?? addDays(today, -90);
  const need = days(target, today) + 1;
  const histEnd = addDays(today, -4);
  let done = s.history_status === "done" ? need
    : (s.recent ? 4 : 0) + (s.cursor ? Math.max(0, days(s.cursor, histEnd) + 1) : 0);
  done = Math.min(done, need);
  const finished = s.history_status === "done" || done >= need;
  const next = s.cursor ? addDays(s.cursor, -1) : histEnd;
  return {
    source: "shop", status: finished ? "done" : "running", done, need, pct: pct(done, need), unit: "days",
    eta: null, nominal_min: Math.ceil((need - done) / 7) * 10, step: finished ? null : `${s.shop_name ?? "TikTok Shop"} · ${next}`,
    stall: null, stall_text: finished || s.last_sync_ok !== false ? null : s.last_error,
  };
}

async function adsProgress(bid: number, today: string): Promise<Progress | null> {
  const conn = await db
    .prepare(
      `SELECT demo, history_status, to_char(history_from, 'YYYY-MM-DD') AS hfrom, last_sync_ok, last_error
         FROM tiktok_ads_connections WHERE brand_user_id = ? AND access_token_enc IS NOT NULL`
    )
    .get<{ demo: boolean; history_status: string; hfrom: string | null; last_sync_ok: boolean | null; last_error: string | null }>(bid);
  if (!conn || conn.demo) return null;
  const links = await db
    .prepare(
      `SELECT advertiser_id, COALESCE(advertiser_name, advertiser_id) AS name, history_done,
              to_char(history_cursor, 'YYYY-MM-DD') AS cursor, history_chunk, history_fails, gmv_max_available
         FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> ''
        ORDER BY history_chunk DESC, gmv_max_available DESC, history_cursor DESC NULLS FIRST`
    )
    .all<{ advertiser_id: string; name: string; history_done: boolean; cursor: string | null; history_chunk: number; history_fails: number; gmv_max_available: boolean }>(bid);
  if (!links.length) return null;
  const target = conn.hfrom ?? addDays(today, -90);
  const need1 = days(target, today) + 1;
  const histEnd = addDays(today, -2);
  const accounts = links.map((l) => {
    const d = l.history_done ? need1 : Math.min(need1, 2 + (l.cursor ? Math.max(0, days(l.cursor, histEnd) + 1) : 0));
    return {
      name: l.name, done: d, need: need1, pct: pct(d, need1), cursor: l.cursor, finished: l.history_done || d >= need1,
      // A chunk halved to 1 day (TikTok timing out on a heavy account) or failing runs.
      slow: !l.history_done && (Number(l.history_chunk) <= 1 || Number(l.history_fails) > 0),
    };
  });
  const done = accounts.reduce((a, x) => a + x.done, 0);
  const need = accounts.reduce((a, x) => a + x.need, 0);
  const finished = accounts.every((a) => a.finished);
  const nextLink = links.find((l, i) => !accounts[i].finished);
  // Nominal pace (until measured): one chunk per account per 10-minute history run, a heavy
  // (1-day chunk) account alone in its run.
  let runs = 0;
  links.forEach((l, i) => {
    if (accounts[i].finished) return;
    const ch = Math.min(7, Math.max(1, Number(l.history_chunk) || 7));
    runs = Math.max(runs, Math.ceil((accounts[i].need - accounts[i].done) / ch));
  });
  return {
    source: "ads", status: finished ? "done" : "running", done, need, pct: pct(done, need), unit: "days",
    eta: null, nominal_min: runs * 10,
    step: nextLink ? `${nextLink.name} · ${nextLink.cursor ? addDays(nextLink.cursor, -1) : histEnd}` : null,
    stall: null, stall_text: finished || conn.last_sync_ok !== false ? null : conn.last_error,
    accounts,
  };
}

async function creativesProgress(bid: number, today: string): Promise<Progress | null> {
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ? AND access_token_enc IS NOT NULL")
    .get<{ demo: boolean }>(bid);
  if (!conn || conn.demo) return null;
  const r = await db
    .prepare(
      `WITH p AS (
         SELECT d.advertiser_id, d.campaign_id, d.item_group_id
           FROM tiktok_gmv_product_daily d
          WHERE d.brand_user_id = ? AND d.stat_date >= ?::date AND (d.cost > 0 OR d.gross_revenue > 0)
          GROUP BY 1, 2, 3)
       SELECT COUNT(*)::int AS need,
              COUNT(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM tiktok_gmv_creatives a
                 WHERE a.brand_user_id = ? AND a.advertiser_id = p.advertiser_id AND a.campaign_id = p.campaign_id
                   AND a.item_group_id = p.item_group_id AND a.item_id = ''))::int AS done
         FROM p`
    )
    .get<{ need: number; done: number }>(bid, addDays(today, -29), bid);
  if (!r || !r.need) return null;
  const finished = r.done >= r.need;
  return {
    source: "creatives", status: finished ? "done" : "running", done: r.done, need: r.need, pct: pct(r.done, r.need), unit: "items",
    eta: null, nominal_min: Math.ceil((r.need - r.done) / 40) * 10, step: null, stall: null, stall_text: null,
  };
}

/** One sample per source per sync run; the ETA is measured from these. */
export async function recordSyncSample(bid: number, sources: SourceKey[]) {
  const today = todayMYT();
  for (const src of sources) {
    const p = src === "shop" ? await shopProgress(bid, today) : src === "ads" ? await adsProgress(bid, today) : await creativesProgress(bid, today);
    if (!p || p.status === "done") continue;
    await db.prepare("INSERT INTO brand_sync_samples (brand_user_id, source, done, need) VALUES (?, ?, ?, ?)").run(bid, src, p.done, p.need);
  }
  await db.prepare("DELETE FROM brand_sync_samples WHERE brand_user_id = ? AND at < now() - interval '1 day'").run(bid);
}

/** Every source's first-sync progress for one brand (sources that don't apply are left out). */
export async function syncProgress(bid: number): Promise<{ running: boolean; sources: Progress[] }> {
  const today = todayMYT();
  const list: Progress[] = [];
  for (const p of [await shopProgress(bid, today), await adsProgress(bid, today), await creativesProgress(bid, today)]) if (p) list.push(p);
  const running = list.filter((p) => p.status !== "done");
  if (running.length) {
    const samples = await db
      .prepare(
        `SELECT source, done, EXTRACT(EPOCH FROM at)::float8 * 1000 AS ms FROM brand_sync_samples
          WHERE brand_user_id = ? AND at > now() - interval '1 hour' ORDER BY at`
      )
      .all<{ source: SourceKey; done: number; ms: number }>(bid);
    const now = Date.now();
    for (const p of running) {
      const s = samples.filter((x) => x.source === p.source);
      // Measured pace over the last hour, if it moved; else the nominal 10-minute cron pace.
      const remaining = Math.max(0, p.need - p.done);
      let perMin = p.nominal_min ? remaining / p.nominal_min : 0;
      let measured = false;
      if (s.length >= 2 && s[s.length - 1].ms - s[0].ms >= 15 * 60_000) {
        const moved = s[s.length - 1].done - s[0].done;
        const mins = (s[s.length - 1].ms - s[0].ms) / 60_000;
        measured = true;
        if (moved > 0) perMin = moved / mins;
        else perMin = 0;
      }
      p.eta = perMin > 0 ? new Date(now + (remaining / perMin) * 60_000 + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : null;
      // Held up: the last run hit a rate limit / error, or no progress over ≥ 30 measured minutes.
      const err = p.stall_text;
      if (err && RATE_RX.test(err)) { p.status = "stalled"; p.stall = "rate"; }
      else if (err) { p.status = "stalled"; p.stall = "error"; }
      else if (measured && perMin === 0 && s[s.length - 1].ms - s[0].ms >= 30 * 60_000) { p.status = "stalled"; p.stall = "slow"; }
    }
  }
  // Back-fill queue (read only): waiting its turn, or paused for a WhatsApp slot / the daily cap.
  for (const p of running) {
    if (p.source === "creatives") continue;
    const g = await backfillGate(p.source, bid).catch(() => null);
    if (!g || g.run || !g.hold) continue;
    p.stall = g.hold === "queued" ? "queued" : g.hold === "wa" ? "wa" : g.hold === "db" ? "db" : "cap";
    p.queue_pos = g.pos;
    if (g.hold !== "wa" && g.hold !== "db") { p.status = "stalled"; p.eta = null; }
  }
  for (const p of list) delete p.nominal_min;
  return { running: list.some((p) => p.status !== "done"), sources: list };
}
