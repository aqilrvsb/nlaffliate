/**
 * TikTok's ad group budget minimum, as a number in the ad account's OWN currency (not USD 20 converted by FX).
 *
 * Verified in TikTok Ads Manager on a MYR account (17 Dec 2026): the ad group daily budget field reads "At least 20.00",
 * refuses 19.99 ("Your budget must be a number between 20.00 and 9,999,999.99") and accepts exactly 20.00.
 * USD = 20.00 matches the help centre's "$20". Every other currency is unverified: no block here, TikTok's own error
 * (shown verbatim) is the guard.
 *
 * A LIFETIME ad group budget must be at least the daily minimum × the number of scheduled days (TikTok rule).
 * No imports: the create dialog and the server planners share it.
 */
export const ADGROUP_DAILY_MIN: Record<string, number> = { MYR: 20, USD: 20 };

export type MinBudget = { amount: number; currency: string };

export function minDailyBudget(cur: string): MinBudget | null {
  const a = ADGROUP_DAILY_MIN[cur];
  return a ? { amount: a, currency: cur } : null;
}

export function money(cur: string, n: number): string {
  const v = n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return cur === "MYR" ? `RM${v}` : `${cur} ${v}`;
}

/** Daily budget below TikTok's minimum → the message; at or above (20.00 passes), or an unverified currency → null. */
export function dailyBudgetError(cur: string, budget: number): string | null {
  const m = minDailyBudget(cur);
  if (!m || !(budget < m.amount)) return null;
  return `Bajet minimum TikTok ialah ${money(cur, m.amount)} sehari.`;
}

/** Whole scheduled days between two TikTok "YYYY-MM-DD HH:MM:SS" (UTC) times; null when either is missing or unreadable. */
export function scheduleDays(start: unknown, end: unknown): number | null {
  const p = (v: unknown) => (typeof v === "string" && v ? Date.parse(v.replace(" ", "T") + "Z") : NaN);
  const a = p(start), b = p(end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  return Math.max(1, Math.ceil((b - a) / 86_400_000));
}

/** Lifetime budget below daily minimum × days → the message; otherwise (or unverified currency / unknown days) null. */
export function lifetimeBudgetError(cur: string, budget: number, days: number | null): string | null {
  const m = minDailyBudget(cur);
  if (!m || !days || !(budget < m.amount * days)) return null;
  return `Bajet sepanjang hayat minimum TikTok untuk ${days} hari ialah ${money(cur, m.amount * days)} (${money(cur, m.amount)} × ${days}).`;
}
