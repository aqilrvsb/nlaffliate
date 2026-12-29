import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { protectionDays } from "@/lib/roiProtection";
import { NO_COUNTS, type ProtCounts } from "@/lib/roiProtectionRules";
import { writeGate } from "@/lib/adsWrite";
import { type CampInfo, getInfos, infoDeniedSet, isInfoDenied, markInfoDenied, putInfo, readInfo, splitTarget } from "@/lib/campInfo";
import { demoOnAirCard } from "@/lib/demoPersona";
import { CARD_AUTO, CARD_PROMO, cardMaxToday } from "@/lib/liveCardSpec";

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
  /** Budget of today's boosts on this campaign's LIVEs (Viewer / Creative Boost, Max Delivery), on top of `budget`. */
  boost_budget?: number;
  /** Today's spend (MYT day): the larger of the campaign's daily row and its LIVE rooms today. */
  spend_today: number;
  /** The two parts of spend_today: the campaign's daily row for today (null = today's row not synced yet) … */
  spend_campaign?: number | null;
  /** … and the sum of the campaign's LIVE rooms launched today. */
  spend_rooms?: number;
  /** Max Delivery only: true = no end time, false = has one, null = not known (not read / not readable). */
  no_end: boolean | null;
  demo: boolean;
  /** LIVE on air now (the card's "Kawal iklan" block). */
  on_air?: boolean;
  /** ROI target changes today (our audit + TikTok's change log; TikTok allows 2 a day). On-air campaigns only. */
  roi_changes_today?: number;
  /** Today's ROI-protection counters (same source as roi_changes_today). On-air only; absent = unknown. */
  prot_counts?: ProtCounts;
  /** Today's budget increases sent through the app (ads_write_audit; rehearsals in dry_run). On-air only; absent = unknown. */
  topups_today?: number;
  /** The campaign's synced daily row for today (MYT day): cost, gross, orders. null = today's row not synced yet. */
  day?: { cost: number; gross: number; orders: number } | null;
  /** Campaign info (on-air only, ≤10 min cache — lib/campInfo.ts): TikTok's roi_protection_enabled; null/absent = unknown. */
  roi_protection?: boolean | null;
  /** Campaign info: auto budget, promotion days, auto budget's maximum budget today (null/absent = unknown). */
  auto_budget?: CampInfo["auto_budget"];
  promo_days?: CampInfo["promo_days"];
  max_budget?: number | null;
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
  // The card's base ROI target / end time: refresh its cache from the same read-back (fields the read-back
  // does not carry, e.g. ROI protection after on/off, are kept from the cached entry).
  const prev = (await getInfos(bid, [{ campaign_id: cid, advertiser_id: adv }], 7 * 24 * 60).catch(() => null))?.get(cid) ?? null;
  await putInfo(bid, adv, cid, readInfo(v, prev)).catch(() => null);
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

const SCHED_TTL_MIN = 10;

