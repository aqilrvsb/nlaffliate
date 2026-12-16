import db from "@/lib/db";
import { adsState } from "@/lib/shopJoin";
import { programPauses, type ProgramPause } from "@/lib/adsSelfChange";

/**
 * M7 — Growth Reinvestment radar (TikTok Shop Malaysia, rules from 15 Sep 2026: sellers with a
 * 30-day average daily GMV above USD 250 and an ad take rate below 5% (3% for electronics) can be
 * auto-enrolled on the 15th; 3–5% of GMV is then reinvested into an auto GMV Max campaign and the
 * seller's own GMV Max campaigns are paused. Opt-out via the Account Manager or a ticket.)
 *
 * There is no API flag for enrolment, so this is a "kemungkinan" read from data we already sync:
 *   - 30-day average daily shop GMV (Seller Center, selected shop, the 30 full days before today)
 *   - take rate = GMV Max spend ÷ shop GMV over the same days (linked ad accounts only)
 *   - days on which 2+ brand GMV Max campaigns were paused by TikTok (not a person, not us)
 * USD 250 uses the brand's fixed USD rate when set, else ≈ RM1,000 (marked anggaran).
 */
export type GrowthRadar = {
  from: string; to: string; shop_days: number;
  shop_linked: boolean; ads_ready: boolean;
  avg_gmv: number | null; shop_gmv: number | null; spend: number | null;
  /** % (e.g. 4.1), null when it can't be computed. */
  take_rate: number | null;
  threshold_rm: number; threshold_fixed: boolean;
  take_limit: number; take_limit_elec: number;
  /** Ad accounts billing in a currency with no rate set: their spend is not counted. */
  uncounted: string[];
  gmv_over: boolean | null; take_under: boolean | null;
  at_risk: boolean | null;
  /** Next 15th (MYT), "YYYY-MM-DD". */
  next_enrol: string;
  pauses: ProgramPause[];
};

const USD_THRESHOLD = 250;
const RM_FALLBACK = 1000;

export async function growthRadar(bid: number): Promise<GrowthRadar> {
  const w = await db
    .prepare(
      `SELECT to_char(d - 30, 'YYYY-MM-DD') AS f, to_char(d - 1, 'YYYY-MM-DD') AS t,
              to_char(CASE WHEN extract(day FROM d) <= 15 THEN date_trunc('month', d) + interval '14 days'
                           ELSE date_trunc('month', d) + interval '1 month 14 days' END, 'YYYY-MM-DD') AS next15
         FROM (SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS d) x`
    )
    .get<{ f: string; t: string; next15: string }>();
  const { f: from, t: to, next15 } = w!;

  const shop = await db
    .prepare(
      `SELECT (SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1) AS shop_id,
              EXISTS (SELECT 1 FROM tiktok_shop_connections WHERE brand_user_id = ? AND revoked_at IS NULL) AS conn`
    )
    .get<{ shop_id: string | null; conn: boolean }>(bid, bid);
  const shopLinked = !!shop?.conn && !!shop?.shop_id;
  const s = shopLinked
    ? await db
        .prepare(
          `SELECT COUNT(*)::int AS days, COALESCE(SUM(gmv), 0)::float8 AS gmv FROM tiktok_shop_daily
            WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<{ days: number; gmv: number }>(bid, shop!.shop_id, from, to)
    : null;

  // Spend is known when GMV Max data is in, or a picked ad account finished its history pull with
  // no GMV Max rows at all (it really spent RM0 — e.g. a shop that never ran GMV Max).
  const ads = await adsState(bid);
  const synced = (await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM tiktok_ads_links
                       WHERE brand_user_id = ? AND selected AND link_status = 'linked' AND history_done) AS ok`
    )
    .get<{ ok: boolean }>(bid))?.ok;
  const known = ads.ready || !!synced;
  const spend = known
    ? (await db
        .prepare(
          `SELECT COALESCE(SUM(cost), 0)::float8 AS spend FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<{ spend: number }>(bid, from, to))!.spend
    : null;
  const uncounted = known
    ? (await db
        .prepare(`SELECT DISTINCT currency FROM tiktok_ads_links WHERE brand_user_id = ? AND link_status = 'no_rate' AND currency IS NOT NULL`)
        .all<{ currency: string }>(bid)).map((r) => r.currency)
    : [];

  const usd = await db
    .prepare(`SELECT per_myr::float8 AS per_myr FROM brand_fx_rates WHERE brand_user_id = ? AND currency = 'USD' AND per_myr > 0`)
    .get<{ per_myr: number }>(bid);
  // brand_fx_rates: 1 MYR = per_myr units of the currency → USD 250 = 250 / per_myr MYR.
  const threshold = usd?.per_myr ? USD_THRESHOLD / usd.per_myr : RM_FALLBACK;

  const days = s?.days ?? 0;
  const avg = s && days > 0 ? s.gmv / days : null;
  const take = spend != null && s && s.gmv > 0 ? (spend / s.gmv) * 100 : null;
  const gmvOver = avg == null ? null : avg > threshold;
  // Spend of an ad account with no exchange rate is missing: a counted take rate under the limit may
  // only be low because of that, so it can't be judged until the rate is set. At or above the limit
  // it stays a clear "no" (the missing spend can only raise it).
  const takeUnder = take == null ? null : take < 5 ? (uncounted.length ? null : true) : false;
  const atRisk = gmvOver === false || takeUnder === false ? false : gmvOver && takeUnder ? true : null;

  return {
    from, to, shop_days: days, shop_linked: shopLinked, ads_ready: known,
    avg_gmv: avg, shop_gmv: s?.gmv ?? null, spend, take_rate: take,
    threshold_rm: threshold, threshold_fixed: !!usd?.per_myr, take_limit: 5, take_limit_elec: 3,
    uncounted, gmv_over: gmvOver, take_under: takeUnder, at_risk: atRisk, next_enrol: next15,
    pauses: await programPauses(bid, 30),
  };
}
