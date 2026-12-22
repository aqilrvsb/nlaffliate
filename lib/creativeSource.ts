import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { monthOf, monthsClean, mytToday, nextMonth } from "@/lib/creativeMonthly";
import { CREATIVE_DAILY_DAYS, creativeBoundary, snapCreativeRange } from "@/lib/creativeWindow";

/**
 * Data diet step 4 — where the range readers get creative rows (tiktok_gmv_creative_daily +
 * tiktok_gmv_creative_monthly, lib/creativeMonthly.ts).
 *
 * Setting `creative_reader_mode`:
 *   'daily' (default) — every reader reads daily rows only, exactly as before step 4.
 *   'mixed'           — a range that starts before the boundary (first day of the month that holds the oldest of the
 *                       last CREATIVE_DAILY_DAYS days) is snapped to whole months there; the whole months before the
 *                       boundary come from the monthly rows, the rest from daily rows. Product-card rows
 *                       (item_id '-1' / '') always come from daily rows. If any month needed is not clean (not rolled
 *                       up since its last daily write) the reader falls back to daily rows for the whole range.
 * Flipping the setting needs no deploy (read per request, cached 30 s per instance).
 *
 * The CTE exposes the daily table's columns the readers use plus exact helpers for whole-month rows:
 *   cost_pos / gross_pos / orders_pos / imp_pos / clk_pos  — the sums over days with cost > 0
 *   days / days_pos                                        — daily rows (all / cost > 0)
 *   day_mask_pos                                           — bit d-1 = day d had cost > 0 (OR per month = distinct days)
 *   month                                                  — the row's calendar month
 * For a daily row these are the row's own values (days = 1, day_mask_pos = its own bit when cost > 0).
 */
export type CreativeMode = "daily" | "mixed";

let modeCache: { at: number; mode: CreativeMode } | null = null;
export async function creativeMode(): Promise<CreativeMode> {
  // Test-only override (two local servers on prod data, one per mode). Never set on Vercel.
  const forced = process.env.CREATIVE_MODE_TEST;
  if (forced === "daily" || forced === "mixed") return forced;
  if (modeCache && Date.now() - modeCache.at < 30_000) return modeCache.mode;
  const v = await getSetting("creative_reader_mode").catch(() => null);
  const mode: CreativeMode = v === "mixed" ? "mixed" : "daily";
  modeCache = { at: Date.now(), mode };
  return mode;
}

export type CreativePlan = {
  mode: CreativeMode;
  /** The range the reader answers for (always the range asked for). */
  from: string;
  to: string;
  /** The range asked for was not whole months before the boundary (then: daily rows, fallback). */
  snapped: boolean;
  /** Months served from the monthly rows (empty = daily rows only). */
  months: string[];
  /** First day served from daily rows for creative rows (card rows: the whole range). */
  dailyFrom: string;
  /** Mixed mode wanted monthly rows but a month was not clean: daily rows for the whole range. */
  fallback: boolean;
};

/** Test-only: a shorter daily window, so closed months really come from the monthly rows in a comparison run. */
const windowDays = () => {
  const n = Number(process.env.CREATIVE_WINDOW_DAYS_TEST);
  return Number.isFinite(n) && n >= 1 && n < CREATIVE_DAILY_DAYS ? n : CREATIVE_DAILY_DAYS;
};

export async function creativePlan(bid: number, demo: boolean, from: string, to: string): Promise<CreativePlan> {
  const mode = await creativeMode();
  const today = mytToday();
  const boundary = creativeBoundary(today, windowDays());
  const daily: CreativePlan = { mode, from, to, snapped: false, months: [], dailyFrom: from, fallback: false };
  if (mode === "daily" || from >= boundary) return daily;
  // The server never widens a range: the picker snaps it to whole months (lib/creativeWindow.ts). A range that is
  // not month-aligned before the boundary stays on daily rows (every part of one answer then covers the same days).
  const s = snapCreativeRange(from, to, boundary);
  if (s.snapped) return { ...daily, fallback: true };
  const months: string[] = [];
  for (let m = monthOf(s.from); m < boundary && m <= s.to; m = nextMonth(m)) months.push(m);
  const plan: CreativePlan = { mode, from: s.from, to: s.to, snapped: s.snapped, months, dailyFrom: boundary, fallback: false };
  if (!(await monthsClean(bid, demo, months))) return { ...plan, months: [], dailyFrom: s.from, fallback: true };
  return plan;
}