export async function livePacing(bid: number): Promise<Pacing[]> {
  const rows = await db
    .prepare(
      `WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS today),
       c AS (
         SELECT DISTINCT ON (campaign_id) campaign_id, advertiser_id, campaign_name, tt_account_name, operation_status,
                bid_type, roas_bid, target_roi_budget, max_delivery_budget, stat_date, cost, gross_revenue, orders, demo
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
              (CASE WHEN c.stat_date = (SELECT today FROM d) THEN COALESCE(c.cost, 0) END)::float8 AS spend_campaign,
              COALESCE(r.cost, 0)::float8 AS spend_rooms,
              c.demo, (live.campaign_id IS NOT NULL) AS on_air,
              (c.stat_date = (SELECT today FROM d)) AS day_today,
              COALESCE(c.cost, 0)::float8 AS day_cost, COALESCE(c.gross_revenue, 0)::float8 AS day_gross, COALESCE(c.orders, 0)::int AS day_orders
         FROM c LEFT JOIN r USING (campaign_id) LEFT JOIN live USING (campaign_id)
        WHERE c.operation_status = 'ENABLE' OR live.campaign_id IS NOT NULL`
    )
    .all<Omit<Pacing, "no_end" | "day"> & { on_air: boolean; day_today: boolean; day_cost: number; day_gross: number; day_orders: number }>(bid, bid, bid);

  const out: Pacing[] = rows.map(({ day_today, day_cost, day_gross, day_orders, ...p }) => ({
    ...p, no_end: null,
    // The campaign's own synced row for today (the ROI-protection strip's orders / cost / gross); null until it is synced.
    day: day_today ? { cost: day_cost, gross: day_gross, orders: day_orders } : null,
  }));
  // "Perubahan ROI hari ini: n/2" on the cards — only when something is on air (the wall polls every minute).
  // Same pass: today's protection counters and top-ups (LIVE card strip).
  if (rows.some((p) => p.on_air)) {
    const prot = await protectionDays(bid, null).catch(() => null);
    if (prot)
      for (const p of out) {
        if (!p.on_air) continue;
        const d = prot.days.get(p.campaign_id);
        p.roi_changes_today = d?.counts.changes ?? 0;
        p.prot_counts = d?.counts ?? { ...NO_COUNTS };
        p.topups_today = d?.topups ?? 0;
      }
  }
  // On-air campaigns: Max Delivery end time, and the base ROI target (promotion days, see the header).
  const air = rows.filter((p) => p.on_air && !p.demo);
  if (air.length) {
    const info = await campaignInfo(bid, air);
    for (const p of out) {
      const i = info.get(p.campaign_id);
      if (!i) continue;
      p.roi_protection = i.roi_protection ?? null;
      p.auto_budget = i.auto_budget ?? null;
      p.promo_days = i.promo_days ?? null;
      p.max_budget = i.max_budget ?? null;
      if (p.bid_type === "NO_BID") { p.no_end = i.no_end; continue; }
      const sp = splitTarget(p.target, i);
      p.target = sp.target;
      p.promo_target = sp.promo;
    }
  }
  // Demo (practice brand): the campaign facts TikTok would return, from fixed fixtures — never a TikTok call.
  for (const p of out) {
    if (!p.demo || !p.on_air) continue;
    const fx = demoOnAirCard(p.account);
    if (!fx) continue;
    if (fx.roi_protection != null) p.roi_protection = fx.roi_protection;
    // Auto budget as the card's own one-tap sets it (CARD_AUTO, +50% × 3); its ceiling only where the fixture says
    // TikTok's answer carries maximum_budget (base × 2.5, the most +50% × 3 can reach).
    if (fx.auto) {
      p.auto_budget = fx.auto.enabled ? { enabled: true, pct: CARD_AUTO.pct, limit: CARD_AUTO.limit } : { enabled: false, pct: null, limit: null };
      p.max_budget = fx.auto.enabled && fx.auto.max && p.budget != null ? cardMaxToday(p.budget) : null;
    }
    if (fx.promo != null && p.bid_type !== "NO_BID")
      p.promo_days = { enabled: fx.promo, auto_schedule: fx.promo, multiplier: fx.promo ? CARD_PROMO.mult : null,
        budget_pct: fx.promo ? CARD_PROMO.pct : null, limit: fx.promo ? CARD_PROMO.limit : null, adjusted_roas_bid: null };
  }
  return out;
}

/** On-air campaigns → their /campaign/gmv_max/info/ facts, from a 10-minute cache or TikTok (≤10 reads a call). */
async function campaignInfo(bid: number, list: { campaign_id: string; advertiser_id: string }[]): Promise<Map<string, CampInfo>> {
  const out = await getInfos(bid, list, SCHED_TTL_MIN);
  // Ad accounts whose token may not read campaign info (40001, lib/campInfo) are not asked: no chip, as before.
  const denied = await infoDeniedSet(bid).catch(() => new Set<string>());
  const need = list.filter((p) => !out.has(p.campaign_id) && !denied.has(p.advertiser_id));
  if (!need.length) return out;

  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return out;
  let token: string;
  try { token = decryptToken(conn.access_token_enc); } catch { return out; }
  await withTtContext(bid, "ui", 8_000, async () => {
    for (const p of need.slice(0, 10)) {
      if (denied.has(p.advertiser_id)) continue;
      let info: CampInfo = { no_end: null, base: null, promo: false };
      try {
        info = readInfo(await ttFetch("/campaign/gmv_max/info/", {
          token, bigIntSafe: true, query: { advertiser_id: p.advertiser_id, campaign_id: p.campaign_id },
        }));
      } catch (e) {
        // unreadable now: no chip, the synced target stays; retried after the cache window
        if (isInfoDenied(e)) {
          denied.add(p.advertiser_id);
          await markInfoDenied(bid, p.advertiser_id, String((e as Error)?.message || e)).catch(() => null);
          continue; // no empty entry over a good cached one
        }
      }
      out.set(p.campaign_id, info);
      await putInfo(bid, p.advertiser_id, p.campaign_id, info);
    }
  }).catch(() => null);
  return out;
}
