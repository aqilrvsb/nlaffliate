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
};

/** The commission used for a brand, and whether it is only the default (category not picked yet). */
export function commissionFor(m: Margin): { pct: number; picked: boolean } {
  const p = commissionOf(m.fee_category, m.shop_type ?? "MARKETPLACE", !!m.bxp);
  return p == null ? { pct: MY_FEES.default_commission_pct, picked: false } : { pct: p, picked: true };
}

/** Every %-fee together: commission + transaction + BXP. */
export const feePct = (m: Margin) => commissionFor(m).pct + MY_FEES.transaction_pct + (m.bxp ? MY_FEES.bxp_pct : 0);

/**
 * Share of GMV left for ad spend + profit, before the per-order platform fee. GMV Max counts GMV before the
 * seller's discount; the discount is money the brand doesn't get, and TikTok charges its fees on the price after it.
 */
export function keepShare(m: Margin): number {
  const c = (m.coupon_pct || 0) / 100;
  return m.margin_pct / 100 - c - ((feePct(m) + (m.affiliate_pct || 0)) / 100) * (1 - c);
}

/**
 * ROI (GMV ÷ spend) at which the estimated profit is 0. Below it, every ad sale loses money.
 * aov = average order value (spreads the per-order fee); null/0 → fee left out.
 * null result = no ROI breaks even (fees + commission ≥ margin).
 */
export function breakEvenRoi(m: Margin, aov: number | null | undefined): number | null {
  const perOrder = aov && aov > 0 ? MY_FEES.platform_fee_rm / aov : 0;
  const k = keepShare(m) - perOrder;
  return k > 0 ? 1 / k : null;
}

/** Estimated profit (RM) after product cost, discounts, TikTok fees, affiliate commission and ad spend. */
export function estProfit(m: Margin, gmv: number, orders: number, spend: number): number {
  return gmv * keepShare(m) - orders * MY_FEES.platform_fee_rm - spend;
}

/** Average order value, or null without orders. */
export const aovOf = (gmv: number, orders: number) => (orders > 0 && gmv > 0 ? gmv / orders : null);
