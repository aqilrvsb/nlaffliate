/**
 * Profit layer (M4): the brand's own estimated gross margin + TikTok Shop Malaysia
 * seller fees → "ROI pulang modal" (break-even ROI) and "untung anggaran".
 * Pure: safe on the client. Everything here is an ESTIMATE and is labelled so in the UI.
 */

/**
 * TikTok Shop Malaysia seller fees, hard-coded. Commission differs by category,
 * so this is a typical figure, not the brand's exact rate. The 8% SST on the fee
 * is already included in each figure.
 */
export const MY_FEES = {
  /** When these figures were last checked (shown as "disemak"). */
  reviewed: "2026-12-17",
  /** Commission ~12% + 8% SST. */
  commission_pct: 12.96,
  /** Transaction (payment) fee ~3.5% + 8% SST. */
  transaction_pct: 3.78,
  /** Platform fee per order, before SST. */
  platform_fee_base_rm: 0.5,
  /** Platform fee per order with 8% SST. */
  platform_fee_rm: 0.54,
} as const;

/** The brand's settings: gross margin % ((price − product cost) ÷ price) and optional affiliate commission %. */
export type Margin = { margin_pct: number; affiliate_pct: number; updated_at?: string | null };

/** Share of GMV left for ad spend + profit, before the per-order platform fee. */
export const keepShare = (m: Margin) =>
  (m.margin_pct - MY_FEES.commission_pct - MY_FEES.transaction_pct - (m.affiliate_pct || 0)) / 100;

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

/** Estimated profit (RM) after product cost, TikTok fees, affiliate commission and ad spend. */
export function estProfit(m: Margin, gmv: number, orders: number, spend: number): number {
  return gmv * keepShare(m) - orders * MY_FEES.platform_fee_rm - spend;
}

/** Average order value, or null without orders. */
export const aovOf = (gmv: number, orders: number) => (orders > 0 && gmv > 0 ? gmv / orders : null);
