import db from "@/lib/db";
import { reportAll } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { localParts } from "@/lib/roiProtection";
import { tzOffsetHours } from "@/lib/fx";
import { CRE_RATES, METRIC, condsOf, type Cond, type DayRange, type RuleInput, type RuleScope } from "@/lib/adsRules";

/**
 * Auto Rules — the numbers a rule looks at, for one ad account + store per check.
 *
 * Every brand reads the SYNCED tables (tiktok_gmv_campaign_daily ~2–10 min, product / creative daily
 * hourly — refreshed for the rule's campaigns right before a check when older than 8 min, see
 * freshenForRule in lib/tiktokSync.ts — tiktok_live_hourly, tiktok_gmv_hourly, tiktok_live_rooms and
 * its snapshots): the check itself never calls TikTok to read. TikTok is called only to plan / make a
 * write (lib/adsGmv.ts → lib/adsWrite.ts runWrite). Each (scope, date range) is read once per check and
 * shared by every condition and branch. The report-API readers below stay for a later opt-in but are
 * not used while `token` is null.
 *
 * Objects:   campaign  = the rule's target campaigns
 *            product   = products of the target campaign (stored list ∪ report rows)
 *            creative  = videos of the target campaign (stored list with delivery status ∪ report rows)
 *            live_room = LIVE rooms of the target campaign started in the checked days, or still on air
 * A row missing from the report = the object did not deliver: additive metrics are 0, ROI 0 (TikTok's
 * placeholder), and ratios with a 0 denominator (cost per order…) are "no data" (never match).
 */
export type Obj = {
  id: string; scope: RuleScope; name: string; campaign_id: string; item_group_id: string | null;
  attrs: Record<string, number | string | null>;
};
export type Vals = Record<string, number | null>;

export type DataCtx = {
  bid: number; adv: string; store: string; tz: string; today: string; now: Date; demo: boolean; token: string | null;
  type: "PRODUCT" | "LIVE"; scope: RuleScope; campaignIds: string[];
  memo: Map<string, Promise<Map<string, Vals>>>;
  /** Object ids seen in any report row of this check (product / creative: added to the stored list). */
  seen: Set<string>;
  attrs?: Promise<Map<string, CampaignAttrs>>;
  /** The API metric names this rule needs per scope. */
  need: string[];
  /** Notes for the dry run (e.g. an ad account whose time zone is not a whole hour). */
  warn: Set<string>;
};

export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const dates = (r: DayRange, today: string) => ({ start: addDays(today, -r.from), end: addDays(today, -r.to) });

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const nn = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const div = (a: number, b: number) => (b > 0 ? a / b : null);

/** Additive metrics (summed over rows / days). Everything else is a ratio or an attribute. */
const ADDITIVE = new Set(["cost", "net_cost", "orders", "gross_revenue", "live_views", "10_second_live_views", "live_follows",
  "all_shops_orders", "all_shops_gross_revenue", "product_impressions", "product_clicks"]);
/** Metrics read from TikTok's report under their own name. */
const API_PERF = new Set([...ADDITIVE, "cost_per_order", "roi", "cost_per_live_view", "cost_per_10_second_live_view",
  "all_shops_roi", "all_shops_cost_per_order", "product_click_rate", "ad_conversion_rate",
  "ad_video_view_rate_2s", "ad_video_view_rate_6s", "ad_video_view_rate_p25", "ad_video_view_rate_p50", "ad_video_view_rate_p75", "ad_video_view_rate_p100"]);
/** Ratios we can rebuild from additive sums (stored data, or a missing report row). */
function derive(v: Vals): Vals {
  const out = { ...v };
  const c = v.cost ?? 0, o = v.orders ?? 0, g = v.gross_revenue ?? 0;
  if (out.roi == null) out.roi = c > 0 ? g / c : 0;
  if (out.cost_per_order == null) out.cost_per_order = div(c, o);
  if (out.cost_per_live_view == null && v.live_views != null) out.cost_per_live_view = div(c, v.live_views);
  if (out.cost_per_10_second_live_view == null && v["10_second_live_views"] != null) out.cost_per_10_second_live_view = div(c, v["10_second_live_views"]!);
  if (out.product_click_rate == null && v.product_impressions != null && v.product_clicks != null) {
    const r = div(v.product_clicks, v.product_impressions);
    out.product_click_rate = r == null ? null : r * 100;
  }
  return out;
}
/** A missing row: did not deliver. */
export function zeroVals(): Vals {
  return derive({ cost: 0, net_cost: 0, orders: 0, gross_revenue: 0, live_views: 0, "10_second_live_views": 0, live_follows: 0,
    all_shops_orders: 0, all_shops_gross_revenue: 0, product_impressions: 0, product_clicks: 0 });
}

