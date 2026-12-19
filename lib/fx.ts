import db from "@/lib/db";

/**
 * Ad accounts that bill in another currency (e.g. IDR) for a Malaysian shop.
 *
 * Each brand keeps one FIXED rate per currency ("1 MYR = 3,700 IDR") in
 * brand_fx_rates (set in Profile → Currency Convert). Synced rows keep the
 * TikTok figures in their own currency in `raw` (+ `currency`); the RM columns
 * every report reads are raw ÷ rate, recomputed the moment a rate is saved —
 * so no report query has to remember to convert (one that forgot would add
 * IDR to RM, ~3,700× too much). A currency with no rate is not synced at all,
 * so it is never counted.
 */

export const HOME_CURRENCY = "MYR";
/** Pre-filled for every brand the first time its rates are read. */
const DEFAULT_RATES: Record<string, number> = { IDR: 3700 };

/** Money columns per GMV Max table (everything else is a count or a ratio). */
export const MONEY: Record<string, string[]> = {
  tiktok_live_rooms: ["cost", "gross_revenue"],
  tiktok_gmv_campaign_daily: ["cost", "net_cost", "gross_revenue", "target_roi_budget", "max_delivery_budget"],
  tiktok_gmv_product_daily: ["cost", "gross_revenue"],
  tiktok_gmv_creative_daily: ["cost", "gross_revenue"],
  tiktok_live_hourly: ["cost", "gross_revenue"],
  tiktok_gmv_hourly: ["cost", "gross_revenue"],
  tiktok_ttam_daily: ["spend", "shop_gross_revenue"],
};

/** Shop region → the currency Seller Center reports in. */
const REGION_CURRENCY: Record<string, string> = {
  MY: "MYR", SG: "SGD", TH: "THB", ID: "IDR", PH: "PHP", VN: "VND", US: "USD", GB: "GBP",
};
export const regionCurrency = (region: string | null | undefined) =>
  REGION_CURRENCY[String(region ?? "").toUpperCase()] ?? HOME_CURRENCY;

export const isCurrency = (c: unknown): c is string => typeof c === "string" && /^[A-Z]{3}$/.test(c);

export type FxRate = { currency: string; per_myr: number; updated_at: string | null };

/** The brand's rates (currency → units per 1 MYR); seeds the defaults once. */
export async function getRates(bid: number): Promise<FxRate[]> {
  for (const [cur, rate] of Object.entries(DEFAULT_RATES)) {
    // A deleted rate is kept as NULL, so the default never comes back on its own.
    await db
      .prepare(
        `INSERT INTO brand_fx_rates (brand_user_id, currency, per_myr, updated_at)
         VALUES (?, ?, ?, now()) ON CONFLICT (brand_user_id, currency) DO NOTHING`
      )
      .run(bid, cur, rate);
  }
  return db
    .prepare(
      `SELECT currency, per_myr::float8 AS per_myr,
              to_char(updated_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS updated_at
         FROM brand_fx_rates WHERE brand_user_id = ? AND per_myr IS NOT NULL ORDER BY currency`
    )
    .all<FxRate>(bid);
}

export async function rateMap(bid: number): Promise<Map<string, number>> {
  return new Map((await getRates(bid)).map((r) => [r.currency, r.per_myr]));
}

/** Re-derive every RM figure of one currency from its stored raw values. */
export async function recomputeCurrency(bid: number, currency: string, perMyr: number) {
  if (!(perMyr > 0) || currency === HOME_CURRENCY) return;
  for (const [table, cols] of Object.entries(MONEY)) {
    const set = cols.map((c) => `${c} = ((raw->>'${c}')::numeric / ?::numeric)`).join(", ");
    await db
      .prepare(`UPDATE ${table} SET ${set} WHERE brand_user_id = ? AND currency = ? AND raw IS NOT NULL`)
      .run(...cols.map(() => perMyr), bid, currency);
  }
}

/** Rows of one ad account in RM: keep TikTok's own figures in `raw`, store raw ÷ rate. */
export function toHome<T extends Record<string, unknown>>(
  rows: T[], money: string[], fx: { currency: string; per_myr: number } | null | undefined
): T[] {
  if (!fx || fx.currency === HOME_CURRENCY) return rows.map((r) => ({ ...r, currency: HOME_CURRENCY, raw: null }));
  return rows.map((r) => {
    const raw: Record<string, number> = {};
    const out: Record<string, unknown> = { ...r, currency: fx.currency };
    for (const c of money) {
      if (r[c] === undefined || r[c] === null) continue;
      const v = Number(r[c]) || 0;
      raw[c] = v;
      out[c] = v / fx.per_myr;
    }
    out.raw = raw;
    return out as T;
  });
}

/**
 * UTC offset (hours) of an IANA zone right now, e.g. "Asia/Jakarta" → 7.
 * Unknown / missing zone → Malaysia (8), so nothing shifts.
 */
export function tzOffsetHours(tz: string | null | undefined): number {
  if (!tz) return 8;
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" })
      .formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
    if (name === "GMT" || name === "UTC") return 0;
    const m = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!m) return 8;
    const h = Number(m[2]) + (m[3] ? Number(m[3]) / 60 : 0);
    return m[1] === "-" ? -h : h;
  } catch {
    return 8;
  }
}

/** What the brand pages need to mark converted figures / warn about a missing rate. */
export type FxInfo = {
  converted: { currency: string; per_myr: number }[]; missing: string[];
  /** The asked date range holds converted rows → RM ad figures there are ≈. */
  in_range: boolean;
};

export async function fxInfo(bid: number, range?: { from: string; to: string }): Promise<FxInfo> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT l.currency, l.link_status, r.per_myr::float8 AS per_myr
         FROM tiktok_ads_links l
         LEFT JOIN brand_fx_rates r ON r.brand_user_id = l.brand_user_id AND r.currency = l.currency AND r.per_myr IS NOT NULL
        WHERE l.brand_user_id = ? AND l.currency IS NOT NULL AND l.currency <> ?
          AND l.link_status IN ('linked', 'no_rate')`
    )
    .all<{ currency: string; link_status: string; per_myr: number | null }>(bid, HOME_CURRENCY);
  const converted = new Map<string, number>();
  const missing = new Set<string>();
  for (const r of rows) {
    if (r.link_status === "linked" && r.per_myr) converted.set(r.currency, r.per_myr);
    else if (r.link_status === "no_rate") missing.add(r.currency);
  }
  let inRange = false;
  if (converted.size) {
    const q = range
      ? db.prepare(
          `SELECT EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND currency <> ?
                           AND stat_date BETWEEN ?::date AND ?::date) AS x`
        ).get<{ x: boolean }>(bid, HOME_CURRENCY, range.from, range.to)
      : db.prepare(`SELECT EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND currency <> ?) AS x`)
          .get<{ x: boolean }>(bid, HOME_CURRENCY);
    inRange = !!(await q)?.x;
  }
  return { converted: [...converted].map(([currency, per_myr]) => ({ currency, per_myr })), missing: [...missing], in_range: inRange };
}