/** The demo flag of a brand's ads connection (the monthly state is per brand + demo). */
export async function brandDemo(bid: number): Promise<boolean> {
  const r = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid).catch(() => undefined);
  return !!r?.demo;
}

const DAILY_COLS = (pre: string) => `
  ${pre}brand_user_id, ${pre}demo, ${pre}advertiser_id, COALESCE(${pre}store_id, '') AS store_id, ${pre}campaign_id,
  ${pre}item_group_id, ${pre}item_id, ${pre}stat_date, ${pre}cost, ${pre}gross_revenue, ${pre}orders,
  ${pre}product_impressions, ${pre}product_clicks,
  CASE WHEN ${pre}cost > 0 THEN ${pre}cost ELSE 0 END AS cost_pos,
  CASE WHEN ${pre}cost > 0 THEN ${pre}gross_revenue ELSE 0 END AS gross_pos,
  CASE WHEN ${pre}cost > 0 THEN ${pre}orders ELSE 0 END AS orders_pos,
  CASE WHEN ${pre}cost > 0 THEN ${pre}product_impressions ELSE 0 END AS imp_pos,
  CASE WHEN ${pre}cost > 0 THEN ${pre}product_clicks ELSE 0 END AS clk_pos,
  1 AS days, (${pre}cost > 0)::int AS days_pos,
  CASE WHEN ${pre}cost > 0 THEN 1 << (EXTRACT(day FROM ${pre}stat_date)::int - 1) ELSE 0 END AS day_mask_pos,
  date_trunc('month', ${pre}stat_date)::date AS month`;
const MONTHLY_COLS = `
  brand_user_id, demo, advertiser_id, store_id, campaign_id, item_group_id, item_id, month AS stat_date,
  cost, gross_revenue, orders, product_impressions, product_clicks,
  cost_pos, gross_pos, orders_pos, impressions_pos AS imp_pos, clicks_pos AS clk_pos,
  days, days_pos, day_mask_pos, month`;

/**
 * `name AS (…)` for a WITH clause: the brand's creative rows for the plan's range, and its parameters (in order).
 * extraWhere: more conditions on the daily/monthly rows (columns unqualified), with their params, applied to both parts.
 */
export function creativeCte(name: string, plan: CreativePlan, bid: number, extraWhere = "", extraParams: unknown[] = []): { sql: string; params: unknown[] } {
  const xw = extraWhere ? ` AND (${extraWhere})` : "";
  if (!plan.months.length) {
    return {
      sql: `${name} AS (SELECT ${DAILY_COLS("")} FROM tiktok_gmv_creative_daily
             WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date${xw})`,
      params: [bid, plan.from, plan.to, ...extraParams],
    };
  }
  return {
    sql: `${name} AS (
      SELECT ${DAILY_COLS("")} FROM tiktok_gmv_creative_daily
       WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date
         AND (stat_date >= ?::date OR item_id IN ('-1', ''))${xw}
      UNION ALL
      SELECT ${MONTHLY_COLS} FROM tiktok_gmv_creative_monthly
       WHERE brand_user_id = ? AND month = ANY(?::date[])${xw})`,
    params: [bid, plan.from, plan.to, plan.dailyFrom, ...extraParams, bid, plan.months, ...extraParams],
  };
}

/** What a reader tells the screen about its range (null = as asked, daily rows). */
export function planNote(plan: CreativePlan): { from: string; to: string; snapped: boolean; monthly: string[]; fallback: boolean } | null {
  if (!plan.snapped && !plan.months.length && !plan.fallback) return null;
  return { from: plan.from, to: plan.to, snapped: plan.snapped, monthly: plan.months, fallback: plan.fallback };
}
