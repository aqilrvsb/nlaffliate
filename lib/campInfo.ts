import db from "@/lib/db";

/**
 * What the app needs from /campaign/gmv_max/info/ beyond the GMV Max report, kept per campaign in
 * ads_account_cache (key "<advertiser_id>:cinfo:<campaign_id>"):
 *  - base: the ROI target a change replaces. With promotion days on, the report's roas_bid (what the
 *    sync stores) is TikTok's ADJUSTED target for that day (e.g. base 6 × 90% = 5.4), so screens that
 *    show or edit the target take the base from here and the adjusted one from the synced row.
 *  - promo: promotion days switched on (TikTok then lowers the ROI target on promotion days).
 *  - no_end: Max Delivery only — no end time (SCHEDULE_FROM_NOW) vs has one.
 * Filled by every info read the app already makes (LIVE wall, campaign settings, a write's read-back) and
 * by a slow refresh in the history slot (lib/tiktokSync.ts). The LIVE wall wants it ≤10 min old; lists
 * take any entry up to a week old (the base changes at most twice a day, and our own writes refresh it).
 */
export type CampInfo = { no_end: boolean | null; base: number | null; promo: boolean };

export function readInfo(d: any): CampInfo {
  const type = typeof d?.schedule_type === "string" ? d.schedule_type : null;
  const base = Number(d?.roas_bid);
  return {
    no_end: type === "SCHEDULE_FROM_NOW" ? true : type === "SCHEDULE_START_END" ? !d?.schedule_end_time : null,
    base: d?.roas_bid != null && Number.isFinite(base) && base > 0 ? base : null,
    promo: !!d?.promotion_days?.is_enabled,
  };
}

export const infoKey = (adv: string, cid: string) => `${adv}:cinfo:${cid}`;

export async function putInfo(bid: number, adv: string, cid: string, info: CampInfo): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, infoKey(adv, cid), JSON.stringify(info));
}

/** Cached info for these campaigns, at most maxAgeMin old (campaign_id → info). */
export async function getInfos(bid: number, list: { campaign_id: string; advertiser_id: string }[], maxAgeMin: number): Promise<Map<string, CampInfo>> {
  const out = new Map<string, CampInfo>();
  if (!list.length) return out;
  const keys = list.map((p) => infoKey(p.advertiser_id, p.campaign_id));
  const rows = await db
    .prepare(
      `SELECT advertiser_id AS k, data FROM ads_account_cache
        WHERE brand_user_id = ? AND advertiser_id = ANY(?::text[]) AND fetched_at > now() - make_interval(mins => ?)`
    )
    .all<{ k: string; data: any }>(bid, `{${keys.map((k) => `"${k}"`).join(",")}}`, maxAgeMin);
  const byKey = new Map(rows.map((r) => [r.k, (typeof r.data === "string" ? JSON.parse(r.data) : r.data) as CampInfo]));
  for (const p of list) {
    const h = byKey.get(infoKey(p.advertiser_id, p.campaign_id));
    if (h) out.set(p.campaign_id, h);
  }
  return out;
}

/**
 * Base target + today's promotion-days target from a synced (report) value and the campaign's info:
 * target = base when known; promo = the synced value when promotion days is on and it differs from the base.
 */
export function splitTarget(synced: number | null, info: CampInfo | undefined): { target: number | null; promo: number | null } {
  if (!info || info.base == null) return { target: synced, promo: null };
  const promo = info.promo && synced != null && synced > 0 && Math.abs(synced - info.base) > 0.005 ? synced : null;
  return { target: info.base, promo };
}
