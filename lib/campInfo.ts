import db from "@/lib/db";

/**
 * What the app needs from /campaign/gmv_max/info/ beyond the GMV Max report, kept per campaign in
 * ads_account_cache (key "<advertiser_id>:cinfo:<campaign_id>"):
 *  - base: the ROI target a change replaces. With promotion days on, the report's roas_bid (what the
 *    sync stores) is TikTok's ADJUSTED target for that day (e.g. base 6 × 90% = 5.4), so screens that
 *    show or edit the target take the base from here and the adjusted one from the synced row.
 *  - promo: promotion days switched on (TikTok then lowers the ROI target on promotion days).
 *  - no_end: Max Delivery only — no end time (SCHEDULE_FROM_NOW) vs has one.
 *  - roi_protection: TikTok's roi_protection_enabled (the LIVE card's ROI-protection strip).
 *  - auto_budget / promo_days / max_budget: TikTok's auto budget and promotion-days settings and auto budget's
 *    ceiling for today, as the answer gives them (for the LIVE card's later chips).
 * The last four are optional: entries cached before they existed, or answers without the field, read null.
 * Filled by every info read the app already makes (LIVE wall, campaign settings, a write's read-back) and
 * by a slow refresh in the history slot (lib/tiktokSync.ts). The LIVE wall wants it ≤10 min old; lists
 * take any entry up to a week old (the base changes at most twice a day, and our own writes refresh it).
 */
export type CampInfo = {
  no_end: boolean | null; base: number | null; promo: boolean;
  /** roi_protection_enabled; null = not in the answer (unknown). */
  roi_protection?: boolean | null;
  /** auto_budget; null = not in the answer. */
  auto_budget?: { enabled: boolean; pct: number | null; limit: number | null } | null;
  /** promotion_days; null = not in the answer. */
  promo_days?: { enabled: boolean; auto_schedule: boolean; multiplier: number | null; budget_pct: number | null; limit: number | null; adjusted_roas_bid: number | null } | null;
  /** Auto budget's maximum budget for today (auto_budget.maximum_budget, else a top-level maximum_budget); null = absent. */
  max_budget?: number | null;
};

const numOrNull = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * One /campaign/gmv_max/info/ answer → CampInfo. `prev` (the cached entry): a partial read-back (e.g. after
 * on/off, which re-reads only the status) keeps the newer fields it does not carry instead of blanking them.
 */
export function readInfo(d: any, prev?: CampInfo | null): CampInfo {
  const type = typeof d?.schedule_type === "string" ? d.schedule_type : null;
  const base = Number(d?.roas_bid);
  const has = (k: string) => !!d && typeof d === "object" && k in d;
  const ab = d?.auto_budget && typeof d.auto_budget === "object" ? d.auto_budget : null;
  const pd = d?.promotion_days && typeof d.promotion_days === "object" ? d.promotion_days : null;
  return {
    no_end: type === "SCHEDULE_FROM_NOW" ? true : type === "SCHEDULE_START_END" ? !d?.schedule_end_time : null,
    base: d?.roas_bid != null && Number.isFinite(base) && base > 0 ? base : null,
    promo: !!d?.promotion_days?.is_enabled,
    roi_protection: has("roi_protection_enabled")
      ? (typeof d.roi_protection_enabled === "boolean" ? d.roi_protection_enabled : null)
      : prev?.roi_protection ?? null,
    auto_budget: has("auto_budget")
      ? (ab ? { enabled: !!ab.auto_budget_enabled, pct: numOrNull(ab.budget_increase_percentage), limit: numOrNull(ab.increase_limit) } : null)
      : prev?.auto_budget ?? null,
    promo_days: has("promotion_days")
      ? (pd ? {
          enabled: !!pd.is_enabled, auto_schedule: !!pd.auto_schedule_enabled, multiplier: numOrNull(pd.roas_bid_multiplier),
          budget_pct: numOrNull(pd.budget_increase_percentage), limit: numOrNull(pd.increase_limit), adjusted_roas_bid: numOrNull(pd.adjusted_roas_bid),
        } : null)
      : prev?.promo_days ?? null,
    max_budget: has("auto_budget") || has("maximum_budget")
      ? numOrNull(ab?.maximum_budget ?? d.maximum_budget)
      : prev?.max_budget ?? null,
  };
}

export const infoKey = (adv: string, cid: string) => `${adv}:cinfo:${cid}`;

/**
 * TikTok's answer when the brand's token may not read /campaign/gmv_max/info/ ("advertiser does not grant you
 * /campaign/gmv_max/info/:GET permission"): the brand connected before the app asked for that permission. The ad
 * account is then not asked again for INFO_DENIED_HOURS, or until the brand reconnects (connected_at after the
 * marker). Marker key "<advertiser_id>:cinfo_denied" in ads_account_cache; the cached infos are left as they are.
 * Used by the history lane (lib/tiktokSync refreshCampInfo) and the ui lane (lib/livePacing, lib/adsGmv).
 */
export const INFO_DENIED_CODE = 40001;
const INFO_DENIED_HOURS = 24;
const deniedKey = (adv: string) => `${adv}:cinfo_denied`;
export const isInfoDenied = (e: unknown) => Number((e as { code?: unknown } | null)?.code) === INFO_DENIED_CODE;

/** The brand's ad accounts whose campaign info TikTok refuses right now (see INFO_DENIED_CODE). */
export async function infoDeniedSet(bid: number): Promise<Set<string>> {
  const rows = await db
    .prepare(
      `SELECT split_part(k.advertiser_id, ':', 1) AS adv FROM ads_account_cache k
         JOIN tiktok_ads_connections c ON c.brand_user_id = k.brand_user_id
        WHERE k.brand_user_id = ? AND k.advertiser_id LIKE '%:cinfo_denied'
          AND k.fetched_at > now() - make_interval(hours => ?)
          AND (c.connected_at IS NULL OR k.fetched_at > c.connected_at)`
    )
    .all<{ adv: string }>(bid, INFO_DENIED_HOURS);
  return new Set(rows.map((r) => String(r.adv)));
}

/** Record that TikTok refused this ad account's campaign info (40001). */
export async function markInfoDenied(bid: number, adv: string, message: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, deniedKey(adv), JSON.stringify({ code: INFO_DENIED_CODE, message: String(message).slice(0, 200) }));
}

/** History lane: a campaign whose info read failed for another reason (not rate, not 40001) waits 12 h. */
export async function markInfoError(bid: number, adv: string, cid: string, message: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, `${adv}:cinfo_err:${cid}`, JSON.stringify({ message: String(message).slice(0, 200) }));
}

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