/** The TikTok report metric names a rule needs (always cost / orders / gross revenue, for the log). */
export function neededMetrics(r: Pick<RuleInput, "branches" | "unconditional">): string[] {
  const s = new Set(["cost", "orders", "gross_revenue", "roi"]);
  const add = (k: string) => {
    if (API_PERF.has(k)) s.add(k);
    if (k === "target_roi_achievement") s.add("roi");
  };
  for (const b of r.branches) {
    if (!r.unconditional) condsOf(b.conditions).forEach((c) => add(c.metric));
    if (b.top_n) add(b.top_n.metric);
  }
  return [...s].sort();
}

async function report(ctx: DataCtx, query: Record<string, unknown>): Promise<any[]> {
  return withTtContext(ctx.bid, "sync", 25_000, () =>
    reportAll(ctx.token!, { advertiser_id: ctx.adv, store_ids: [ctx.store], ...query }));
}
function readVals(m: any, keys: string[]): Vals {
  const v: Vals = {};
  for (const k of keys) v[k] = ADDITIVE.has(k) ? num(m?.[k]) : nn(m?.[k]);
  return derive(v);
}
function memo(ctx: DataCtx, key: string, fn: () => Promise<Map<string, Vals>>) {
  let p = ctx.memo.get(key);
  if (!p) {
    p = fn();
    ctx.memo.set(key, p);
  }
  return p;
}

/* ── Stored data (demo brands) ─────────────────────────────────── */

async function storedCampaign(ctx: DataCtx, start: string, end: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT campaign_id, SUM(cost)::float8 AS cost, SUM(net_cost)::float8 AS net_cost, SUM(orders)::float8 AS orders,
              SUM(gross_revenue)::float8 AS gross_revenue, SUM(live_views)::float8 AS live_views
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY campaign_id`
    )
    .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start, end);
  return new Map(rows.map((r) => [String(r.campaign_id), derive({
    cost: num(r.cost), net_cost: nn(r.net_cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue),
    live_views: ctx.type === "LIVE" ? num(r.live_views) : null,
  })]));
}
async function storedProducts(ctx: DataCtx, start: string, end: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT item_group_id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders, SUM(gross_revenue)::float8 AS gross_revenue
         FROM tiktok_gmv_product_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY item_group_id`
    )
    .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start, end);
  return new Map(rows.map((r) => [String(r.item_group_id), derive({ cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue) })]));
}
/** TikTok gives the creative rates per day: over a window, each day's rate weighted by that day's product
 *  impressions (a plain average when no day has impressions). Null when no day has the rate. */
const RATE_SQL = CRE_RATES.map((k) =>
  `COALESCE(SUM(${k} * product_impressions) FILTER (WHERE product_impressions > 0) / NULLIF(SUM(product_impressions) FILTER (WHERE ${k} IS NOT NULL AND product_impressions > 0), 0), AVG(${k}))::float8 AS ${k}`
).join(",\n              ");
async function storedCreatives(ctx: DataCtx, start: string, end: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT item_id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders, SUM(gross_revenue)::float8 AS gross_revenue,
              SUM(product_impressions)::float8 AS product_impressions, SUM(product_clicks)::float8 AS product_clicks,
              ${RATE_SQL}
         FROM tiktok_gmv_creative_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY item_id`
    )
    .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start, end);
  return new Map(rows.map((r) => [String(r.item_id), derive({
    cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue),
    product_impressions: num(r.product_impressions), product_clicks: num(r.product_clicks),
    ...Object.fromEntries(CRE_RATES.map((k) => [k, nn(r[k])])),
  })]));
}
/** Product card = item "-1" of the creative report, per campaign. */
async function storedProductCard(ctx: DataCtx, start: string, end: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT campaign_id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders, SUM(gross_revenue)::float8 AS gross_revenue
         FROM tiktok_gmv_creative_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND item_id = '-1'
          AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY campaign_id`
    )
    .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start, end);
  return new Map(rows.map((r) => [String(r.campaign_id), derive({ cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue) })]));
}
/** Rooms: totals of the rooms started in the range (account day) or still on air. */
async function storedRooms(ctx: DataCtx, start: string, end: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT room_id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders, SUM(gross_revenue)::float8 AS gross_revenue,
              MAX(live_views)::float8 AS live_views
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND room_id IS NOT NULL
          AND (((launched_at AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE ?)::date BETWEEN ?::date AND ?::date OR (live_status = 'ONGOING' AND ?::date = ?::date))
        GROUP BY room_id`
    )
    .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, ctx.tz, start, end, end, ctx.today);
  return new Map(rows.map((r) => [String(r.room_id), derive({
    cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue), live_views: num(r.live_views),
  })]));
}

/* ── TikTok report (real brands) ───────────────────────────────── */

async function spuList(ctx: DataCtx, cids: string[]): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT item_group_id FROM (
         SELECT item_group_id FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND stat_date >= ?::date
         UNION SELECT item_group_id FROM tiktok_gmv_creatives
          WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[])
       ) x WHERE item_group_id NOT IN ('', '-1')`
    )
    .all<{ item_group_id: string }>(ctx.bid, ctx.adv, ctx.demo, cids, addDays(ctx.today, -30), ctx.bid, ctx.adv, ctx.demo, cids);
  return rows.map((r) => r.item_group_id);
}

