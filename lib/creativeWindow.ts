/**
 * The creative readers' daily window (data diet step 4). Client-safe: no imports — the date picker uses it too.
 *
 * Creative rows of the last CREATIVE_DAILY_DAYS days are read day by day; before the boundary (the first day of the
 * month that holds the oldest of those days) they are read as whole months (lib/creativeSource.ts, setting
 * creative_reader_mode = 'mixed'). A range that starts before the boundary is snapped to whole months there.
 */
export const CREATIVE_DAILY_DAYS = 60;

function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
/** Last day of the month of a YYYY-MM-DD date. */
export function monthEnd(d: string): string {
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** First day served day by day (YYYY-MM-DD) for a given MYT today. */
export function creativeBoundary(today: string, days = CREATIVE_DAILY_DAYS): string {
  return monthStart(addDays(today, -(days - 1)));
}

/** A range that starts before the boundary, snapped to whole months there (From to its month start; a To that is
 *  also before the boundary to its month end). Inside the window nothing changes. */
export function snapCreativeRange(from: string, to: string, boundary: string): { from: string; to: string; snapped: boolean } {
  if (from >= boundary) return { from, to, snapped: false };
  const f = monthStart(from);
  const t = to < boundary ? monthEnd(to) : to;
  return { from: f, to: t, snapped: f !== from || t !== to };
}
