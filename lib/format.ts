/**
 * Money for display: 7989197 -> "RM7,989,197.00". Always thousand-separated
 * with exactly two decimals. Numeric columns arrive from postgres.js as
 * strings, so string input is accepted; anything non-finite renders "RM0.00".
 */
export function fmtRM(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return `RM${safe.toLocaleString("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Money or an em dash when there's nothing to show — the common table/stat
 * case where a missing value must read "—" rather than "RM0.00".
 */
/** Cost per view: usually under one sen, so small values keep 4 decimals (RM0.0071). */
export function fmtCpv(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n > 0 && n < 0.1 ? `RM${n.toFixed(4)}` : fmtRM(n);
}

export function fmtRMor(value: number | string | null | undefined, dash = "—"): string {
  if (value == null || value === "") return dash;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? fmtRM(n) : dash;
}

/**
 * Plain count with thousand separators: 12345 -> "12,345". `decimals`
 * controls fixed decimal places (default 0). Non-finite input renders "0".
 */
export function fmtNum(
  value: number | string | null | undefined,
  decimals = 0
): string {
  const n = typeof value === "number" ? value : Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toLocaleString("en-MY", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Count or an em dash when null/blank: 12345 -> "12,345", null -> "—". */
export function fmtNumOr(value: number | string | null | undefined, dash = "—"): string {
  if (value == null || value === "") return dash;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? fmtNum(n) : dash;
}

/**
 * Parse a user-typed number tolerant of thousand separators and currency
 * symbols: "1,871.15" -> 1871.15, "RM2,000" -> 2000. Plain parseFloat stops at
 * the first comma ("1,871.15" -> 1), which silently wrecked auto-calculated ROI
 * / Cost-per-order. Returns NaN when there's no number, so callers can guard
 * with Number.isFinite.
 */
export function parseNum(v: string | number | null | undefined): number {
  if (typeof v === "number") return v;
  return parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
}

/** "14:30" -> "2:30 PM". Returns "" for empty/invalid input. */
export function fmtTime(t?: string | null): string {
  if (!t) return "";
  const [hRaw, mRaw] = String(t).split(":");
  const h24 = Number(hRaw);
  if (!Number.isFinite(h24)) return String(t);
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${(mRaw ?? "00").padStart(2, "0")} ${suffix}`;
}

/**
 * "2026-07-21" -> "21-07-2026". Dates are stored ISO (sortable) and only
 * formatted for display.
 */
export function fmtDate(d?: string | null): string {
  if (!d) return "";
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(d);
}

/** "10:00","12:00" -> "10:00 AM – 12:00 PM". End is optional. */
export function fmtTimeRange(start?: string | null, end?: string | null): string {
  const s = fmtTime(start);
  const e = fmtTime(end);
  return e ? `${s} – ${e}` : s;
}

/**
 * Parse a live duration into seconds. Handles the TikTok recap format
 * ("2h 0m 25s", "45m 10s", "90s") and clock format ("02:00:25", "20:15").
 * Returns 0 for anything unrecognised so sums stay safe.
 */
export function durationToSeconds(d?: string | null): number {
  if (!d) return 0;
  const str = String(d).trim();

  const h = str.match(/(\d+)\s*h/i);
  const m = str.match(/(\d+)\s*m/i);
  const s = str.match(/(\d+)\s*s/i);
  if (h || m || s) {
    return (
      (h ? Number(h[1]) * 3600 : 0) +
      (m ? Number(m[1]) * 60 : 0) +
      (s ? Number(s[1]) : 0)
    );
  }

  // clock style hh:mm:ss or mm:ss
  const parts = str.split(":").map((p) => Number(p));
  if (parts.length && parts.every((n) => Number.isFinite(n))) {
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  return 0;
}

/** 7225 -> "2h 0m 25s". Under an hour -> "45m 10s". Under a minute -> "25s". */
export function fmtDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  // Seconds are kept at every scale: hourly commission bills them, so a total
  // that silently drops them cannot be reconciled against what is paid.
  if (h) return `${h}h ${m}m ${s}s`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * Split a stored duration into hours/minutes/seconds for editing.
 * Anything unparseable comes back as zeros rather than throwing.
 */
export function splitDuration(d?: string | null): { h: number; m: number; s: number } {
  const total = durationToSeconds(d);
  return {
    h: Math.floor(total / 3600),
    m: Math.floor((total % 3600) / 60),
    s: total % 60,
  };
}

/**
 * Build the stored form from parts: always "Xh Ym Zs".
 *
 * Kept full even when a part is zero — the recap screenshots read "2h 0m 25s",
 * and durationToSeconds round-trips it exactly. Returns "" for a zero
 * duration so an untouched field stores NULL instead of "0h 0m 0s".
 */
export function joinDuration(h: number, m: number, s: number): string {
  const total = (h || 0) * 3600 + (m || 0) * 60 + (s || 0);
  if (total <= 0) return "";
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${hh}h ${mm}m ${ss}s`;
}

/**
 * Hours actually streamed, from the recorded duration ("2h 0m 25s").
 *
 * Hourly commission used to bill the booked slot, but a slot is a plan — the
 * affiliate is paid for the time they were actually live. Seconds are kept
 * whole (25s of a RM30/hour rate is real money at scale), so the division
 * happens once, at the end, rather than rounding a per-second rate first.
 */
export function durationHours(duration?: string | null): number {
  return durationToSeconds(duration) / 3600;
}

export type CommissionInput = {
  commission_type: "percent" | "hour" | null;
  commission_value: number | null;
};

/**
 * What one TikTok link earned.
 *   percent -> rate% of sales
 *   hour    -> rate x hours streamed (see durationHours)
 * Returns 0 when no commission is configured, so totals stay additive.
 */
export function commissionFor(
  c: CommissionInput,
  sales: number,
  hours: number
): number {
  if (!c.commission_type || c.commission_value == null) return 0;
  const amount =
    c.commission_type === "percent"
      ? (sales * c.commission_value) / 100
      : hours * c.commission_value;
  return Math.round(amount * 100) / 100;
}

/** Sum a list of duration strings and format the total. */
export function sumDurations(list: (string | null | undefined)[]): string {
  return fmtDuration(list.reduce((acc, d) => acc + durationToSeconds(d), 0));
}

/** "YYYY-MM-DD HH:MM" (already MYT) → "19/12 15:47", kept on one line. */
export function fmtDmHm(s: string | null | undefined): string {
  if (!s || s.length < 16) return s ?? "";
  return `${s.slice(8, 10)}/${s.slice(5, 7)}\u00a0${s.slice(11, 16)}`;
}
