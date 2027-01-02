import db from "@/lib/db";
import type { Margin } from "@/lib/margin";

/** TikTok's real charge rate from the shop's statements (written by lib/shopHealth.ts), at most 14 days old. */
const ACTUAL_SQL = "SELECT (h.data->'fees'->>'pct')::float8 AS pct FROM ads_account_cache h";
const ACTUAL_WHERE = "h.advertiser_id = 'sum:health2' AND h.fetched_at > now() - interval '14 days'";

/** The brand's margin settings, or null when no margin is set (profit columns stay hidden). */
export async function getMargin(bid: number): Promise<Margin | null> {
  const r = await db
    .prepare(
      `SELECT m.margin_pct::float8 AS margin_pct, COALESCE(m.affiliate_pct, 0)::float8 AS affiliate_pct,
              m.fee_category, m.shop_type, m.bxp, m.coupon_pct::float8 AS coupon_pct,
              COALESCE(s.packaging_rm + s.other_rm + CASE WHEN a.pct IS NULL THEN s.shipping_rm ELSE 0 END, 0)::float8 AS order_rm, a.pct AS actual_pct,
              COALESCE(s.extra_pct, 0)::float8 AS extra_pct, COALESCE(s.paylater_pct, 0)::float8 AS paylater_pct,
              to_char(m.updated_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS updated_at
         FROM brand_margin m LEFT JOIN brand_cost_settings s ON s.brand_user_id = m.brand_user_id
         LEFT JOIN LATERAL (${ACTUAL_SQL} WHERE h.brand_user_id = m.brand_user_id AND ${ACTUAL_WHERE}) a ON true
        WHERE m.brand_user_id = ? AND m.margin_pct IS NOT NULL`
    )
    .get<Margin>(bid);
  return r ?? null;
}

/** Fee settings even when no gross margin is set (margin_pct 0 then: only for sums that use real product costs). */
export async function getFeeSetup(bid: number): Promise<Margin> {
  const m = await getMargin(bid);
  if (m) return m;
  const a = await db.prepare(`${ACTUAL_SQL} WHERE h.brand_user_id = ? AND ${ACTUAL_WHERE}`).get<{ pct: number | null }>(bid);
  const s = await db.prepare("SELECT extra_pct::float8 AS extra_pct, paylater_pct::float8 AS paylater_pct FROM brand_cost_settings WHERE brand_user_id = ?").get<{ extra_pct: number; paylater_pct: number }>(bid);
  return { margin_pct: 0, affiliate_pct: 0, actual_pct: a?.pct ?? null, extra_pct: s?.extra_pct ?? 0, paylater_pct: s?.paylater_pct ?? 0 };
}

/**
 * The brand's average LIVE order value over the last 30 days (Seller Center GMV ÷ orders): the order value for
 * a LIVE GMV Max break-even. Demo brands read their demo rows, real brands only real rows. Null when no orders.
 */
export async function liveAov(bid: number): Promise<number | null> {
  const r = await db
    .prepare(
      `SELECT SUM(l.gmv)::float8 AS gmv, SUM(l.orders)::float8 AS orders
         FROM tiktok_shop_lives l JOIN users u ON u.id = l.brand_user_id
        WHERE l.brand_user_id = ? AND l.demo = COALESCE(u.brand_demo, false) AND l.orders > 0
          AND l.stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 30`
    )
    .get<{ gmv: number | null; orders: number | null }>(bid);
  return r?.gmv && r?.orders ? Math.round((Number(r.gmv) / Number(r.orders)) * 100) / 100 : null;
}
