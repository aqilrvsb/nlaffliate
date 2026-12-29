import type { SheetLive } from "@/lib/liveSheet";

/** Reporting Sheet LIVE: one LIVE's curves → rows and totals. Pure: used by the page (app/brand/liveSheet.tsx) and the MCP server. */
/** A GMV Max reading older than this says nothing about the row: shown as "—", never guessed. */
const READING_MAX_AGE = 15;
export type Mode = "cum" | "slot";
export type SheetRow = {
  m0: number; m1: number; cpv: number | null; views: number | null; gross: number | null; cost: number | null; roi: number | null;
  vb: number | null; cvb: number | null;
};

export const ms = (w: string) => Date.parse(`${w.slice(0, 19).replace(" ", "T")}Z`);
export const lenOf = (l: SheetLive) => Math.min(48 * 60, Math.max(1, Math.round(((l.end ? ms(l.end) : Date.now() + 8 * 3600_000) - ms(l.start)) / 60_000)));

/** The last reading at or before minute m (0 at the start of the LIVE; null when nothing recent enough). */
function reading(xs: number[][], m: number, maxAge: number): number[] | null {
  if (m <= 0) return [0, 0, 0];
  let hit: number[] | null = null;
  for (const x of xs) { if (x[0] <= m) hit = x; else break; }
  return hit && m - hit[0] <= maxAge ? hit.slice(1) : null;
}

export function sheetRows(l: SheetLive, step: number, mode: Mode): SheetRow[] {
  if (!l.minutes.length && !l.ads.length) return [];
  const len = lenOf(l), n = Math.ceil(len / step), out: SheetRow[] = [];
  const ended = !l.running;
  // Boosts are stored on change only, so an old reading still holds; before the first one there was no boost yet.
  const boostAt = (m: number): number[] | null =>
    !l.boosts.length ? null : m >= len && ended && l.boost ? [l.boost.budget, l.boost.cost] : reading(l.boosts, m, Infinity) ?? [0, 0];
  const adsAt = (m: number) => (m >= len && ended && l.cost != null ? [l.cost, l.gross ?? 0, l.views ?? 0] : reading(l.ads, m, READING_MAX_AGE));
  for (let i = 1; i <= n; i++) {
    const m0 = (i - 1) * step, m1 = Math.min(i * step, len);
    let gross: number | null = null, cost: number | null = null, views: number | null = null;
    if (l.ads.length) {
      const b = adsAt(m1), a = mode === "slot" ? adsAt(m0) : [0, 0, 0];
      if (a && b) { cost = Math.max(0, b[0] - a[0]); gross = Math.max(0, b[1] - a[1]); views = Math.max(0, b[2] - a[2]); }
    } else if (l.minutes.length) {
      gross = l.minutes.reduce((s, x) => ((x[0] < m1 || i === n) && (mode === "cum" || x[0] >= m0) ? s + x[2] : s), 0);
    }
    const b1 = boostAt(m1), b0 = mode === "slot" ? boostAt(m0) : null;
    out.push({
      m0, m1, cpv: cpvOf(cost, views), views, gross, cost, roi: cost && cost > 0 && gross != null ? gross / cost : null,
      vb: b1 && b1[0] > 0 ? b1[0] : null, cvb: b1 && b1[0] > 0 ? Math.max(0, b1[1] - (b0?.[1] ?? 0)) : null,
    });
  }
  return out;
}

/** Cost per view; null when there is no spend or no view to divide by. */
export const cpvOf = (cost: number | null, views: number | null) => (cost != null && cost > 0 && views ? cost / views : null);
/** V.Boost of the LIVE: what was typed, added up; else TikTok's own total. */
export const vbTotal = (l: SheetLive) => { const xs = Object.values(l.vboost); return xs.length ? xs.reduce((a, x) => a + x, 0) : l.boost?.budget ?? null; };
export const hasData = (l: SheetLive) => l.minutes.length > 0 || l.ads.length > 0 || (l.cost ?? 0) > 0;
export function totalOf(l: SheetLive) {
  // Same source as the rows: GMV Max when the LIVE has ad readings or spend, else Seller Center.
  const gross = l.ads.length || (!l.minutes.length && l.cost) ? l.gross : l.shop_gmv ?? l.gross;
  return {
    gross,
    roi: l.cost && l.cost > 0 && l.gross != null ? l.gross / l.cost : null,
  };
}
