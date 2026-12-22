/**
 * "Terbaik" / "Lemah" chips on Produk & Kreatif (app/brand/tabsInsight.tsx) and the server counts
 * behind them (app/api/brand/stats view=products). One place, so the page and its totals agree.
 * Client-safe: no imports.
 */
export const PERF = {
  /** Top N by GMV (GMV > 0) are "Terbaik". */
  best: { product: 3, creative: 5 },
  /** ROAS < 1 after at least this much spend (RM) is "Lemah". */
  weakMinSpend: { product: 50, creative: 30 },
} as const;
