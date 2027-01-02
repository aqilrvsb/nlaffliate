import db from "@/lib/db";
import { getFeeSetup } from "@/lib/marginStore";
import { commissionFor, orderRm, productLine, type CostSetup } from "@/lib/margin";

/**
 * Estimated profit from the real cost of each product (Profile → "Modal produk"), for one date range.
 * Sales come from Seller Center per product (99-100% of shop GMV on every brand, checked 2 Jan 2027).
 * Shop GMV is already after the seller's discount, so the discount is NOT taken off again here.
 * Orders: one order can hold several products, so each product's orders are scaled down until they add up to the SHOP's
 * orders; otherwise the per-order fee would be charged two or three times.
 */
const SHOP = "(SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1)";
const r2 = (n: number) => Math.round(n * 100) / 100;
const FULL = 0.95;

export async function costSetup(bid: number): Promise<CostSetup> {
  const r = await db.prepare(
    `SELECT packaging_rm::float8 AS packaging_rm, shipping_rm::float8 AS shipping_rm, other_rm::float8 AS other_rm,
            extra_pct::float8 AS extra_pct, paylater_pct::float8 AS paylater_pct, ads_sst, target_pct::float8 AS target_pct
       FROM brand_cost_settings WHERE brand_user_id = ?`).get<CostSetup>(bid);
  return r ?? { packaging_rm: 0, shipping_rm: 0, other_rm: 0, extra_pct: 0, paylater_pct: 0, ads_sst: false, target_pct: null };
}

export type CostRow = { id: string; title: string; image: string | null; gmv: number; units: number; orders: number; price: number; cost: number | null };

/** Products with sales in the range, biggest first, with the cost the brand typed in. */
export async function costRows(bid: number, from: string, to: string): Promise<CostRow[]> {
  const rows = await db.prepare(
    `SELECT d.product_id AS id, (array_agg(d.title ORDER BY d.stat_date DESC) FILTER (WHERE d.title IS NOT NULL))[1] AS title,
            (array_agg(d.image_url ORDER BY d.stat_date DESC) FILTER (WHERE d.image_url IS NOT NULL))[1] AS image,
            SUM(d.gmv)::float8 AS gmv, SUM(COALESCE(NULLIF(d.items_sold, 0), d.orders, 0))::float8 AS units, SUM(d.orders)::float8 AS orders,
            MAX(c.cost_rm)::float8 AS cost
       FROM tiktok_shop_product_daily d
       LEFT JOIN brand_product_costs c ON c.brand_user_id = d.brand_user_id AND c.product_id = d.product_id
      WHERE d.brand_user_id = ? AND d.shop_id = ${SHOP} AND d.stat_date BETWEEN ?::date AND ?::date AND d.gmv > 0
      GROUP BY 1 ORDER BY 4 DESC`).all<any>(bid, bid, from, to);
  return rows.map((r) => ({
    id: String(r.id), title: r.title ?? String(r.id), image: r.image ?? null, gmv: r2(Number(r.gmv) || 0), units: Number(r.units) || 0, orders: Number(r.orders) || 0,
    price: Number(r.units) > 0 ? r2(Number(r.gmv) / Number(r.units)) : 0, cost: r.cost == null ? null : Number(r.cost),
  }));
}

/** Shop orders ÷ the products' own order counts added up (1 when unknown, never above 1). */
export const orderScale = (rows: CostRow[], shopOrders: number) => { const o = rows.reduce((a, r) => a + r.orders, 0); return o > 0 && shopOrders > 0 ? Math.min(1, shopOrders / o) : 1; };

export async function productPnl(bid: number, from: string, to: string, shop: { gmv: number; orders: number }, spend: number) {
  const rows = await costRows(bid, from, to);
  const known = rows.filter((r) => r.cost != null);
  if (!known.length) return null;
  const [s, m] = await Promise.all([costSetup(bid), getFeeSetup(bid)]);
  const all = Math.max(shop.gmv, rows.reduce((a, r) => a + r.gmv, 0));
  const gmv = known.reduce((a, r) => a + r.gmv, 0), coverage = all > 0 ? gmv / all : 0, full = coverage >= FULL;
  const scale = orderScale(rows, shop.orders);
  const lines = known.map((r) => ({ ...r, ...productLine(m, s, r.gmv, r.orders * scale, r.units, r.cost!) }));
  const sum = (k: "cogs" | "fee_pct_rm") => lines.reduce((a, l) => a + l[k], 0);
  const orders = scale * known.reduce((a, r) => a + r.orders, 0);
  const own = m.actual_pct != null ? s.packaging_rm + s.other_rm : s.packaging_rm + s.shipping_rm + s.other_rm;
  const cogs = sum("cogs"), fees = sum("fee_pct_rm") + orders * (orderRm(m, s) - own), ops = orders * own;
  const before = gmv - cogs - fees - ops, ads = spend * (s.ads_sst ? 1.08 : 1);
  return {
    gmv: r2(gmv), cogs: r2(cogs), fees: r2(fees), ops: r2(ops), before_ads: r2(before), ads: r2(ads), coverage, full,
    /** Ads belong to the whole shop, so a net profit exists only when (nearly) every product has its cost. */
    net: full ? r2(before - ads) : null,
    missing: rows.length - known.length, category_picked: commissionFor(m).picked, actual_pct: m.actual_pct ?? null, affiliate_pct: m.affiliate_pct,
    lines: lines.map((l) => ({ id: l.id, title: l.title, gmv: l.gmv, units: l.units, price: l.price, cost: l.cost!, before_ads: r2(l.before_ads), pct: l.gmv > 0 ? (l.before_ads / l.gmv) * 100 : 0 })),
  };
}
export type ProductPnl = NonNullable<Awaited<ReturnType<typeof productPnl>>>;
