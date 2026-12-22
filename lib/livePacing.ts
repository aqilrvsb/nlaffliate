import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { protectionDays } from "@/lib/roiProtection";
import { writeGate } from "@/lib/adsWrite";

/**
 * M8 — LIVE pacing data for the LIVE Sekarang wall (notify only, never acts).
 *
 * Everything comes from tables the sync already fills, so the wall's 1-minute refresh adds few
 * TikTok calls. The one exception is /campaign/gmv_max/info/, read only for campaigns on air right now,
 * once per 10 minutes per campaign (cached in ads_account_cache), for two things the report lacks:
 *  - Max Delivery (NO_BID): whether it has an end time (schedule_type SCHEDULE_FROM_NOW = runs
 *    continuously, SCHEDULE_START_END = has schedule_end_time);
 *  - Target ROI: the base ROI target. With promotion days on, the GMV Max report's roas_bid (what the
 *    sync stores) is TikTok's adjusted target for that day (e.g. base 6 × 90% = 5.4), so the card's field
 *    would show 5.4 while a change replaces the 6. The card edits the base; the adjusted one is a note.
 */
export type Pacing = {
  campaign_id: string; advertiser_id: string; name: string | null; account: string | null;
  /** Latest synced operation status (ENABLE / DISABLE …). */
  status: string | null;
  /** CUSTOM = Target ROI, NO_BID = Max Delivery. */
  bid_type: string | null;
  /** ROI target (Target ROI): the base one a change replaces (campaign info when read, else the synced one). */
  target: number | null;
  /** Promotion days on and TikTok aims for a different ROI today: that adjusted target (the report's roas_bid). */
  promo_target?: number | null;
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
export async function applyReadBack(bid: number, adv: string, cid: string, action: string, verified: unknown,
  before?: Record<string, unknown> | null, after?: Record<string, unknown> | null): Promise<void> {
  const v = verified && typeof verified === "object" ? (verified as Record<string, unknown>) : null;
  if (!v) return;
  // The card's base ROI target / end time: refresh its cache from the same read-back.
  await putInfo(bid, adv, cid, readInfo(v)).catch(() => null);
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
  const budget = n(v.budget);
  // The rows hold the report's roas_bid: with promotion days on, TikTok's adjusted target for that day. Touch it
  // only when the ROI target itself changed, and keep it adjusted on a row that was adjusted (row ≠ old base).
  const roiChanged = after?.roas_bid != null;
  const base = roiChanged ? n(v.roas_bid) : null;
  const pd = v.promotion_days && typeof v.promotion_days === "object" ? (v.promotion_days as Record<string, unknown>) : null;
  const adj = base != null && pd?.is_enabled ? n(pd.adjusted_roas_bid) : null;
  const oldBase = n(before?.roas_bid);
  if (budget == null && base == null) return;
  await db.prepare(
    `UPDATE tiktok_gmv_campaign_daily
        SET roas_bid = CASE WHEN ?::numeric IS NULL THEN roas_bid
                            WHEN ?::numeric IS NOT NULL AND ?::numeric IS NOT NULL AND roas_bid IS DISTINCT FROM ?::numeric THEN ?::numeric
                            ELSE ?::numeric END,
            target_roi_budget = CASE WHEN bid_type = 'NO_BID' THEN target_roi_budget ELSE COALESCE(?::numeric, target_roi_budget) END,
            max_delivery_budget = CASE WHEN bid_type = 'NO_BID' THEN COALESCE(?::numeric, max_delivery_budget) ELSE max_delivery_budget END
      WHERE ${where}`
  ).run(base, adj, oldBase, oldBase, adj, base, budget, budget, bid, adv, cid);
}

/** What the card needs from /campaign/gmv_max/info/ (or a write's read-back of it). */
type CampInfo = { no_end: boolean | null; base: number | null; promo: boolean };
function readInfo(d: any): CampInfo {
  const type = typeof d?.schedule_type === "string" ? d.schedule_type : null;
  const base = Number(d?.roas_bid);
  return {
    no_end: type === "SCHEDULE_FROM_NOW" ? true : type === "SCHEDULE_START_END" ? !d?.schedule_end_time : null,
    base: Number.isFinite(base) && base > 0 ? base : null,
    promo: !!d?.promotion_days?.is_enabled,
  };
}
const infoKey = (adv: string, cid: string) => `${adv}:cinfo:${cid}`;
async function putInfo(bid: number, adv: string, cid: string, info: CampInfo) {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, infoKey(adv, cid), JSON.stringify(info));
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
  // On-air campaigns: Max Delivery end time, and the base ROI target (promotion days, see the header).
  const air = rows.filter((p) => p.on_air && !p.demo);
  if (air.length) {
    const info = await campaignInfo(bid, air);
    for (const p of out) {
      const i = info.get(p.campaign_id);
      if (!i) continue;
      if (p.bid_type === "NO_BID") { p.no_end = i.no_end; continue; }
      if (i.base == null) continue;
      const rep = p.target;
      p.target = i.base;
      p.promo_target = i.promo && rep != null && rep > 0 && Math.abs(rep - i.base) > 0.005 ? rep : null;
    }
  }
  return out;
}

/** On-air campaigns → their /campaign/gmv_max/info/ facts, from a 10-minute cache or TikTok (≤10 reads a call). */
async function campaignInfo(bid: number, list: { campaign_id: string; advertiser_id: string }[]): Promise<Map<string, CampInfo>> {
  const out = new Map<string, CampInfo>();
  const keys = list.map((p) => infoKey(p.advertiser_id, p.campaign_id));
  const cached = await db
    .prepare(
      `SELECT advertiser_id AS k, data FROM ads_account_cache
        WHERE brand_user_id = ? AND advertiser_id = ANY(?::text[]) AND fetched_at > now() - make_interval(mins => ?)`
    )
    .all<{ k: string; data: any }>(bid, `{${keys.map((k) => `"${k}"`).join(",")}}`, SCHED_TTL_MIN);
  const hit = new Map(cached.map((c) => [c.k, (typeof c.data === "string" ? JSON.parse(c.data) : c.data) as CampInfo]));
  for (const p of list) { const h = hit.get(infoKey(p.advertiser_id, p.campaign_id)); if (h) out.set(p.campaign_id, h); }
  const need = list.filter((p) => !hit.has(infoKey(p.advertiser_id, p.campaign_id)));
  if (!need.length) return out;

  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return out;
  let token: string;
  try { token = decryptToken(conn.access_token_enc); } catch { return out; }
  await withTtContext(bid, "ui", 8_000, async () => {
    for (const p of need.slice(0, 10)) {
      let info: CampInfo = { no_end: null, base: null, promo: false };
      try {
        info = readInfo(await ttFetch("/campaign/gmv_max/info/", {
          token, bigIntSafe: true, query: { advertiser_id: p.advertiser_id, campaign_id: p.campaign_id },
        }));
      } catch {
        // unreadable now: no chip, the synced target stays; retried after the cache window
      }
      out.set(p.campaign_id, info);
      await putInfo(bid, p.advertiser_id, p.campaign_id, info);
    }
  }).catch(() => null);
  return out;
}