/** Performance values per object id for one window (daily). */
export function perf(ctx: DataCtx, range: DayRange): Promise<Map<string, Vals>> {
  const { start, end } = dates(range, ctx.today);
  const key = `${ctx.scope}|${start}|${end}`;
  return memo(ctx, key, async () => {
    if (ctx.demo || !ctx.token) {
      const m = ctx.scope === "campaign" ? await storedCampaign(ctx, start, end)
        : ctx.scope === "product" ? await storedProducts(ctx, start, end)
        : ctx.scope === "creative" ? await storedCreatives(ctx, start, end)
        : await storedRooms(ctx, start, end);
      if (ctx.scope !== "campaign" && ctx.scope !== "live_room") for (const id of m.keys()) if (id !== "-1") ctx.seen.add(id);
      if (ctx.scope === "live_room") m.set("*", { ...NO_DATA }); // a room outside the range: no data, not 0
      return m;
    }
    const metrics = ctx.need.filter((k) => API_PERF.has(k) && (ctx.type === "LIVE" || !METRIC[k]?.types || METRIC[k].types!.includes("PRODUCT")));
    const out = new Map<string, Vals>();
    if (ctx.scope === "campaign") {
      const list = await report(ctx, {
        start_date: start, end_date: end, dimensions: ["campaign_id"], metrics,
        filtering: { campaign_ids: ctx.campaignIds, gmv_max_promotion_types: [ctx.type] },
      });
      for (const r of list) out.set(String(r.dimensions?.campaign_id ?? ""), readVals(r.metrics, metrics));
    } else if (ctx.scope === "product") {
      const list = await report(ctx, {
        start_date: start, end_date: end, dimensions: ["item_group_id"], metrics, filtering: { campaign_ids: ctx.campaignIds },
      });
      for (const r of list) out.set(String(r.dimensions?.item_group_id ?? ""), readVals(r.metrics, metrics));
    } else if (ctx.scope === "creative") {
      const spus = await spuList(ctx, ctx.campaignIds);
      for (let i = 0; i < spus.length; i += 100) {
        const list = await report(ctx, {
          start_date: start, end_date: end, dimensions: ["item_group_id", "item_id"], metrics,
          filtering: { campaign_ids: ctx.campaignIds, item_group_ids: spus.slice(i, i + 100) },
        });
        for (const r of list) {
          const id = String(r.dimensions?.item_id ?? "");
          if (!id || id === "-1") continue;
          const v = readVals(r.metrics, metrics);
          const prev = out.get(id);
          // The same video can sell several products: add the additive parts, rebuild the ratios.
          if (prev) {
            const sum: Vals = {};
            for (const k of metrics) if (ADDITIVE.has(k)) sum[k] = (prev[k] ?? 0) + (v[k] ?? 0);
            out.set(id, derive(sum));
          } else out.set(id, v);
        }
      }
    } else {
      const rooms = await roomCandidates(ctx, Math.max(range.from, 1));
      if (rooms.length) {
        const list = await report(ctx, {
          start_date: start, end_date: end, dimensions: ["room_id"], metrics,
          filtering: { campaign_ids: ctx.campaignIds, room_ids: rooms.slice(0, 100).map((r) => r.room_id) },
        });
        for (const r of list) out.set(String(r.dimensions?.room_id ?? ""), readVals(r.metrics, metrics));
      }
    }
    out.delete("");
    for (const id of out.keys()) ctx.seen.add(id);
    if (ctx.scope === "live_room") out.set("*", { ...NO_DATA });
    return out;
  });
}

