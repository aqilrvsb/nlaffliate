import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { isDate, prevRange } from "@/lib/brandData";
import { loadShopBase } from "@/lib/shopData";
import { joinedLives } from "@/lib/brandAgg";
import { affiliateReport } from "@/lib/affReport";
import { accKey, affiliateTags, affTag } from "@/lib/affiliateLabels";
import { serverLang, serverT } from "@/lib/i18nServer";
import { brandCached, memoBrand } from "@/lib/brandCache";
import type { TFn } from "@/lib/i18n";
import { brandDemo, creativeCte, creativePlan, planNote } from "@/lib/creativeSource";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** view=videos list cap (top by GMV). The page's totals and counts come from `totals`, not the list. */
const VIDEO_LIST_CAP = 500;
const VIDEO_SUMS = ["gmv", "sku_orders", "views", "clicks", "likes", "comments", "shares"] as const;
/** Window sums over every video of the range (before the LIMIT): all, with GMV Max spend ("ads"), organic. */
const VIDEO_TOTALS_SQL = ([["all", "TRUE"], ["ads", "COALESCE(a.cost, 0) > 0"], ["org", "COALESCE(a.cost, 0) <= 0"]] as const)
  .map(([g, w]) => [
    `COUNT(*) FILTER (WHERE ${w}) OVER ()::int AS t_${g}_n`,
    ...VIDEO_SUMS.map((k) => `COALESCE(SUM(v.${k}) FILTER (WHERE ${w}) OVER (), 0)::float8 AS t_${g}_${k}`),
    `COALESCE(SUM(a.cost) FILTER (WHERE ${w}) OVER (), 0)::float8 AS t_${g}_ad_cost`,
  ].join(", "))
  .join(",\n                  ");
type VideoTotals = { n: number; ad_cost: number } & Record<(typeof VIDEO_SUMS)[number], number>;
/** Caps no brand reaches today (creators max 1,337; one account max 486 videos in 30 days). The page warns on a hit. */
const CREATOR_ROW_CAP = 2000;
const ACC_VIDEO_CAP = 500;
/** view=products list cap (top by shop GMV). KPIs, counts, the total row and `prev` come from `totals`. */
const PRODUCT_LIST_CAP = 500;
const PRODUCT_SUMS = ["gmv", "orders", "items_sold", "impressions", "clicks", "ad_cost", "ad_gmv", "ad_orders", "org"] as const;
type ProductTotals = { n: number; sold: number } & Record<(typeof PRODUCT_SUMS)[number], number>;
/** Rows without the t_* columns, plus { all, ads, org } totals (zeros when there are no rows). */
function splitVideoTotals(raw: Record<string, unknown>[]) {
  const first = raw[0] ?? {};
  const pick = (g: string): VideoTotals => {
    const r2 = (x: unknown) => Math.round(Number(x ?? 0) * 100) / 100;
    const o: Record<string, number> = { n: Number(first[`t_${g}_n`] ?? 0), ad_cost: r2(first[`t_${g}_ad_cost`]) };
    for (const k of VIDEO_SUMS) o[k] = r2(first[`t_${g}_${k}`]);
    return o as VideoTotals;
  };
  const rows = raw.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("t_"))));
  return { rows, totals: { all: pick("all"), ads: pick("ads"), org: pick("org") } };
}

