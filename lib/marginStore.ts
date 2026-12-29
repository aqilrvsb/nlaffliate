import db from "@/lib/db";
import type { Margin } from "@/lib/margin";

/** The brand's margin settings, or null when no margin is set (profit columns stay hidden). */
export async function getMargin(bid: number): Promise<Margin | null> {
  const r = await db
    .prepare(
      `SELECT margin_pct::float8 AS margin_pct, COALESCE(affiliate_pct, 0)::float8 AS affiliate_pct,
              fee_category, shop_type, bxp, coupon_pct::float8 AS coupon_pct,
              to_char(updated_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS updated_at
         FROM brand_margin WHERE brand_user_id = ? AND margin_pct IS NOT NULL`
    )
    .get<Margin>(bid);
  return r ?? null;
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