/** Product card values per campaign for one window (Product campaigns). */
export function productCard(ctx: DataCtx, range: DayRange): Promise<Map<string, Vals>> {
  const { start, end } = dates(range, ctx.today);
  return memo(ctx, `pc|${start}|${end}`, async () => {
    if (ctx.demo || !ctx.token) return storedProductCard(ctx, start, end);
    const out = new Map<string, Vals>();
    for (const cid of ctx.campaignIds) {
      const spus = await spuList(ctx, [cid]);
      const acc: Vals = { cost: 0, orders: 0, gross_revenue: 0 };
      for (let i = 0; i < spus.length; i += 100) {
        const list = await report(ctx, {
          start_date: start, end_date: end, dimensions: ["item_group_id", "item_id"], metrics: ["cost", "orders", "gross_revenue"],
          filtering: { campaign_ids: [cid], item_group_ids: spus.slice(i, i + 100) },
        });
        for (const r of list) {
          if (String(r.dimensions?.item_id ?? "") !== "-1") continue;
          acc.cost! += num(r.metrics?.cost); acc.orders! += num(r.metrics?.orders); acc.gross_revenue! += num(r.metrics?.gross_revenue);
        }
      }
      out.set(cid, derive(acc));
    }
    return out;
  });
}

/** Report-API reader of LIVE campaign hours (opt-in only, see the header). */
async function hourlyApi(ctx: DataCtx, hours: number): Promise<Map<string, Vals>> {
  const nowLocal = localParts(ctx.now, ctx.tz);
  const curHour = Number(nowLocal.time.slice(0, 2));
  const startHour = curHour - hours; // same span as hourStart: N complete hours + the current one
  const buckets: { day: string; from: number }[] = [{ day: ctx.today, from: Math.max(0, startHour) }];
  if (startHour < 0) buckets.push({ day: addDays(ctx.today, -1), from: 24 + startHour });
  const out = new Map<string, Vals>();
  const add = (cid: string, v: Vals) => {
    const p = out.get(cid) ?? {};
    for (const [k, x] of Object.entries(v)) if (ADDITIVE.has(k)) p[k] = (p[k] ?? 0) + (x ?? 0);
    out.set(cid, p);
  };
  for (const b of buckets) {
    const metrics = ctx.need.filter((k) => ADDITIVE.has(k));
    const list = await report(ctx, {
      start_date: b.day, end_date: b.day, dimensions: ["campaign_id", "stat_time_hour"], metrics,
      filtering: { campaign_ids: ctx.campaignIds, gmv_max_promotion_types: ["LIVE"] },
    });
    for (const r of list) {
      const h = Number(String(r.dimensions?.stat_time_hour ?? "").slice(11, 13));
      if (!Number.isFinite(h) || h < b.from) continue;
      add(String(r.dimensions?.campaign_id ?? ""), readVals(r.metrics, metrics));
    }
  }
  for (const [k, v] of out) out.set(k, derive(v));
  return out;
}

/** A room snapshot this close before the window start counts as its start total; older = no data. */
export const ROOM_SNAP_TOLERANCE_MIN = 12;
export const TZ_HOUR_WARN = "Zon waktu akaun iklan ini bukan jam penuh — syarat \"Ikut jam\" tidak disemak (tiada data).";

/**
 * Start of "last N hours" in Malaysia wall clock (stored hours are Malaysia time): the N most recent complete
 * hours plus the current one so far — at 20:01, "1 jam lepas" is 19:00–20:01, never a near-empty 20:00–20:01.
 */
export function hourStart(now: Date, hours: number): string {
  const p = localParts(now, "Asia/Kuala_Lumpur");
  const t = Date.parse(`${p.day}T${p.time.slice(0, 2)}:00:00Z`) - hours * 3600_000;
  return new Date(t).toISOString().slice(0, 19).replace("T", " ");
}
/** The span "N jam lepas" reads, for the screen: "19:00–20:01" (with the start date when it is another day). */
export function hourSpan(now: Date, hours: number): string {
  const p = localParts(now, "Asia/Kuala_Lumpur");
  const s = hourStart(now, hours);
  const from = s.slice(11, 16), day = s.slice(0, 10);
  return `${day === p.day ? "" : `${day.slice(8, 10)}/${day.slice(5, 7)} `}${from}–${p.time.slice(0, 5)}`;
}
const NO_DATA: Vals = { cost: null, orders: null, gross_revenue: null, live_views: null, roi: null, cost_per_order: null, cost_per_live_view: null };

/**
 * Last N hours (hour buckets, the current one included):
 *   campaign LIVE    — tiktok_live_hourly (LIVE sync, every 2–10 min)
 *   campaign Product — tiktok_gmv_hourly campaign rows (item_group_id '')
 *   product          — tiktok_gmv_hourly per product of the campaign
 *   live_room        — room total now − room total at the window start (snapshots); a room that started
 *                      inside the window counts whole; no snapshot near the start = no data (never matches)
 *   creative         — none (TikTok has no hourly data per video).
 * Ratios are rebuilt from the summed parts. An ad account whose time zone is not a whole hour gets no data.
 */