/**
 * Phase 2 — TikTok Shop (Seller Center) analytics, read ONLY from the tables
 * lib/tiktokShopSync.ts fills from data.shop_analytics.public.read. Joined
 * with the Phase 1 GMV Max / TTAM tables where both sides come from an API.
 * ?view=… &from=YYYY-MM-DD&to=…
 *
 *   base       connection status only (no dates needed)
 *   summary    shop GMV per day by source + ad spend/GMV that day (Overall)
 *   card       product-card GMV per day: shop vs GMV Max product card (Product Card)
 *   lives      every LIVE (official / marketing / affiliate) + Iklan/Organik + Jurang iklan
 *   products   products over the range + GMV Max spend/GMV per product
 *   videos     videos over the range + whether GMV Max promoted them
 *   hourly     whole-shop GMV per hour + GMV Max LIVE spend per hour (Masa Terbaik)
 *   sheet      one day (&date=) as 20-min slots from per-minute LIVE curves (Reporting Sheet)
 *   affreport  Affiliate tab: one row per TikTok account (LIVE + shop videos)
 *   accvideos  one account's shop videos ("Beg Kuning" gallery, &acc=username) — read fresh, so
 *              covers stored since the last sync show up straight away
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  // Connection status (?view=base) is always read fresh; the analytics views are cached per sync stamp.
  const v = new URL(req.url).searchParams.get("view") || "base";
  return v === "base" || v === "accvideos" ? read(req, bid, t) : brandCached(bid, req, () => read(req, bid, t));
}

async function read(req: Request, bid: number, t: TFn): Promise<Response> {
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "base";

  const base =
    view === "base" ? await loadShopBase(bid) : await memoBrand(bid, `shopBase|${serverLang()}`, () => loadShopBase(bid));
  const out = (body: Record<string, unknown>) => NextResponse.json({ ...base, ...body });
  if (view === "base" || !base.shop?.shop_id) return out({ rows: [] });

  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!isDate(from) || !isDate(to) || from > to)
    return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  const [pf, pt] = prevRange(from, to);
  const shop = base.shop.shop_id;

  /** GMV Max (LIVE + PRODUCT) + TTAM spend and attributed GMV per day. */
  const adsByDay = async (f: string, t: string) =>
    db
      .prepare(
        `WITH g AS (
           SELECT stat_date, SUM(cost) AS cost, SUM(gross_revenue) AS gmv,
                  SUM(cost) FILTER (WHERE promotion_type = 'LIVE') AS live_cost,
                  SUM(gross_revenue) FILTER (WHERE promotion_type = 'LIVE') AS live_gmv
             FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY stat_date),
         t AS (
           SELECT stat_date, SUM(spend) AS cost, SUM(shop_gross_revenue) AS gmv
             FROM tiktok_ttam_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY stat_date)
         SELECT to_char(COALESCE(g.stat_date, t.stat_date), 'YYYY-MM-DD') AS date,
                COALESCE(g.cost, 0)::float8 AS gmvmax_cost, COALESCE(g.gmv, 0)::float8 AS gmvmax_gmv,
                COALESCE(g.live_cost, 0)::float8 AS live_ad_cost, COALESCE(g.live_gmv, 0)::float8 AS live_ad_gmv,
                COALESCE(t.cost, 0)::float8 AS ttam_cost, COALESCE(t.gmv, 0)::float8 AS ttam_gmv
           FROM g FULL JOIN t ON t.stat_date = g.stat_date`
      )
      .all<{ date: string; gmvmax_cost: number; gmvmax_gmv: number; live_ad_cost: number; live_ad_gmv: number; ttam_cost: number; ttam_gmv: number }>(
        bid, f, t, bid, f, t
      );

  /**
   * The newest day a T+1 list (products / videos) actually has rows for — the shop-level
   * "latest available" date can already be today while these lists still end yesterday.
   */
  const lastDay = async (table: "tiktok_shop_product_daily" | "tiktok_shop_video_daily") =>
    (await db
      .prepare(`SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') AS d FROM ${table} WHERE brand_user_id = ? AND shop_id = ?`)
      .get<{ d: string | null }>(bid, shop))?.d ?? null;

  switch (view) {
    case "hourly": {
      // Whole-shop GMV per hour (TikTok keeps 30 days, incl. today) + GMV Max LIVE spend per hour.
      const rows = await db
        .prepare(
          `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, hour, gmv::float8 AS gmv, items_sold, customers, visitors
             FROM tiktok_shop_hourly
            WHERE brand_user_id = ? AND shop_id = ? AND hour >= 0 AND stat_date BETWEEN ?::date AND ?::date
            ORDER BY stat_date, hour`
        )
        .all(bid, shop, from, to);
      const spend = await db
        .prepare(
          `SELECT to_char(stat_hour, 'YYYY-MM-DD') AS date, EXTRACT(HOUR FROM stat_hour)::int AS hour,
                  SUM(cost)::float8 AS cost, SUM(gross_revenue)::float8 AS ad_gmv
             FROM tiktok_live_hourly
            WHERE brand_user_id = ? AND stat_hour >= ?::date AND stat_hour < (?::date + 1)
            GROUP BY 1, 2 ORDER BY 1, 2`
        )
        .all(bid, from, to);
      const covered = await db
        .prepare(
          `SELECT to_char(MIN(stat_date) FILTER (WHERE hour >= 0), 'YYYY-MM-DD') AS first,
                  to_char(MAX(ready_at), 'YYYY-MM-DD"T"HH24:MI:SS') AS ready
             FROM tiktok_shop_hourly WHERE brand_user_id = ? AND shop_id = ?`
        )
        .get<{ first: string | null; ready: string | null }>(bid, shop);
      // ready = TikTok's latest_available_timestamp (MYT wall clock): data after it is not in yet.
      return out({ rows, spend, hourly_from: covered?.first ?? null, hourly_ready: covered?.ready ?? null });
    }

    case "creators": {
      // Per creator over the range: every LIVE in the shop (official / marketing / affiliate,
      // organic + ads) + their shop videos, with GMV Max LIVE spend on the same TikTok account.
      const rows = await db
        .prepare(
          `WITH l AS (
             SELECT lower(creator_username) AS k, MAX(creator_username) AS username, MAX(creator_nickname) AS nickname,
                    string_agg(DISTINCT account_type, ',') AS types, COUNT(*)::int AS lives,
                    SUM(EXTRACT(EPOCH FROM (COALESCE(ended_at, started_at) - started_at)))::float8 AS secs,
                    SUM(gmv)::float8 AS gmv, SUM(items_sold)::int AS items_sold, SUM(sku_orders)::int AS orders,
                    SUM(viewers)::float8 AS viewers, SUM(views)::float8 AS views
               FROM tiktok_shop_lives
              WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date AND creator_username IS NOT NULL
              GROUP BY 1),
           v AS (
             SELECT lower(creator_username) AS k, MAX(creator_username) AS username, MAX(author_type) AS author_type,
                    COUNT(DISTINCT video_id)::int AS posts, SUM(gmv)::float8 AS video_gmv, SUM(views)::float8 AS video_views
               FROM tiktok_shop_video_daily
              WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date AND creator_username IS NOT NULL
              GROUP BY 1),
           -- GMV Max names the LIVE account by its display name; the room id IS the shop LIVE id, so a
           -- room joins its creator through that id (display name only when no shop LIVE has it, e.g. demo).
           a AS (
             SELECT COALESCE(lower(sl.creator_username), lower(ltrim(r.tt_account_name, '@'))) AS k,
                    SUM(r.cost)::float8 AS spend, SUM(r.gross_revenue)::float8 AS ad_gmv
               FROM tiktok_live_rooms r
               LEFT JOIN tiktok_shop_lives sl ON sl.brand_user_id = r.brand_user_id AND sl.live_id = r.room_id
              WHERE r.brand_user_id = ? AND r.launched_at >= ?::date AND r.launched_at < (?::date + 1) AND r.tt_account_name IS NOT NULL
              GROUP BY 1)
           SELECT COALESCE(l.username, v.username) AS username, l.nickname, l.types, v.author_type,
                  COALESCE(l.lives, 0) AS lives, COALESCE(l.secs, 0) AS secs, COALESCE(l.gmv, 0) AS gmv,
                  COALESCE(l.items_sold, 0) AS items_sold, COALESCE(l.orders, 0) AS orders,
                  COALESCE(l.viewers, 0) AS viewers, COALESCE(l.views, 0) AS views,
                  COALESCE(v.posts, 0) AS posts, COALESCE(v.video_gmv, 0) AS video_gmv, COALESCE(v.video_views, 0) AS video_views,
                  COALESCE(a.spend, 0) AS spend, COALESCE(a.ad_gmv, 0) AS ad_gmv, COUNT(*) OVER ()::int AS t_rows
             FROM l FULL JOIN v ON v.k = l.k
             LEFT JOIN a ON a.k = COALESCE(l.k, v.k)
            ORDER BY COALESCE(l.gmv, 0) + COALESCE(v.video_gmv, 0) DESC, COALESCE(l.k, v.k)
            LIMIT ${CREATOR_ROW_CAP}`
        )
        .all<{ username: string; nickname: string | null; t_rows?: number }>(bid, shop, from, to, bid, shop, from, to, bid, from, to);
      const tags = rows.length ? await affiliateTags() : new Map<string, string>();
      // Guard (no brand reaches the cap today; max 1,337 creators): rows_all = every creator of the range.
      const rows_all = rows.length ? Number(rows[0].t_rows ?? rows.length) : 0;
      return out({
        rows: rows.map((r) => ({
          ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "t_rows")), aff: affTag(tags, r.username, r.nickname),
        })),
        rows_all, cap: CREATOR_ROW_CAP,
      });
    }

    case "sheet": {
      // Reporting Sheet — one day as 72 slots of 20 min. TikTok serves per-minute curves only for
      // ENDED official/marketing LIVEs; cost and ROAS target are per hour (GMV Max LIVE, stat_time_hour).
      const days = await db
        .prepare(
          `SELECT to_char(minute_at::date, 'YYYY-MM-DD') AS date, COUNT(DISTINCT live_id)::int AS lives
             FROM tiktok_shop_live_minutes
            WHERE brand_user_id = ? AND shop_id = ? AND minute_at >= ?::date AND minute_at < (?::date + 1)
            GROUP BY 1 ORDER BY 1 DESC`
        )
        .all<{ date: string; lives: number }>(bid, shop, from, to);
      const want = url.searchParams.get("date");
      const date = isDate(want) && want >= from && want <= to ? want : days[0]?.date ?? to;
      const slots = await db
        .prepare(
          `WITH m AS (
             SELECT minute_at, SUM(viewers) AS viewers, SUM(gmv) AS gmv, SUM(sku_orders) AS orders,
                    SUM(views) AS views, COUNT(*) AS lives
               FROM tiktok_shop_live_minutes
              WHERE brand_user_id = ? AND shop_id = ? AND minute_at >= ?::date AND minute_at < (?::date + 1)
              GROUP BY minute_at)
           SELECT EXTRACT(HOUR FROM minute_at)::int * 3 + EXTRACT(MINUTE FROM minute_at)::int / 20 AS slot,
                  ROUND(AVG(viewers))::int AS viewers, MAX(viewers)::int AS peak, SUM(gmv)::float8 AS gmv,
                  SUM(orders)::int AS orders, SUM(views)::float8 AS views, COUNT(*)::int AS minutes, MAX(lives)::int AS lives
             FROM m GROUP BY 1 ORDER BY 1`
        )
        .all(bid, shop, date, date);
      // A GMV Max LIVE campaign promotes one TikTok account; only campaigns on the shop's own
      // (official / marketing) LIVE accounts belong against these curves. Other LIVE spend
      // (e.g. affiliate creators) is returned as cost_all so the sheet can say it was left out.
      const hours = await db
        .prepare(
          `WITH acc AS (
             SELECT DISTINCT lower(ltrim(v.x, '@')) AS a
               FROM tiktok_shop_lives l, LATERAL (VALUES (l.creator_username), (l.creator_nickname)) AS v(x)
              WHERE l.brand_user_id = ? AND l.shop_id = ? AND v.x IS NOT NULL
                AND l.account_type IN ('OFFICIAL_ACCOUNTS', 'MARKETING_ACCOUNTS')),
           x AS (
             SELECT EXTRACT(HOUR FROM h.stat_hour)::int AS hour, h.cost, h.gross_revenue, c.roas_bid::float8 AS bid,
                    lower(ltrim(COALESCE(c.tt_account_name, ''), '@')) IN (SELECT a FROM acc) AS own
               FROM tiktok_live_hourly h
               LEFT JOIN tiktok_gmv_campaign_daily c
                 ON c.brand_user_id = h.brand_user_id AND c.campaign_id = h.campaign_id AND c.stat_date = h.stat_hour::date
              WHERE h.brand_user_id = ? AND h.stat_hour >= ?::date AND h.stat_hour < (?::date + 1) AND h.cost > 0)
           SELECT hour, COALESCE(SUM(cost) FILTER (WHERE own), 0)::float8 AS cost, SUM(cost)::float8 AS cost_all,
                  COALESCE(SUM(gross_revenue) FILTER (WHERE own), 0)::float8 AS ad_gmv,
                  array_agg(DISTINCT bid) FILTER (WHERE own AND bid > 0) AS bids
             FROM x GROUP BY 1 ORDER BY 1`
        )
        .all(bid, shop, bid, date, date);
      const lives = await db
        .prepare(
          `SELECT live_id, account_type, title, creator_username, to_char(started_at, 'HH24:MI') AS start,
                  to_char(ended_at, 'HH24:MI') AS "end", ended_at IS NULL AS running, gmv::float8 AS gmv, minutes_status
             FROM tiktok_shop_lives
            WHERE brand_user_id = ? AND shop_id = ? AND account_type IN ('OFFICIAL_ACCOUNTS', 'MARKETING_ACCOUNTS')
              AND started_at < (?::date + 1) AND COALESCE(ended_at, started_at) >= ?::date
            ORDER BY started_at`
        )
        .all(bid, shop, date, date);
      // Which LIVEs exist in the range: per-minute curves only come for official / marketing LIVEs.
      const kinds = await db
        .prepare(
          `SELECT COUNT(*) FILTER (WHERE account_type IN ('OFFICIAL_ACCOUNTS', 'MARKETING_ACCOUNTS'))::int AS own,
                  COUNT(*) FILTER (WHERE account_type = 'AFFILIATE_ACCOUNTS')::int AS affiliate
             FROM tiktok_shop_lives WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<{ own: number; affiliate: number }>(bid, shop, from, to);
      return out({ date, days, slots, hours, lives, own_lives: kinds?.own ?? 0, affiliate_lives: kinds?.affiliate ?? 0 });
    }

    case "summary": {
      const q = (f: string, t: string) =>
        db
          .prepare(
            `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, gmv::float8 AS gmv, orders, sku_orders, items_sold, customers,
                    refunds::float8 AS refunds, live_gmv::float8 AS live_gmv, video_gmv::float8 AS video_gmv,
                    card_gmv::float8 AS card_gmv, GREATEST(gmv - live_gmv - video_gmv - card_gmv, 0)::float8 AS other_gmv,
                    creator_live_gmv::float8 AS creator_live_gmv, seller_live_gmv::float8 AS seller_live_gmv,
                    creator_video_gmv::float8 AS creator_video_gmv, seller_video_gmv::float8 AS seller_video_gmv,
                    visitors, page_views, conversion_rate::float8 AS conversion_rate,
                    product_impressions::float8 AS product_impressions, product_clicks::float8 AS product_clicks
               FROM tiktok_shop_daily
              WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
              ORDER BY stat_date DESC`
          )
          .all<{ date: string; gmv: number; orders: number; customers: number; live_gmv: number }>(bid, shop, f, t);
      const rows = await q(from, to);
      const ads = await adsByDay(from, to);
      const prevRows = await q(pf, pt);
      const prevAds = await adsByDay(pf, pt);
      const prev = {
        gmv: prevRows.reduce((a, r) => a + r.gmv, 0),
        orders: prevRows.reduce((a, r) => a + r.orders, 0),
        customers: prevRows.reduce((a, r) => a + r.customers, 0),
        live_gmv: prevRows.reduce((a, r) => a + r.live_gmv, 0),
        spend: prevAds.reduce((a, r) => a + r.gmvmax_cost + r.ttam_cost, 0),
        ad_gmv: prevAds.reduce((a, r) => a + r.gmvmax_gmv + r.ttam_gmv, 0),
        days: prevRows.length,
      };
      return out({ rows, ads, prev });
    }

    case "card": {
      const rows = await db
        .prepare(
          `WITH s AS (
             SELECT stat_date, card_gmv, affiliate_card_gmv, seller_card_gmv
               FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date),
           a AS (
             SELECT stat_date, SUM(cost) AS cost, SUM(gross_revenue) AS gmv
               FROM tiktok_gmv_creative_daily
              WHERE brand_user_id = ? AND item_id = '-1' AND stat_date BETWEEN ?::date AND ?::date GROUP BY stat_date)
           SELECT to_char(s.stat_date, 'YYYY-MM-DD') AS date, s.card_gmv::float8 AS shop_card_gmv,
                  s.affiliate_card_gmv::float8 AS affiliate_card_gmv, s.seller_card_gmv::float8 AS seller_card_gmv,
                  COALESCE(a.cost, 0)::float8 AS ad_cost, COALESCE(a.gmv, 0)::float8 AS ad_gmv,
                  GREATEST(s.card_gmv - COALESCE(a.gmv, 0), 0)::float8 AS organic_est
             FROM s LEFT JOIN a USING (stat_date) ORDER BY s.stat_date DESC`
        )
        .all(bid, shop, from, to, bid, from, to);
      return out({ rows });
    }

    case "affreport":
      return out(await affiliateReport(bid, shop, from, to, !!base.ads_ready));

    case "lives": {
      // @username (+ nickname) only — no name mapping on the brand side (owner rule); a LIVE by an
      // account linked to a registered affiliate also carries "Name (AFL-…)" (aff).
      const joined = await joinedLives(bid, from, to, !!base.ads_ready);
      const tags = joined.length ? await affiliateTags() : new Map<string, string>();
      const rows = joined.map((r) => ({ ...r, aff: affTag(tags, r.creator_username, r.creator_nickname) }));
      const prev = await db
        .prepare(
          `SELECT COUNT(*)::int AS lives, COALESCE(SUM(gmv), 0)::float8 AS gmv
             FROM tiktok_shop_lives WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get(bid, pf, pt);
      return out({ rows, prev });
    }

    case "products": {
      // Window sums over EVERY product of the range, taken before the LIMIT (the list is the top
      // PRODUCT_LIST_CAP by GMV). The previous period only needs those sums, so it fetches one row.
      const q = (f: string, t: string, cap: number) =>
        db
          .prepare(
            `WITH s AS (
               SELECT product_id, MAX(title) AS title, MAX(image_url) AS image_url,
                      (array_agg(listing_status ORDER BY stat_date DESC))[1] AS status,
                      SUM(gmv) AS gmv, SUM(orders) AS orders, SUM(sku_orders) AS sku_orders, SUM(items_sold) AS items_sold,
                      SUM(impressions) AS impressions, SUM(clicks) AS clicks, SUM(customers) AS customers,
                      COUNT(*) AS days
                 FROM tiktok_shop_product_daily
                WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
                GROUP BY product_id),
             a AS (
               SELECT item_group_id AS product_id, SUM(cost) AS cost, SUM(gross_revenue) AS gmv, SUM(orders) AS orders
                 FROM tiktok_gmv_product_daily
                WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY item_group_id)
             SELECT s.product_id, s.title, s.image_url, s.status, s.gmv::float8 AS gmv, s.orders::int AS orders,
                    s.sku_orders::int AS sku_orders, s.items_sold::int AS items_sold,
                    s.impressions::float8 AS impressions, s.clicks::float8 AS clicks, s.customers::int AS customers,
                    s.days::int AS days, COALESCE(a.cost, 0)::float8 AS ad_cost, COALESCE(a.gmv, 0)::float8 AS ad_gmv,
                    COALESCE(a.orders, 0)::int AS ad_orders,
                    COUNT(*) OVER ()::int AS t_n, (COUNT(*) FILTER (WHERE s.gmv > 0) OVER ())::int AS t_sold,
                    COALESCE(SUM(s.gmv) OVER (), 0)::float8 AS t_gmv, COALESCE(SUM(s.orders) OVER (), 0)::float8 AS t_orders,
                    COALESCE(SUM(s.items_sold) OVER (), 0)::float8 AS t_items_sold,
                    COALESCE(SUM(s.impressions) OVER (), 0)::float8 AS t_impressions,
                    COALESCE(SUM(s.clicks) OVER (), 0)::float8 AS t_clicks,
                    COALESCE(SUM(a.cost) OVER (), 0)::float8 AS t_ad_cost, COALESCE(SUM(a.gmv) OVER (), 0)::float8 AS t_ad_gmv,
                    COALESCE(SUM(a.orders) OVER (), 0)::float8 AS t_ad_orders,
                    COALESCE(SUM(GREATEST(COALESCE(s.gmv, 0) - COALESCE(a.gmv, 0), 0)) OVER (), 0)::float8 AS t_org
               FROM s LEFT JOIN a USING (product_id)
              ORDER BY s.gmv DESC NULLS LAST, s.product_id LIMIT ${cap}`
          )
          .all<Record<string, unknown>>(bid, shop, f, t, bid, f, t);
      const split = (raw: Record<string, unknown>[]) => {
        const first = raw[0] ?? {};
        const totals = { n: Number(first.t_n ?? 0), sold: Number(first.t_sold ?? 0) } as ProductTotals;
        for (const k of PRODUCT_SUMS) totals[k] = Math.round(Number(first[`t_${k}`] ?? 0) * 100) / 100;
        return { rows: raw.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("t_")))), totals };
      };
      const cur = split(await q(from, to, PRODUCT_LIST_CAP));
      const pt0 = split(await q(pf, pt, 1)).totals;
      const prev = { gmv: pt0.gmv, orders: pt0.orders, spend: pt0.ad_cost, ad_gmv: pt0.ad_gmv };
      return out({ data_to: await lastDay("tiktok_shop_product_daily"), ...cur, cap: PRODUCT_LIST_CAP, prev });
    }

    case "videos": {
      // Ad cost / GMV per video: daily, or whole months + daily (lib/creativeSource.ts); a snapped range applies to
      // the whole list so both sides cover the same days.
      const cplan = await creativePlan(bid, await brandDemo(bid), from, to);
      const cx = creativeCte("cx", cplan, bid);
      // The list is the top VIDEO_LIST_CAP by GMV (8 brands had 1,100-1,600 videos in Dec); `totals` are
      // window sums over ALL videos of the range (all / with GMV Max spend / organic), taken before the
      // LIMIT, for the KPIs, the table total row and the counts.
      const rows = await db
        .prepare(
          `WITH v AS (
             SELECT video_id, MAX(title) AS title, MAX(creator_username) AS creator, MAX(author_type) AS author_type,
                    to_char(MAX(posted_at), 'YYYY-MM-DD HH24:MI') AS posted_at, MAX(product_name) AS product_name,
                    MAX(duration_secs) AS duration_secs,
                    SUM(gmv) AS gmv, SUM(direct_gmv) AS direct_gmv, SUM(sku_orders) AS sku_orders, SUM(items_sold) AS items_sold,
                    SUM(views) AS views, SUM(product_impressions) AS impressions, SUM(product_clicks) AS clicks,
                    SUM(likes) AS likes, SUM(comments) AS comments, SUM(shares) AS shares, SUM(new_followers) AS new_followers
               FROM tiktok_shop_video_daily
              WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
              GROUP BY video_id),
           ${cx.sql},
           a AS (SELECT item_id, SUM(cost) AS cost, SUM(gross_revenue) AS gmv FROM cx WHERE item_id <> '-1' GROUP BY item_id)
           SELECT v.video_id, v.title, v.creator, v.author_type, v.posted_at, v.product_name, v.duration_secs,
                  v.gmv::float8 AS gmv, v.direct_gmv::float8 AS direct_gmv, v.sku_orders::int AS sku_orders,
                  v.items_sold::int AS items_sold, v.views::float8 AS views, v.impressions::float8 AS impressions,
                  v.clicks::float8 AS clicks, v.likes::float8 AS likes, v.comments::float8 AS comments,
                  v.shares::float8 AS shares, v.new_followers::float8 AS new_followers,
                  COALESCE(a.cost, 0)::float8 AS ad_cost, COALESCE(a.gmv, 0)::float8 AS ad_gmv,
                  ${VIDEO_TOTALS_SQL}
             FROM v LEFT JOIN a ON a.item_id = v.video_id
            ORDER BY v.gmv DESC NULLS LAST, v.views DESC NULLS LAST, v.video_id LIMIT ${VIDEO_LIST_CAP}`
        )
        .all<Record<string, unknown>>(bid, shop, cplan.from, cplan.to, ...cx.params);
      return out({ data_to: await lastDay("tiktok_shop_video_daily"), ...splitVideoTotals(rows), cap: VIDEO_LIST_CAP, creative_range: planNote(cplan) });
    }

    case "accvideos": {
      // Same rows as the Affiliate tab: Sales Beg Kuning = GMV of the days in range;
      // "content" = videos POSTED in range (their metrics still count only days in range).
      const acc = accKey(url.searchParams.get("acc"));
      if (!/^[a-z0-9._-]{1,64}$/.test(acc)) return NextResponse.json({ error: t("Akaun tidak sah.") }, { status: 400 });
      const cplan = await creativePlan(bid, await brandDemo(bid), from, to);
      const cx = creativeCte("cx", cplan, bid);
      const rf = cplan.from, rt = cplan.to;
      const rows = await db
        .prepare(
          `WITH d AS (
             SELECT * FROM tiktok_shop_video_daily
              WHERE brand_user_id = ? AND shop_id = ? AND lower(creator_username) = ?
                AND (stat_date BETWEEN ?::date AND ?::date OR (posted_at >= ?::date AND posted_at < (?::date + 1)))),
           v AS (
             SELECT video_id, MAX(title) AS title, MAX(creator_username) AS creator, MAX(author_type) AS author_type,
                    to_char(MAX(posted_at), 'YYYY-MM-DD HH24:MI') AS posted_at,
                    bool_or(posted_at >= ?::date AND posted_at < (?::date + 1)) AS posted_in_range,
                    MAX(product_name) AS product_name, MAX(duration_secs) AS duration_secs, bool_or(demo) AS demo,
                    COALESCE(SUM(gmv) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS gmv,
                    COALESCE(SUM(sku_orders) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS sku_orders,
                    COALESCE(SUM(items_sold) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS items_sold,
                    COALESCE(SUM(views) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS views,
                    COALESCE(SUM(product_clicks) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS clicks,
                    COALESCE(SUM(likes) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date), 0) AS likes
               FROM d GROUP BY video_id),
           ${cx.sql},
           a AS (SELECT item_id, SUM(cost) AS cost, SUM(gross_revenue) AS gmv FROM cx WHERE item_id IN (SELECT video_id FROM v) GROUP BY item_id)
           SELECT v.video_id, v.title, v.creator, v.author_type, v.posted_at, v.posted_in_range, v.product_name,
                  v.duration_secs, v.demo, v.gmv::float8 AS gmv, v.sku_orders::int AS sku_orders,
                  v.items_sold::int AS items_sold, v.views::float8 AS views, v.clicks::float8 AS clicks,
                  v.likes::float8 AS likes, COALESCE(a.cost, 0)::float8 AS ad_cost, COALESCE(a.gmv, 0)::float8 AS ad_gmv,
                  EXISTS (SELECT 1 FROM tiktok_gmv_posts p WHERE p.brand_user_id = ? AND p.item_id = v.video_id AND NOT p.demo) AS playable,
                  c.url AS thumb, COUNT(*) OVER ()::int AS t_rows
             FROM v LEFT JOIN a ON a.item_id = v.video_id LEFT JOIN tiktok_video_covers c ON c.video_id = v.video_id
            ORDER BY v.gmv DESC, v.views DESC, v.posted_at DESC NULLS LAST, v.video_id LIMIT ${ACC_VIDEO_CAP}`
        )
        .all<{ creator: string | null; author_type: string | null; t_rows?: number }>(
          bid, shop, acc, rf, rt, rf, rt,
          rf, rt,
          rf, rt, rf, rt, rf, rt, rf, rt, rf, rt, rf, rt,
          ...cx.params,
          bid
        );
      const username = rows.find((r) => r.creator)?.creator ?? acc;
      const tags = await affiliateTags();
      const types = [...new Set(rows.map((r) => r.author_type).filter((x): x is string => !!x))];
      return out({
        data_to: await lastDay("tiktok_shop_video_daily"),
        acc: { username, aff: affTag(tags, username), types },
        // Guard (one account had at most 486 videos in 30 days): rows_all = every video of the range.
        rows: rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "t_rows"))),
        rows_all: rows.length ? Number(rows[0].t_rows ?? rows.length) : 0, cap: ACC_VIDEO_CAP,
        creative_range: planNote(cplan),
      });
    }

    default:
      return NextResponse.json({ error: t("View tidak sah.") }, { status: 400 });
  }
}
