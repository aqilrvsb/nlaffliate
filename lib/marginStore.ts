import db from "@/lib/db";
import type { Margin } from "@/lib/margin";

/** The brand's margin settings, or null when no margin is set (profit columns stay hidden). */
export async function getMargin(bid: number): Promise<Margin | null> {
  const r = await db
    .prepare(
      `SELECT margin_pct::float8 AS margin_pct, COALESCE(affiliate_pct, 0)::float8 AS affiliate_pct,
              to_char(updated_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS updated_at
         FROM brand_margin WHERE brand_user_id = ? AND margin_pct IS NOT NULL`
    )
    .get<Margin>(bid);
  return r ?? null;
}