export function hourly(ctx: DataCtx, hours: number): Promise<Map<string, Vals>> {
  return memo(ctx, `h|${hours}`, async () => {
    const out = new Map<string, Vals>();
    if (!Number.isInteger(tzOffsetHours(ctx.tz))) {
      ctx.warn.add(TZ_HOUR_WARN);
      out.set("*", { ...NO_DATA }); // "*" = every object: no data
      return out;
    }
    if (!ctx.demo && ctx.token && ctx.scope === "campaign" && ctx.type === "LIVE") return hourlyApi(ctx, hours);
    const start = hourStart(ctx.now, hours);
    if (ctx.scope === "live_room") return roomHours(ctx, start);
    let rows: any[];
    if (ctx.scope === "campaign" && ctx.type === "LIVE")
      rows = await db
        .prepare(
          `SELECT campaign_id AS id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders, SUM(gross_revenue)::float8 AS gross_revenue,
                  SUM(live_views)::float8 AS live_views
             FROM tiktok_live_hourly
            WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND stat_hour >= ?::text::timestamp
            GROUP BY campaign_id`
        )
        .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start);
    else if (ctx.scope === "campaign" || ctx.scope === "product")
      rows = await db
        .prepare(
          `SELECT ${ctx.scope === "campaign" ? "campaign_id" : "item_group_id"} AS id, SUM(cost)::float8 AS cost, SUM(orders)::float8 AS orders,
                  SUM(gross_revenue)::float8 AS gross_revenue
             FROM tiktok_gmv_hourly
            WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[])
              AND ${ctx.scope === "campaign" ? "item_group_id = ''" : "item_group_id <> ''"} AND stat_hour >= ?::text::timestamp
            GROUP BY 1`
        )
        .all<any>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start);
    else return out;
    for (const r of rows) {
      const id = String(r.id);
      out.set(id, derive({
        cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue),
        ...(ctx.scope === "campaign" && ctx.type === "LIVE" ? { live_views: num(r.live_views) } : {}),
      }));
      if (ctx.scope === "product") ctx.seen.add(id);
    }
    return out;
  });
}

/** LIVE rooms on air in the window: total now − the snapshot at (or up to 12 min before) the window start. */
async function roomHours(ctx: DataCtx, start: string): Promise<Map<string, Vals>> {
  const rows = await db
    .prepare(
      `SELECT r.room_id, r.cost::float8 AS cost, r.orders::float8 AS orders, r.gross_revenue::float8 AS gross_revenue,
              r.live_views::float8 AS live_views, (r.launched_at >= ?::text::timestamp) AS inside,
              s.cost::float8 AS s_cost, s.orders::float8 AS s_orders, s.gross_revenue::float8 AS s_gmv, s.live_views::float8 AS s_views
         FROM tiktok_live_rooms r
         LEFT JOIN LATERAL (
           SELECT x.cost, x.orders, x.gross_revenue, x.live_views FROM tiktok_live_room_snaps x
            WHERE x.brand_user_id = r.brand_user_id AND x.advertiser_id = r.advertiser_id AND x.campaign_id = r.campaign_id
              AND x.room_id = r.room_id AND x.demo = r.demo
              AND x.captured_at <= ?::text::timestamp AND x.captured_at >= ?::text::timestamp - make_interval(mins => ?::int)
            ORDER BY x.captured_at DESC LIMIT 1) s ON true
        WHERE r.brand_user_id = ? AND r.advertiser_id = ? AND r.demo = ? AND r.campaign_id = ANY(?::text[]) AND r.room_id IS NOT NULL
          AND (r.live_status = 'ONGOING' OR r.ended_at >= ?::text::timestamp)`
    )
    .all<any>(start, start, start, ROOM_SNAP_TOLERANCE_MIN, ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, start);
  const out = new Map<string, Vals>();
  for (const r of rows) {
    const id = String(r.room_id);
    if (r.inside) out.set(id, derive({ cost: num(r.cost), orders: num(r.orders), gross_revenue: num(r.gross_revenue), live_views: num(r.live_views) }));
    else if (r.s_cost != null)
      out.set(id, derive({
        cost: Math.max(0, num(r.cost) - num(r.s_cost)), orders: Math.max(0, num(r.orders) - num(r.s_orders)),
        gross_revenue: Math.max(0, num(r.gross_revenue) - num(r.s_gmv)), live_views: Math.max(0, num(r.live_views) - num(r.s_views)),
      }));
    else out.set(id, { ...NO_DATA });
  }
  out.set("*", { ...NO_DATA }); // a room not on air in the window: no data (an ended room is not "Kos 0")
  return out;
}

/**
 * "Data pada HH:MM": when the numbers this check read were last refreshed (the oldest part).
 *   campaign / room / LIVE hours — the ad account's last poll (every 2–10 min), or a newer on-air room / hour row;
 *   product / creative           — the rule refresh of every campaign, or the hourly deep pass if newer;
 *   Product hours                — the rule refresh of every campaign.
 * Demo brands: their last demo build.
 */
