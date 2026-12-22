import db from "@/lib/db";
import { atLeast, currentLevel } from "@/lib/dbHealth";
import { KEEP_DAYS } from "@/lib/retentionWindows";

/**
 * Data diet step 3 — monthly per-creative roll-up (22 Dec 2026).
 *
 *   tiktok_gmv_creative_monthly        one row per creative (brand, demo, ad account, store, campaign, product, item)
 *                                      per calendar month: sums, cost>0 sums, day masks, rate sums/counts.
 *   tiktok_gmv_creative_monthly_state  per (brand, demo, month): rolled_at, dirty_at.
 *
 * Only CLOSED months (before the current MYT month) are rolled up, and only months whose first day is still
 * inside the daily retention window (a month the night clean-up has started to remove is never recomputed —
 * from then on its monthly rows are the record). Product-card rows (item_id '-1' / '') are not rolled up.
 *
 * A write to a closed month's daily rows (back-fill, night repair, demo reset) marks that month dirty
 * (markCreativeMonthsDirty, called after the write); the roll-up recomputes it from the daily rows in one
 * transaction (delete + insert). rolled_at is the transaction's start, dirty_at the clock after the write, so
 * a write that lands while a roll-up runs always leaves the month dirty. Readers use a month only when it is
 * clean (monthsClean); otherwise they stay on daily rows. Nothing here deletes a daily row.
 */
export const MONTHLY = {
  /** Most time one slot may spend rolling up. */
  SLOT_MS: 12_000,
  NIGHT_FROM_H: 0,
  NIGHT_TO_H: 7,
} as const;

