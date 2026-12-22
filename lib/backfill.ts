import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { reportLimits } from "@/lib/ttLimit";
import { atLeast, currentLevel } from "@/lib/dbHealth";

/**
 * Admission control for the 90-day back-fill of new connections (GMV Max and Seller Center), so a
 * wave of new brands cannot slow the brands already live:
 *
 *  - at most `backfill_max` (setting, default 3) back-fills per source run at once; the others wait
 *    in connection order ("dalam giliran #k", shown on the brand's Sambungan bars);
 *  - every back-fill pauses from :25 to :05 and :55 to :35 (07:00–24:00 MYT), the WhatsApp report slots;
 *  - GMV Max: a back-fill that has not started yet does not start while today's report calls are
 *    projected past 70% of TikTok's daily cap, and every back-fill pauses once the calls so far pass it;
 *  - every back-fill pauses while the database is busy (lib/dbHealth.ts level amber or worse).
 *
 * Today's data never waits for this: the regular sync of a new connection pulls today and yesterday
 * first, whatever the queue.
 */
export type BackfillSrc = "ads" | "shop";
export type BackfillHold = "queued" | "wa" | "cap" | "cap_start" | "db";
export type BackfillGate = { run: boolean; hold: BackfillHold | null; pos: number | null };

export const BACKFILL_MAX_DEFAULT = 3;
/** Share of the report daily cap: no new back-fill starts above it (projected), running ones pause (so far). */
export const BACKFILL_CAP_SHARE = 0.7;

export async function backfillMax(): Promise<number> {
  const v = Number(await getSetting("backfill_max").catch(() => null));
  return Number.isFinite(v) && v >= 1 && v <= 20 ? Math.floor(v) : BACKFILL_MAX_DEFAULT;
}

/** 07:00–24:00 MYT, within 5 minutes of :00 / :30 (the WhatsApp report slots). */
export function nearWaSlot(now = Date.now()): boolean {
  const d = new Date(now + 8 * 3600_000);
  const m = d.getUTCMinutes() % 30;
  return d.getUTCHours() >= 7 && (m >= 25 || m < 5);
}

export type ReportDay = {
  /** GMV Max report calls so far this UTC day (TikTok's day: 08:00 MYT to 08:00 MYT). */
  used: number; cap: number;
  /** Calls in the last 60 minutes (the projection's rate). */
  last_hour: number;
  /** used + last hour's rate × hours left in the UTC day (high in the evening: it assumes the evening rate all night). */
  projected: number;
  share: number; projected_share: number;
};

let dayCache: { at: number; v: ReportDay } | null = null;
/** Read at most once a minute per instance. */
export async function reportDay(): Promise<ReportDay> {
  if (dayCache && Date.now() - dayCache.at < 60_000) return dayCache.v;
  const r = await db
    .prepare(
      `SELECT COALESCE((SELECT n FROM tiktok_api_calls_day WHERE day = (now() AT TIME ZONE 'UTC')::date AND api = 'ads:report'), 0)::int AS used,
              COALESCE((SELECT SUM(n) FROM tiktok_api_calls WHERE endpoint = '/gmv_max/report/get/' AND minute > now() - interval '60 minutes'), 0)::int AS last_hour,
              EXTRACT(EPOCH FROM (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') - (now() AT TIME ZONE 'UTC'))::float8 / 3600 AS hours_left`
    )
    .get<{ used: number; last_hour: number; hours_left: number }>();
  const cap = (await reportLimits()).perDay;
  const used = Number(r?.used) || 0, lastHour = Number(r?.last_hour) || 0;
  const projected = Math.round(used + lastHour * (Number(r?.hours_left) || 0));
  const v = { used, cap, last_hour: lastHour, projected, share: cap ? used / cap : 0, projected_share: cap ? projected / cap : 0 };
  dayCache = { at: Date.now(), v };
  return v;
}

export type QueueRow = { bid: number; status: string; since: string; admitted: boolean; pos: number | null };

/**
 * Back-fills waiting or running, in turn order: running ones keep their place, then by when the
 * back-fill was asked for (connection, or a re-pull after new ad accounts were ticked). A GMV Max
 * connection with nothing to pull (no ticked ad account with a store) takes no place.
 */
export async function backfillQueue(src: BackfillSrc, max?: number): Promise<QueueRow[]> {
  const n = max ?? (await backfillMax());
  const rows = src === "ads"
    ? await db
        .prepare(
          `SELECT c.brand_user_id AS bid, c.history_status AS status,
                  to_char(GREATEST(c.connected_at, COALESCE(c.history_requested_at, c.connected_at)) AT TIME ZONE 'Asia/Kuala_Lumpur',
                          'YYYY-MM-DD HH24:MI') AS since
             FROM tiktok_ads_connections c
            WHERE NOT c.demo AND c.access_token_enc IS NOT NULL AND c.history_status IN ('pending', 'running')
              AND EXISTS (SELECT 1 FROM tiktok_ads_links l
                           WHERE l.brand_user_id = c.brand_user_id AND l.selected AND l.store_id <> '' AND NOT l.history_done)
            ORDER BY (c.history_status = 'running') DESC,
                     GREATEST(c.connected_at, COALESCE(c.history_requested_at, c.connected_at)), c.brand_user_id`
        )
        .all<{ bid: number; status: string; since: string }>()
    : await db
        .prepare(
          `SELECT brand_user_id AS bid, history_status AS status,
                  to_char(connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS since
             FROM tiktok_shop_connections
            WHERE NOT demo AND access_token_enc IS NOT NULL AND revoked_at IS NULL AND history_status IN ('pending', 'running')
            ORDER BY (history_status = 'running') DESC, connected_at, brand_user_id`
        )
        .all<{ bid: number; status: string; since: string }>();
  return rows.map((r, i) => ({
    bid: Number(r.bid), status: r.status, since: r.since, admitted: i < n, pos: i < n ? null : i - n + 1,
  }));
}

/** May this brand's back-fill pull now? Not in the queue (nothing to pull, or done) → yes. */
export async function backfillGate(src: BackfillSrc, bid: number): Promise<BackfillGate> {
  const q = await backfillQueue(src);
  const me = q.find((r) => r.bid === bid);
  if (!me) return { run: true, hold: null, pos: null };
  if (!me.admitted) return { run: false, hold: "queued", pos: me.pos };
  if (nearWaSlot()) return { run: false, hold: "wa", pos: null };
  if (atLeast(await currentLevel(), "amber")) return { run: false, hold: "db", pos: null };
  if (src === "ads") {
    const d = await reportDay();
    if (d.share >= BACKFILL_CAP_SHARE) return { run: false, hold: "cap", pos: null };
    if (me.status === "pending" && d.projected_share >= BACKFILL_CAP_SHARE) return { run: false, hold: "cap_start", pos: null };
  }
  return { run: true, hold: null, pos: null };
}
