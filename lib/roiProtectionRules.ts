/**
 * TikTok's ROI-protection rules for GMV Max, as plain functions (no DB) so the server (plans,
 * campaign list) and the browser (live hint while typing a new ROI) use the same logic.
 *
 * Source: TikTok Help "About ROI protection for GMV Max campaigns" (Dec 2026):
 *   - Product GMV Max: raising the ROI target, or lowering it more than once in a day → no protection that day.
 *   - LIVE GMV Max: changing the ROI target more than 2 times in a day → no protection that day.
 *   - Pausing or deleting the campaign → no protection that day.
 *   - Max Delivery (NO_BID) campaigns are not covered.
 *   - Credit = cost − gross revenue ÷ (daily ROI target × 0.9), only when ROI < 90 % of the target
 *     and the campaign has more than 20 SKU orders that day. The day is the ad account's time zone.
 *
 * Every string here is a fixed BM sentence (an i18n key) — never build one from numbers.
 */

export type ProtCounts = { raises: number; lowers: number; changes: number; paused: boolean; deleted: boolean };
export const NO_COUNTS: ProtCounts = { raises: 0, lowers: 0, changes: 0, paused: false, deleted: false };

export type ProtChange = "raise" | "lower" | "pause" | "delete";
export type CampType = "LIVE" | "PRODUCT";

export type ProtStatus = {
  /** active = still protected today; lost = gone for today; not_covered = Max Delivery; paused = not running. */
  state: "active" | "lost" | "not_covered" | "paused";
  reasons: string[];
  /** What to avoid next while still active. */
  hint: string | null;
  counts: ProtCounts;
  /** Last ROI-target change (account time, "YYYY-MM-DD HH:MI") in the last 3 days, and the day it is safe to change again. */
  last_roi_change: string | null;
  calm_until: string | null;
  /** Estimated credit for today (account currency of the stats = RM), only when the rules make it possible. */
  credit: { amount: number; roi: number; target: number; orders: number } | null;
  /** Counts come from rehearsals (dry_run), not real TikTok changes. */
  rehearsal: boolean;
  /** Of today's changes, how many came from TikTok's change log (made outside this app). */
  external?: number;
  tz: string;
};

export function lostReasons(type: CampType, c: ProtCounts): string[] {
  const r: string[] = [];
  if (c.deleted) r.push("Kempen dipadam hari ini.");
  if (c.paused) r.push("Kempen dihentikan sementara hari ini.");
  if (type === "PRODUCT") {
    if (c.raises > 0) r.push("ROI target dinaikkan hari ini.");
    if (c.lowers > 1) r.push("ROI target diturunkan lebih sekali hari ini.");
  } else if (c.changes > 2) {
    r.push("ROI target diubah lebih 2 kali hari ini.");
  }
  return r;
}

function add(c: ProtCounts, ch: ProtChange): ProtCounts {
  if (ch === "raise") return { ...c, raises: c.raises + 1, changes: c.changes + 1 };
  if (ch === "lower") return { ...c, lowers: c.lowers + 1, changes: c.changes + 1 };
  if (ch === "pause") return { ...c, paused: true };
  return { ...c, deleted: true };
}

const IMPACT: Record<string, string> = {
  "PRODUCT:raise": "Menaikkan ROI target kempen Product menggugurkan ROI protection hari ini.",
  "PRODUCT:lower": "Ini penurunan ROI kali kedua hari ini — kempen Product hanya boleh turun sekali sehari.",
  "LIVE:raise": "Ini perubahan ROI kali ketiga hari ini — kempen LIVE hanya boleh ubah 2 kali sehari.",
  "LIVE:lower": "Ini perubahan ROI kali ketiga hari ini — kempen LIVE hanya boleh ubah 2 kali sehari.",
  pause: "Menghentikan sementara kempen menggugurkan ROI protection untuk hari ini.",
  delete: "Memadam kempen menggugurkan ROI protection untuk hari ini.",
};

/** What one more change does to today's protection. */
export function protectionImpact(type: CampType, bidType: string | null, c: ProtCounts, ch: ProtChange):
  { loses: boolean; already: boolean; reason: string | null } {
  if (bidType === "NO_BID") return { loses: false, already: false, reason: null };
  if (lostReasons(type, c).length) return { loses: false, already: true, reason: null };
  if (!lostReasons(type, add(c, ch)).length) return { loses: false, already: false, reason: null };
  const key = ch === "pause" || ch === "delete" ? ch : `${type}:${ch}`;
  return { loses: true, already: false, reason: IMPACT[key] };
}

/** The next thing to avoid while today's protection is still active. */
export function protectionHint(type: CampType, c: ProtCounts): string {
  if (type === "PRODUCT")
    return c.lowers === 0
      ? "Jangan naikkan ROI target hari ini. Turunkan dibenarkan sekali sahaja."
      : "ROI sudah diturunkan sekali hari ini — sebarang perubahan ROI lagi hari ini menggugurkan ROI protection.";
  if (c.changes === 0) return "ROI target boleh diubah maksimum 2 kali hari ini.";
  if (c.changes === 1) return "ROI sudah diubah sekali hari ini — tinggal 1 perubahan lagi.";
  return "ROI sudah diubah 2 kali hari ini — perubahan ke-3 menggugurkan ROI protection.";
}

/** Today's status for one campaign. */
export function protectionStatus(p: {
  type: CampType; bidType: string | null; status: string; roasBid: number | null;
  counts: ProtCounts; lastRoiChange: string | null; calmUntil: string | null; rehearsal: boolean; tz: string;
  today: { cost: number; gmv: number; orders: number } | null;
}): ProtStatus {
  const base = { counts: p.counts, last_roi_change: p.lastRoiChange, calm_until: p.calmUntil, rehearsal: p.rehearsal, tz: p.tz, credit: null };
  if (p.bidType === "NO_BID")
    return { ...base, state: "not_covered", reasons: ["Max Delivery tidak dilindungi ROI protection."], hint: null };
  const reasons = lostReasons(p.type, p.counts);
  if (reasons.length) return { ...base, state: "lost", reasons, hint: null };
  if (p.status !== "ENABLE") return { ...base, state: "paused", reasons: [], hint: null };
  // Credit estimate: only when the target did not move today (daily target = current target).
  let credit: ProtStatus["credit"] = null;
  const tg = p.roasBid ?? 0;
  const d = p.today;
  if (d && tg > 0 && p.counts.changes === 0 && d.cost > 0 && d.orders > 20) {
    const roi = d.gmv / d.cost;
    const amount = d.cost - d.gmv / (tg * 0.9);
    if (roi < tg * 0.9 && amount > 0) credit = { amount: Math.round(amount * 100) / 100, roi, target: tg, orders: d.orders };
  }
  return { ...base, credit, state: "active", reasons: [], hint: protectionHint(p.type, p.counts) };
}