export async function dataAt(ctx: DataCtx, hourlyUsed: boolean): Promise<string | null> {
  const one = async (sql: string, ...args: unknown[]) => (await db.prepare(sql).get<{ at: string | null }>(...args))?.at ?? null;
  if (ctx.demo) return one("SELECT to_char(last_sync_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS at FROM tiktok_ads_connections WHERE brand_user_id = ?", ctx.bid);
  const iso = "to_char(%s AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')";
  const at = (x: string) => iso.replace("%s", x);
  const polled = `(SELECT MAX(last_polled_at) FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?)`;
  const pArgs = [ctx.bid, ctx.adv, ctx.store];
  const marker = (kind: string) =>
    `(SELECT CASE WHEN COUNT(*) = ${ctx.campaignIds.length} THEN MIN(fetched_at) END FROM tiktok_rule_fresh
        WHERE brand_user_id = ${Number(ctx.bid)} AND advertiser_id = ? AND campaign_id = ANY(?::text[]) AND kind = '${kind}')`;
  const parts: (string | null)[] = [];
  if (ctx.scope === "campaign" || ctx.scope === "live_room") {
    parts.push(await one(
      `SELECT ${at(`GREATEST(${polled}, (SELECT MAX(synced_at) FROM tiktok_live_rooms WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo
          AND campaign_id = ANY(?::text[]) AND live_status = 'ONGOING' AND ? = 'live_room'))`)} AS at`,
      ...pArgs, ctx.bid, ctx.adv, ctx.campaignIds, ctx.scope));
  } else {
    const kind = ctx.scope === "product" ? "prod" : "cre";
    parts.push(await one(
      `SELECT ${at(`GREATEST(${marker(kind)}, (SELECT last_deep_sync_at FROM tiktok_ads_connections WHERE brand_user_id = ?))`)} AS at`,
      ctx.adv, ctx.campaignIds, ctx.bid));
  }
  if (hourlyUsed && ctx.scope === "campaign" && ctx.type === "LIVE")
    parts.push(await one(
      `SELECT ${at(`GREATEST(${polled}, (SELECT MAX(synced_at) FROM tiktok_live_hourly WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo
          AND stat_hour >= ?::text::timestamp))`)} AS at`,
      ...pArgs, ctx.bid, ctx.adv, hourStart(ctx.now, 1)));
  else if (hourlyUsed && (ctx.scope === "campaign" || ctx.scope === "product"))
    parts.push(await one(`SELECT ${at(marker(`${ctx.scope === "campaign" ? "hc" : "hp"}:${ctx.today}`))} AS at`, ctx.adv, ctx.campaignIds));
  const known = parts.filter((x): x is string => !!x).sort();
  return known.length ? known[0] : null;
}

/* ── Objects and their attributes ──────────────────────────────── */

type RoomRow = { room_id: string; live_name: string | null; tt_account_name: string | null; live_status: string | null; launched_at: string | null };
async function roomCandidates(ctx: DataCtx, days: number): Promise<RoomRow[]> {
  return db
    .prepare(
      `SELECT room_id, live_name, tt_account_name, live_status, launched_at::text AS launched_at FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[]) AND room_id IS NOT NULL
          AND (((launched_at AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE ?)::date >= ?::date OR live_status = 'ONGOING')
        ORDER BY launched_at DESC NULLS LAST LIMIT 100`
    )
    .all<RoomRow>(ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds, ctx.tz, addDays(ctx.today, -Math.min(days, 90)));
}

/** Post creation time from a TikTok video id (the top 32 bits are the unix time). */
export function postTime(itemId: string): number | null {
  if (!/^\d{15,25}$/.test(itemId)) return null;
  try {
    const sec = Number(BigInt(itemId) >> 32n);
    return sec > 1_400_000_000 && sec < 4_000_000_000 ? sec * 1000 : null;
  } catch {
    return null;
  }
}

export type CampaignAttrs = {
  name: string; status: string; bid_type: string | null; budget: number | null; roas_bid: number | null;
  start: string | null; today_cost: number;
};