const MYT_MS = 8 * 3600_000;
/** Today's date in MYT (YYYY-MM-DD). */
export const mytToday = (now = Date.now()) => new Date(now + MYT_MS).toISOString().slice(0, 10);
/** First day of the month of a YYYY-MM-DD date. */
export const monthOf = (d: string) => `${d.slice(0, 7)}-01`;
/** First day of the month after a month start. */
export function nextMonth(m: string): string {
  const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`;
}
function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
/** Months that may be rolled up today: first day on/after the daily retention cut, before the current month. */
export function rollableMonths(today = mytToday()): string[] {
  const keepFrom = addDays(today, -(KEEP_DAYS.creative - 1));
  const cur = monthOf(today);
  let m = monthOf(keepFrom);
  if (m < keepFrom) m = nextMonth(m);
  const out: string[] = [];
  for (; m < cur; m = nextMonth(m)) out.push(m);
  return out;
}

/** Mark the closed months of these creative rows dirty (after they were written). Never throws. */
export async function markCreativeMonthsDirty(bid: number, demo: boolean, dates: Iterable<string>) {
  const cur = monthOf(mytToday());
  const months = new Set<string>();
  for (const d of dates) {
    const s = String(d ?? "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && s < cur) months.add(monthOf(s));
  }
  for (const m of months) {
    await db
      .prepare(
        `INSERT INTO tiktok_gmv_creative_monthly_state (brand_user_id, demo, month, dirty_at) VALUES (?, ?, ?::date, clock_timestamp())
         ON CONFLICT (brand_user_id, demo, month) DO UPDATE SET dirty_at = clock_timestamp()`
      )
      .run(bid, demo, m)
      .catch(() => null);
  }
}

/** Every month of a brand dirty (rows of one ad account / store were removed). Never throws. */
export async function markBrandMonthsDirty(bid: number) {
  await db
    .prepare("UPDATE tiktok_gmv_creative_monthly_state SET dirty_at = clock_timestamp() WHERE brand_user_id = ?")
    .run(bid)
    .catch(() => null);
}

const RATES = [
  ["conv", "ad_conversion_rate"], ["v2s", "ad_video_view_rate_2s"], ["v6s", "ad_video_view_rate_6s"],
  ["p25", "ad_video_view_rate_p25"], ["p50", "ad_video_view_rate_p50"], ["p75", "ad_video_view_rate_p75"],
  ["p100", "ad_video_view_rate_p100"],
] as const;

/** Recompute one (brand, demo, month) from its daily rows, in one transaction. Returns the monthly row count. */
export async function rollupMonth(bid: number, demo: boolean, month: string): Promise<{ rows: number; daily: number }> {
  if (!/^\d{4}-\d{2}-01$/.test(month)) throw new Error("bad month");
  if (!rollableMonths().includes(month)) throw new Error(`month ${month} is not rollable today`);
  const end = nextMonth(month);
  const rateCols = RATES.map(([k]) => `s_${k}, n_${k}`).join(", ");
  const rateSel = RATES.map(([, c]) => `SUM(${c}), COUNT(${c})::int`).join(", ");
  return db.tx(async (q) => {
    await q("DELETE FROM tiktok_gmv_creative_monthly WHERE brand_user_id = ? AND demo = ? AND month = ?::date", bid, demo, month);
    const ins = await q<{ n: number }>(
      `WITH ins AS (
         INSERT INTO tiktok_gmv_creative_monthly (
           brand_user_id, demo, advertiser_id, store_id, campaign_id, item_group_id, item_id, month,
           cost, gross_revenue, orders, product_impressions, product_clicks,
           cost_pos, gross_pos, orders_pos, impressions_pos, clicks_pos,
           days, days_pos, day_mask, day_mask_pos, first_date, last_date, ${rateCols}, currency, rolled_at)
         SELECT brand_user_id, demo, advertiser_id, COALESCE(store_id, ''), campaign_id, item_group_id, item_id, ?::date,
                COALESCE(SUM(cost), 0), COALESCE(SUM(gross_revenue), 0), COALESCE(SUM(orders), 0),
                COALESCE(SUM(product_impressions), 0), COALESCE(SUM(product_clicks), 0),
                COALESCE(SUM(cost) FILTER (WHERE cost > 0), 0), COALESCE(SUM(gross_revenue) FILTER (WHERE cost > 0), 0),
                COALESCE(SUM(orders) FILTER (WHERE cost > 0), 0), COALESCE(SUM(product_impressions) FILTER (WHERE cost > 0), 0),
                COALESCE(SUM(product_clicks) FILTER (WHERE cost > 0), 0),
                COUNT(*)::int, (COUNT(*) FILTER (WHERE cost > 0))::int,
                bit_or(1 << (EXTRACT(day FROM stat_date)::int - 1)),
                COALESCE(bit_or(1 << (EXTRACT(day FROM stat_date)::int - 1)) FILTER (WHERE cost > 0), 0),
                MIN(stat_date), MAX(stat_date), ${rateSel}, MAX(currency), now()
           FROM tiktok_gmv_creative_daily
          WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date AND stat_date < ?::date AND item_id NOT IN ('-1', '')
          GROUP BY brand_user_id, demo, advertiser_id, COALESCE(store_id, ''), campaign_id, item_group_id, item_id
         RETURNING days)
       SELECT COUNT(*)::int AS n, COALESCE(SUM(days), 0)::int AS daily FROM ins`,
      month, bid, demo, month, end
    );
    const rows = Number(ins[0]?.n ?? 0), daily = Number((ins[0] as any)?.daily ?? 0);
    await q(
      `INSERT INTO tiktok_gmv_creative_monthly_state (brand_user_id, demo, month, rolled_at, rows, daily_rows)
       VALUES (?, ?, ?::date, now(), ?, ?)
       ON CONFLICT (brand_user_id, demo, month) DO UPDATE SET rolled_at = now(), rows = EXCLUDED.rows, daily_rows = EXCLUDED.daily_rows`,
      bid, demo, month, rows, daily
    );
    return { rows, daily };
  });
}

/** (brand, demo, month) pairs that need a roll-up now, oldest month first: dirty, or never rolled. */
export async function dueMonths(): Promise<{ bid: number; demo: boolean; month: string }[]> {
  const months = rollableMonths();
  if (!months.length) return [];
  const conns = await db
    .prepare("SELECT DISTINCT brand_user_id AS bid, demo FROM tiktok_ads_connections ORDER BY 1, 2")
    .all<{ bid: number; demo: boolean }>();
  const st = await db
    .prepare(
      `SELECT brand_user_id AS bid, demo, to_char(month, 'YYYY-MM-DD') AS month, rolled_at IS NOT NULL AND (dirty_at IS NULL OR dirty_at < rolled_at) AS clean
         FROM tiktok_gmv_creative_monthly_state WHERE month >= ?::date`
    )
    .all<{ bid: number; demo: boolean; month: string; clean: boolean }>(months[0]);
  const clean = new Map(st.map((s) => [`${s.bid}|${s.demo}|${s.month}`, !!s.clean]));
  const out: { bid: number; demo: boolean; month: string }[] = [];
  for (const m of months) for (const c of conns) {
    const k = `${Number(c.bid)}|${!!c.demo}|${m}`;
    if (clean.get(k) !== true) out.push({ bid: Number(c.bid), demo: !!c.demo, month: m });
  }
  return out;
}

export type RollupResult = { rollup: string; months?: number; rows?: number; ms?: number; error?: string; left?: number };

/**
 * One slot of the roll-up (the full sync dispatcher's history slot, 00:00–07:00 MYT; `anyHour` for the one-off
 * back-fill). Skipped at database level amber or worse; resumes in the next slot.
 */
export async function runCreativeRollup(budgetMs: number, opts: { anyHour?: boolean } = {}): Promise<RollupResult | null> {
  const h = new Date(Date.now() + MYT_MS).getUTCHours();
  if (!opts.anyHour && (h < MONTHLY.NIGHT_FROM_H || h >= MONTHLY.NIGHT_TO_H)) return null;
  if (atLeast(await currentLevel(), "amber")) return { rollup: "skipped: db busy" };
  const t0 = Date.now();
  const limit = Math.min(MONTHLY.SLOT_MS, budgetMs);
  try {
    const due = await dueMonths();
    let done = 0, rows = 0;
    for (const d of due) {
      if (Date.now() - t0 > limit) break;
      if (done > 0 && atLeast(await currentLevel(), "amber")) break;
      const r = await rollupMonth(d.bid, d.demo, d.month);
      done++;
      rows += r.rows;
    }
    return { rollup: done === due.length ? "up to date" : "in progress", months: done, rows, ms: Date.now() - t0, left: due.length - done };
  } catch (e: any) {
    return { rollup: "error", error: String(e?.message || e).slice(0, 160), ms: Date.now() - t0 };
  }
}

/**
 * Are these months clean for this brand (rolled up after their last daily write)? Readers use the monthly rows
 * for a month only when this says yes for every month they need; otherwise they stay on daily rows.
 */
export async function monthsClean(bid: number, demo: boolean, months: string[]): Promise<boolean> {
  if (!months.length) return true;
  const r = await db
    .prepare(
      `SELECT COUNT(*)::int AS n FROM tiktok_gmv_creative_monthly_state
        WHERE brand_user_id = ? AND demo = ? AND month = ANY(?::date[])
          AND rolled_at IS NOT NULL AND (dirty_at IS NULL OR dirty_at < rolled_at)`
    )
    .get<{ n: number }>(bid, demo, months)
    .catch(() => null);
  return Number(r?.n ?? -1) === months.length;
}
