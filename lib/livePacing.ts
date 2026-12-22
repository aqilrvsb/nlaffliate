import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { protectionDays } from "@/lib/roiProtection";
import { writeGate } from "@/lib/adsWrite";

/**
 * M8 — LIVE pacing data for the LIVE Sekarang wall (notify only, never acts).
 *
 * Everything comes from tables the sync already fills, so the wall's 1-minute refresh adds no
 * TikTok calls. The one exception: whether a Max Delivery (NO_BID) LIVE campaign has an end time
 * lives only in /campaign/gmv_max/info/ (schedule_type SCHEDULE_FROM_NOW = runs continuously,
 * SCHEDULE_START_END = has schedule_end_time). That is read only for Max Delivery campaigns that
 * are on air right now, once per 10 minutes per campaign.
 */
export type Pacing = {
  campaign_id: string; advertiser_id: string; name: string | null; account: string | null;
  /** Latest synced operation status (ENABLE / DISABLE …). */
  status: string | null;
  /** CUSTOM = Target ROI, NO_BID = Max Delivery. */
  bid_type: string | null;
  target: number | null;
  /** Daily budget in RM (target_roi_budget, or max_delivery_budget for Max Delivery). */
  budget: number | null;
  /** Today's spend (MYT day): the larger of the campaign's daily row and its LIVE rooms today. */
  spend_today: number;
  /** Max Delivery only: true = no end time, false = has one, null = not known (not read / not readable). */
  no_end: boolean | null;
  demo: boolean;
  /** LIVE on air now (the card's "Kawal iklan" block). */
  on_air?: boolean;
  /** ROI target changes today (our audit + TikTok's change log; TikTok allows 2 a day). On-air campaigns only. */
  roi_changes_today?: number;
};

/** LIVE Sekarang card controls: may this brand switch GMV Max campaigns on/off and change budget / ROI now,
 *  and if not, why (database only, no TikTok call). */
export async function liveAdsGate(bid: number): Promise<{ allowed: boolean; mode: string; demo: boolean; reasonKey: string | null; reason: string | null } | null> {
  const g = await writeGate(bid, "gmv_max", ["gmv_max:campaign:status", "gmv_max:campaign:budget_roi"]).catch(() => null);
  return g ? { allowed: g.allowed, mode: g.mode, demo: g.demo, reasonKey: g.reasonKey, reason: g.reason } : null;
}

/**
 * After a change was sent and read back from TikTok (status, or budget / ROI target): copy the read-back onto
 * the campaign's synced rows (today + yesterday), so the LIVE Sekarang card — which reads those rows — shows
 * the new value at once instead of after the next sync. TikTok's own values only (never what was asked for);
 * the next sync overwrites the rows with TikTok's numbers anyway. Our database only, no TikTok call.
 */
export async function applyReadBack(bid: number, adv: string, cid: string, action: string, verified: unknown): Promise<void> {
  const v = verified && typeof verified === "object" ? (verified as Record<string, unknown>) : null;
  if (!v) return;
  const where = `brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND NOT demo
      AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1`;
  if (action === "status") {
    const s = v.operation_status;
    if (s !== "ENABLE" && s !== "DISABLE") return;
    await db.prepare(`UPDATE tiktok_gmv_campaign_daily SET operation_status = ? WHERE ${where} AND operation_status IS DISTINCT FROM ?`)
      .run(s, bid, adv, cid, s);
    return;
  }
  if (action !== "budget_roi") return;
  const n = (x: unknown) => (typeof x === "number" || typeof x === "string") && Number(x) > 0 ? Number(x) : null;
  const budget = n(v.budget), roas = n(v.roas_bid);
  if (budget == null && roas == null) return;
  await db.prepare(
    `UPDATE tiktok_gmv_campaign_daily
        SET roas_bid = COALESCE(?::numeric, roas_bid),
            target_roi_budget = CASE WHEN bid_type = 'NO_BID' THEN target_roi_budget ELSE COALESCE(?::numeric, target_roi_budget) END,
            max_delivery_budget = CASE WHEN bid_type = 'NO_BID' THEN COALESCE(?::numeric, max_delivery_budget) ELSE max_delivery_budget END
      WHERE ${where}`
  ).run(roas, budget, budget, bid, adv, cid);
}

const SCHED_TTL_MIN = 10;

