import { commissionOf, type ShopType } from "@/lib/shopFees";

/**
 * Profit layer (M4): the brand's own estimated gross margin + TikTok Shop Malaysia
 * seller fees → "ROI pulang modal" (break-even ROI) and "untung anggaran".
 * Pure: safe on the client. Everything here is an ESTIMATE and is labelled so in the UI.
 */

/** TikTok Shop Malaysia seller fees (8% SST included in each %). Commission by category: lib/shopFees.ts. */
export const MY_FEES = {
  /** When these figures were last checked (shown as "disemak"). */
  reviewed: "2026-12-30",
  /** Used until the brand picks its category: Skincare, Marketplace, non-BXP. */
  default_commission_pct: 16.74,
  /** Transaction (payment) fee 3.5% + 8% SST. */
  transaction_pct: 3.78,
  /** The same fee for orders paid with TikTok PayLater, from 16 Oct 2026. Source: seller-my.tiktok.com/university/essay?knowledge_id=10013511 */
  transaction_paylater_pct: 4.86,
  /** BXP (voucher programme) fee 4.5% + 8% SST, only for sellers in the programme. */
  bxp_pct: 4.86,
  /** Platform fee per order, before SST. */
  platform_fee_base_rm: 0.5,
  /** Platform fee per order with 8% SST. */
  platform_fee_rm: 0.54,
} as const;

/**
 * The brand's settings: gross margin % ((price − product cost) ÷ price, before any discount), optional affiliate
 * commission %, its fee category / shop type / BXP, and the average seller-paid discount or coupon as % of the price.
 */
export type Margin = {
  margin_pct: number; affiliate_pct: number; updated_at?: string | null;
  fee_category?: string | null; shop_type?: ShopType; bxp?: boolean; coupon_pct?: number;
  /** From "Modal produk": packaging + shipping + other cost per order, other programme fees, share of PayLater orders. */
  order_rm?: number; extra_pct?: number; paylater_pct?: number;
  /** TikTok's own statements (lib/shopHealth.ts fees): every charge together in %, used instead of the official rates. */
  actual_pct?: number | null;
};

/** Costs the brand types in next to the cost of each product (Profile → "Modal produk"). */
export type CostSetup = { packaging_rm: number; shipping_rm: number; other_rm: number; extra_pct: number; paylater_pct: number; ads_sst: boolean; target_pct: number | null };

/** The commission used for a brand, and whether it is only the default (category not picked yet). */
export function commissionFor(m: Margin): { pct: number; picked: boolean } {
  const p = commissionOf(m.fee_category, m.shop_type ?? "MARKETPLACE", !!m.bxp);
  return p == null ? { pct: MY_FEES.default_commission_pct, picked: false } : { pct: p, picked: true };
}

/** Every %-fee together: commission + transaction + BXP. */
export const feePct = (m: Margin) => commissionFor(m).pct + MY_FEES.transaction_pct + (m.bxp ? MY_FEES.bxp_pct : 0)
  + (m.extra_pct || 0) + ((m.paylater_pct || 0) / 100) * (MY_FEES.transaction_paylater_pct - MY_FEES.transaction_pct);

/** Everything TikTok keeps, in %: from its statements when we can read them, else official rates + the affiliate commission. */
export const takePct = (m: Margin) => m.actual_pct ?? feePct(m) + (m.affiliate_pct || 0);
/** The RM0.54 per order is already inside the statement rate. */
const platformRm = (m: Margin) => (m.actual_pct != null ? 0 : MY_FEES.platform_fee_rm);
/** Per-order cost the brand pays itself; shipping is inside the statement rate too. */
export const orderRm = (m: Margin, s: CostSetup) => platformRm(m) + s.packaging_rm + s.other_rm + (m.actual_pct != null ? 0 : s.shipping_rm);

/**
 * Share of GMV left for ad spend + profit, before the per-order platform fee. GMV Max counts GMV before the
 * seller's discount; the discount is money the brand doesn't get, and TikTok charges its fees on the price after it.
 */
export function keepShare(m: Margin): number {
  const c = (m.coupon_pct || 0) / 100;
  return m.margin_pct / 100 - c - (takePct(m) / 100) * (1 - c);
}

/**
 * ROI (GMV ÷ spend) at which the estimated profit is 0. Below it, every ad sale loses money.
 * aov = average order value (spreads the per-order fee); null/0 → fee left out.
 * null result = no ROI breaks even (fees + commission ≥ margin).
 */
export function breakEvenRoi(m: Margin, aov: number | null | undefined): number | null {
  const perOrder = aov && aov > 0 ? (platformRm(m) + (m.order_rm || 0)) / aov : 0;
  const k = keepShare(m) - perOrder;
  return k > 0 ? 1 / k : null;
}

/** Estimated profit (RM) after product cost, discounts, TikTok fees, affiliate commission and ad spend. */
export function estProfit(m: Margin, gmv: number, orders: number, spend: number): number {
  return gmv * keepShare(m) - orders * (platformRm(m) + (m.order_rm || 0)) - spend;
}

/**
 * One product's money before ads. gmv here is Seller Center GMV, which is already after the seller's discount, so
 * coupon_pct is not used. m must already hold the brand's extra fees (getFeeSetup).
 */
export function productLine(m: Margin, s: CostSetup, gmv: number, orders: number, units: number, cost: number) {
  const fee_pct_rm = gmv * (takePct(m) / 100), cogs = units * cost;
  const order_rm = orders * orderRm(m, s);
  return { cogs, fee_pct_rm, order_rm, before_ads: gmv - cogs - fee_pct_rm - order_rm };
}

/** Unit price that leaves target % after every cost. adsPct = ad spend as % of sales. null = no price reaches it. */
export function priceFor(m: Margin, s: CostSetup, cost: number, unitsPerOrder: number, adsPct: number, target: number): number | null {
  const left = 1 - (takePct(m) + adsPct + target) / 100;
  const u = unitsPerOrder > 0 ? unitsPerOrder : 1;
  return left > 0 ? (cost + orderRm(m, s) / u) / left : null;
}

/** Average order value, or null without orders. */
export const aovOf = (gmv: number, orders: number) => (orders > 0 && gmv > 0 ? gmv / orders : null);
