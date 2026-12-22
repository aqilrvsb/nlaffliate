/**
 * A LIVE's ROAS wherever it is printed: the WhatsApp report, the LIVE Sekarang card and the Report
 * LIVE "copy WhatsApp" text (pure — safe for both server and client).
 *
 * Owner 22-12-2026 (second decision, replaces "sales ÷ spend" from the morning): the main figure is
 * TikTok's GMV Max ROI = GMV Max gross ÷ spend, the number the LIVE Dashboard shows. TikTok's gross
 * reaches us after the sales do, so while it is still 0 and the LIVE already has Seller Center sales,
 * sales ÷ spend stands in, marked as an estimate ("(anggaran)").
 *   - "Arrived" is decided by the data, not a fixed delay: gross > 0.
 *   - Spend 0 → 0 (the SPEND X JALAN alarm covers it); no gross and no sales → 0.
 *   - Both sides at the cents shown, so the printed ROAS = printed numbers.
 */
export type LiveRoas = { v: number; est: boolean };

const cents = (n: number | null | undefined) => Math.round((Number(n) || 0) * 100) / 100;

export function liveRoas(gross: number | null | undefined, sales: number | null | undefined, spend: number | null | undefined): LiveRoas {
  const s = cents(spend);
  if (!(s > 0)) return { v: 0, est: false };
  const g = cents(gross);
  if (g > 0) return { v: g / s, est: false };
  const x = cents(sales);
  return x > 0 ? { v: x / s, est: true } : { v: 0, est: false };
}

/** "4.09", "2.44 (anggaran)" or "0" — the WhatsApp line's value. */
export const liveRoasText = (r: LiveRoas, tag = "anggaran") =>
  r.v > 0 ? `${r.v.toFixed(2)}${r.est ? ` (${tag})` : ""}` : "0";