export async function livePacing(bid: number): Promise<Pacing[]> {
  const rows = await db
    .prepare(
      `WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS today),
       c AS (
         SELECT DISTINCT ON (campaign_id) campaign_id, advertiser_id, campaign_name, tt_account_name, operation_status,
                bid_type, roas_bid, target_roi_budget, max_delivery_budget, stat_date, cost, demo
           FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND stat_date >= (SELECT today FROM d) - 1
          ORDER BY campaign_id, stat_date DESC),
       live AS (
         SELECT DISTINCT campaign_id FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND live_status = 'ONGOING' AND synced_at > now() - interval '45 minutes'),
       r AS (
         SELECT campaign_id, SUM(cost) AS cost FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= (SELECT today FROM d) GROUP BY campaign_id)
       SELECT c.campaign_id, c.advertiser_id, c.campaign_name AS name, c.tt_account_name AS account,
              c.operation_status AS status, c.bid_type, c.roas_bid::float8 AS target,
              (CASE WHEN c.bid_type = 'NO_BID' THEN c.max_delivery_budget ELSE c.target_roi_budget END)::float8 AS budget,
              GREATEST(CASE WHEN c.stat_date = (SELECT today FROM d) THEN COALESCE(c.cost, 0) ELSE 0 END,
                       COALESCE(r.cost, 0))::float8 AS spend_today,
              c.demo, (live.campaign_id IS NOT NULL) AS on_air
         FROM c LEFT JOIN r USING (campaign_id) LEFT JOIN live USING (campaign_id)
        WHERE c.operation_status = 'ENABLE' OR live.campaign_id IS NOT NULL`
    )
    .all<Omit<Pacing, "no_end"> & { on_air: boolean }>(bid, bid, bid);

  const out: Pacing[] = rows.map((p) => ({ ...p, no_end: null }));
  // "Perubahan ROI hari ini: n/2" on the cards — only when something is on air (the wall polls every minute).
  if (rows.some((p) => p.on_air)) {
    const prot = await protectionDays(bid, null).catch(() => null);
    if (prot) for (const p of out) if (p.on_air) p.roi_changes_today = prot.days.get(p.campaign_id)?.counts.changes ?? 0;
  }
  const md = rows.filter((p) => p.on_air && p.bid_type === "NO_BID" && !p.demo);
  if (md.length) {
    const ends = await maxDeliveryEnds(bid, md);
    for (const p of out) if (ends.has(p.campaign_id)) p.no_end = ends.get(p.campaign_id)!;
  }
  return out;
}

/** Max Delivery campaigns on air → "no end time?", from a 10-minute cache or /campaign/gmv_max/info/. */
async function maxDeliveryEnds(bid: number, list: { campaign_id: string; advertiser_id: string }[]): Promise<Map<string, boolean | null>> {
  const out = new Map<string, boolean | null>();
  const keys = list.map((p) => `${p.advertiser_id}:sched:${p.campaign_id}`);
  const cached = await db
    .prepare(
      `SELECT advertiser_id AS k, data FROM ads_account_cache
        WHERE brand_user_id = ? AND advertiser_id = ANY(?::text[]) AND fetched_at > now() - make_interval(mins => ?)`
    )
    .all<{ k: string; data: any }>(bid, `{${keys.map((k) => `"${k}"`).join(",")}}`, SCHED_TTL_MIN);
  const hit = new Map(cached.map((c) => [c.k, (typeof c.data === "string" ? JSON.parse(c.data) : c.data)?.no_end ?? null]));
  const need = list.filter((p) => !hit.has(`${p.advertiser_id}:sched:${p.campaign_id}`));
  for (const p of list) if (hit.has(`${p.advertiser_id}:sched:${p.campaign_id}`)) out.set(p.campaign_id, hit.get(`${p.advertiser_id}:sched:${p.campaign_id}`)!);
  if (!need.length) return out;

  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return out;
  let token: string;
  try { token = decryptToken(conn.access_token_enc); } catch { return out; }
  await withTtContext(bid, "ui", 8_000, async () => {
    for (const p of need.slice(0, 5)) {
      let noEnd: boolean | null = null;
      try {
        const d = await ttFetch("/campaign/gmv_max/info/", {
          token, bigIntSafe: true, query: { advertiser_id: p.advertiser_id, campaign_id: p.campaign_id },
        });
        const type = typeof d?.schedule_type === "string" ? d.schedule_type : null;
        if (type === "SCHEDULE_FROM_NOW") noEnd = true;
        else if (type === "SCHEDULE_START_END") noEnd = !d?.schedule_end_time;
      } catch {
        noEnd = null; // unreadable now: no chip, retried after the cache window
      }
      out.set(p.campaign_id, noEnd);
      await db
        .prepare(
          `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
           ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
        )
        .run(bid, `${p.advertiser_id}:sched:${p.campaign_id}`, JSON.stringify({ no_end: noEnd }));
    }
  }).catch(() => null);
  return out;
}