/** Campaign attributes now (status, budget, ROI target, start time) + today's cost. */
export function campaignAttrs(ctx: DataCtx): Promise<Map<string, CampaignAttrs>> {
  if (ctx.attrs) return ctx.attrs;
  ctx.attrs = (async () => {
    const out = new Map<string, CampaignAttrs>();
    if (ctx.demo || !ctx.token) {
      const rows = await db
        .prepare(
          `SELECT DISTINCT ON (campaign_id) campaign_id, campaign_name, operation_status, bid_type, roas_bid::float8 AS roas_bid,
                  target_roi_budget::float8 AS trb, max_delivery_budget::float8 AS mdb,
                  (SELECT MIN(stat_date)::text FROM tiktok_gmv_campaign_daily x WHERE x.brand_user_id = d.brand_user_id AND x.campaign_id = d.campaign_id AND x.demo = d.demo) AS first_day,
                  (SELECT to_char(MAX(x.schedule_start_time), 'YYYY-MM-DD HH24:MI:SS') FROM tiktok_gmv_campaign_daily x
                    WHERE x.brand_user_id = d.brand_user_id AND x.campaign_id = d.campaign_id AND x.demo = d.demo
                      AND x.stat_date >= ?::date - 7) AS sched_start,
                  CASE WHEN stat_date = ?::date THEN cost::float8 ELSE 0 END AS today_cost
             FROM tiktok_gmv_campaign_daily d
            WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ANY(?::text[])
            ORDER BY campaign_id, stat_date DESC`
        )
        .all<any>(ctx.today, ctx.today, ctx.bid, ctx.adv, ctx.demo, ctx.campaignIds);
      for (const r of rows)
        out.set(String(r.campaign_id), {
          name: r.campaign_name ?? String(r.campaign_id), status: r.operation_status ?? "UNKNOWN", bid_type: r.bid_type ?? null,
          budget: r.bid_type === "NO_BID" ? nn(r.mdb) : nn(r.trb), roas_bid: nn(r.roas_bid),
          // TikTok's schedule_start_time (UTC) from the sync; before it was synced: 00:00 UTC of the first synced day.
          start: r.sched_start ?? (r.first_day ? `${r.first_day} 00:00:00` : null), today_cost: num(r.today_cost),
        });
      return out;
    }
    const list = await report(ctx, {
      start_date: ctx.today, end_date: ctx.today, dimensions: ["campaign_id"],
      metrics: ["campaign_name", "operation_status", "bid_type", "roas_bid", "target_roi_budget", "max_delivery_budget", "schedule_start_time", "cost"],
      filtering: { campaign_ids: ctx.campaignIds, gmv_max_promotion_types: [ctx.type] },
    });
    for (const r of list) {
      const m = r.metrics ?? {};
      const cid = String(r.dimensions?.campaign_id ?? "");
      if (!cid) continue;
      out.set(cid, {
        name: String(m.campaign_name ?? cid), status: String(m.operation_status ?? "UNKNOWN"), bid_type: m.bid_type ? String(m.bid_type) : null,
        budget: m.bid_type === "NO_BID" ? nn(m.max_delivery_budget) : nn(m.target_roi_budget), roas_bid: nn(m.roas_bid),
        start: m.schedule_start_time ? String(m.schedule_start_time) : null, today_cost: num(m.cost),
      });
    }
    return out;
  })();
  return ctx.attrs;
}

/** The objects a rule looks at this check. `days` = the widest window its conditions use. */
export async function loadObjects(ctx: DataCtx, days: number): Promise<Obj[]> {
  if (ctx.scope === "campaign") {
    const attrs = await campaignAttrs(ctx);
    return ctx.campaignIds.map((cid) => {
      const a = attrs.get(cid);
      const start = a?.start ? Date.parse(a.start.replace(" ", "T") + "Z") : NaN;
      const budget = a?.budget ?? null;
      return {
        id: cid, scope: "campaign" as const, name: a?.name ?? cid, campaign_id: cid, item_group_id: null,
        attrs: {
          campaign_name: a?.name ?? null, operation_status: a?.status ?? "UNKNOWN", bid_type: a?.bid_type ?? null,
          budget, roas_bid: a?.roas_bid ?? null,
          budget_usage_rate: budget && budget > 0 ? ((a?.today_cost ?? 0) / budget) * 100 : null,
          remaining_budget: budget == null ? null : budget - (a?.today_cost ?? 0),
          running_hours: Number.isFinite(start) ? Math.max(0, (ctx.now.getTime() - start) / 3_600_000) : null,
          found: a ? 1 : 0,
        },
      };
    });
  }
  const cid = ctx.campaignIds[0];
  if (ctx.scope === "product") {
    const rows = await db
      .prepare(
        `SELECT DISTINCT ON (item_group_id) item_group_id, product_name, product_status FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ? AND item_group_id NOT IN ('', '-1') AND stat_date >= ?::date
          ORDER BY item_group_id, stat_date DESC`
      )
      .all<{ item_group_id: string; product_name: string | null; product_status: string | null }>(ctx.bid, ctx.adv, ctx.demo, cid, addDays(ctx.today, -30));
    const seen = new Map(rows.map((r) => [r.item_group_id, r]));
    for (const id of ctx.seen) if (!seen.has(id)) seen.set(id, { item_group_id: id, product_name: null, product_status: null });
    return [...seen.values()].map((r) => ({
      id: r.item_group_id, scope: "product" as const, name: r.product_name ?? r.item_group_id, campaign_id: cid, item_group_id: r.item_group_id,
      attrs: { product_status: r.product_status },
    }));
  }
  if (ctx.scope === "creative") {
    const rows = await db
      .prepare(
        `SELECT item_id, MAX(item_group_id) AS item_group_id, MAX(title) AS title, MAX(delivery_status) AS delivery_status,
                MAX(tt_account_name) AS acc
           FROM tiktok_gmv_creatives
          WHERE brand_user_id = ? AND advertiser_id = ? AND demo = ? AND campaign_id = ? AND item_id NOT IN ('', '-1')
          GROUP BY item_id`
      )
      .all<{ item_id: string; item_group_id: string | null; title: string | null; delivery_status: string | null; acc: string | null }>(ctx.bid, ctx.adv, ctx.demo, cid);
    // A remove / add-back sent in the last 30 min counts as the current status (TikTok shows it after ~20 min).
    const pend = await db
      .prepare(
        `SELECT DISTINCT ON (after->>'item_id') after->>'item_id' AS item_id, after->>'creative_op' AS op FROM ads_write_audit
          WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'creative' AND object_id = ?
            AND status IN ('ok', 'dry_run') AND at > now() - interval '30 minutes'
          ORDER BY after->>'item_id', at DESC`
      )
      .all<{ item_id: string; op: string }>(ctx.bid, cid);
    const pendMap = new Map(pend.map((p) => [p.item_id, p.op === "REMOVE" ? "EXCLUDED" : "DELIVERING"]));
    const first = await db
      .prepare(`SELECT item_id, MIN(first_seen)::text AS first_seen FROM tiktok_gmv_posts WHERE brand_user_id = ? AND demo = ? AND item_id = ANY(?::text[]) GROUP BY item_id`)
      .all<{ item_id: string; first_seen: string }>(ctx.bid, ctx.demo, rows.map((r) => r.item_id));
    const firstMap = new Map(first.map((f) => [f.item_id, Date.parse(f.first_seen)]));
    const seen = new Map(rows.map((r) => [r.item_id, r]));
    for (const id of ctx.seen) if (!seen.has(id)) seen.set(id, { item_id: id, item_group_id: null, title: null, delivery_status: null, acc: null });
    return [...seen.values()].map((r) => {
      const born = postTime(r.item_id) ?? firstMap.get(r.item_id) ?? null;
      return {
        id: r.item_id, scope: "creative" as const, name: r.title || r.item_id, campaign_id: cid, item_group_id: r.item_group_id,
        attrs: {
          creative_id: r.item_id, creative_delivery_status: pendMap.get(r.item_id) ?? r.delivery_status ?? null,
          post_age_hours: born && Number.isFinite(born) ? Math.max(0, (ctx.now.getTime() - born) / 3_600_000) : null,
          tt_account_name: r.acc,
        },
      };
    });
  }
  const rooms = await roomCandidates(ctx, days);
  return rooms.map((r) => ({
    id: r.room_id, scope: "live_room" as const, name: [r.tt_account_name ? `@${r.tt_account_name.replace(/^@/, "")}` : null, r.live_name].filter(Boolean).join(" · ") || r.room_id,
    campaign_id: cid, item_group_id: null,
    attrs: { live_status: r.live_status === "ONGOING" ? "ONGOING" : "END", launched_at: r.launched_at },
  }));
}

/** The widest number of days back the rule's conditions look at (for the room list). */
export function widestDays(r: Pick<RuleInput, "branches">): number {
  let d = 0;
  const see = (c: Cond) => {
    if (c.compare === "custom") d = Math.max(d, c.cmp_a?.from ?? 0, c.cmp_b?.from ?? 0);
    else if (c.compare !== "value") d = Math.max(d, 14);
    else if (c.window === "custom") d = Math.max(d, c.custom?.from ?? 0);
    else d = Math.max(d, { today: 0, yesterday: 1, last_2day: 1, last_3day: 2, last_7day: 6, last_7day_tt: 7, custom: 0 }[c.window]);
  };
  for (const b of r.branches) condsOf(b.conditions).forEach(see);
  return Math.max(1, d);
}

export async function dataContext(bid: number, adv: string, store: string, tz: string, type: "PRODUCT" | "LIVE", scope: RuleScope,
  campaignIds: string[], need: string[]): Promise<DataCtx> {
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(bid);
  const demo = !!conn?.demo;
  const now = new Date();
  return {
    bid, adv, store, tz, now, today: localParts(now, tz).day, demo, scope, type, campaignIds, need,
    // Reads come from the synced tables only (no TikTok read calls from the rule engine).
    token: null,
    memo: new Map(), seen: new Set(), warn: new Set(),
  };
}

