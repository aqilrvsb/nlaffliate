import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { isDate, loadBrandBase, prevRange } from "@/lib/brandData";
import { joinedLives } from "@/lib/brandAgg";
import { shopActions } from "@/lib/shopActions";
import { serverLang, serverT, serverText } from "@/lib/i18nServer";
import { brandCached, memoBrand } from "@/lib/brandCache";
import type { TFn } from "@/lib/i18n";
import { netCostSql } from "@/lib/adsReport";
import { creativeCte, creativePlan, planNote } from "@/lib/creativeSource";
import { PERF } from "@/lib/perfRules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Brand v2 tabs. Reads ONLY the TikTok-synced tables written by
 * lib/tiktokSync.ts — every column maps to a documented GMV Max / BASIC
 * report field (or a sum / ratio of one). ?view=… &from=YYYY-MM-DD&to=…
 *
 *   sales      &type=LIVE|PRODUCT   per-day campaign totals
 *   campaigns  &type=LIVE|PRODUCT   per campaign per day
 *   card                            product card (creative item_id = -1) per day
 *   ttam                            BASIC report (non-GMV-Max) per ad account per day
 *   overall                         per day: LIVE + Product + TTAM
 *   gmvshop                         GMV Max vs Shop Analytics GMV per product (side by side, never summed)
 *                                   + campaigns whose ROI runs > 120% of their target
 *   hourly                          LIVE campaign per hour (heatmap, reporting sheet)
 *   products                        products + creatives ranked over the range
 *   quality                         creative delivery-status snapshot
 *   creators                        creators (tt_account_name) behind spending creatives
 *   actions                         rule-based alerts (Tindakan)
 */

/** Latest campaign name / account / target ROI per campaign. */
const CN = `cn AS (
  SELECT DISTINCT ON (campaign_id) campaign_id, campaign_name, tt_account_name, roas_bid
    FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? ORDER BY campaign_id, stat_date DESC)`;
/** Latest product name per SPU. */
const PN = `pn AS (
  SELECT DISTINCT ON (item_group_id) item_group_id, product_name, product_image_url, product_status
    FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND product_name IS NOT NULL
   ORDER BY item_group_id, stat_date DESC)`;
const ADV = `adv AS (
  SELECT DISTINCT ON (advertiser_id) advertiser_id, advertiser_name
    FROM tiktok_ads_links WHERE brand_user_id = ? ORDER BY advertiser_id, selected DESC)`;
/** M5: a campaign needs at least this much spend in the range before its ROI is flagged. */
const FLAG_MIN_SPEND = 20;
const BUDGET = `GREATEST(COALESCE(target_roi_budget, 0), COALESCE(max_delivery_budget, 0))`;

type Totals = { spend: number; gmv: number; orders: number };
/** view=campaigns row cap: non-empty rows come first, so it only ever drops empty campaign-days. */
const CAMP_ROW_CAP = 5000;
type CampListTotals = Totals & {
  views: number; views_all: number; campaigns: number; campaigns_all: number; rows_full: number; rows_all: number;
};
/** Caps no brand reaches today (card < 2,000 rows, hourly < 5,000). The page warns when one is hit (rows_all). */
const CARD_ROW_CAP = 5000;
const HOURLY_ROW_CAP = 20000;
/** Rows without the t_rows column, plus rows_all = every row of the range (the guard for a capped list). */
function guardRows<T extends Record<string, unknown>>(raw: T[]) {
  const rows_all = raw.length ? Number(raw[0].t_rows ?? raw.length) : 0;
  return { rows: raw.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "t_rows"))), rows_all };
}
const r2 = (x: number) => Math.round(x * 100) / 100;
/** view=gmvshop product list cap (top by GMV Max). KPIs and the table total row come from `totals`. */
const GS_LIST_CAP = 200;
type GsTotals = {
  products: number; spend: number; gmv_max: number; max_orders: number; shop_gmv: number | null; shop_orders: number | null;
};
/** view=products creative list cap (best by GMV; the weak-only list has its own cap of the same size). */
const CREATIVE_LIST_CAP = 500;
type CreativeOut = {
  campaign_id: string; campaign_name: string | null; item_group_id: string; product_name: string | null; item_id: string;
  title: string | null; tt_account_name: string | null; authorization_type: string | null; delivery_status: string | null;
  thumb: string | null; cost: number; gmv: number; orders: number; impressions: number; clicks: number;
  list: "top" | "weak"; pos: number;
  t_n: number; t_cost: number; t_gmv: number; t_orders: number;
  t_weak: number; t_weak_cost: number; t_weak_gmv: number; t_weak_orders: number;
};

async function campTotals(bid: number, type: string, from: string, to: string): Promise<Totals> {
  return (await db
    .prepare(
      `SELECT COALESCE(SUM(cost), 0)::float8 AS spend, COALESCE(SUM(gross_revenue), 0)::float8 AS gmv,
              COALESCE(SUM(orders), 0)::int AS orders
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND promotion_type = ? AND stat_date BETWEEN ?::date AND ?::date`
    )
    .get<Totals>(bid, type, from, to))!;
}

async function ttamTotals(bid: number, from: string, to: string): Promise<Totals> {
  return (await db
    .prepare(
      `SELECT COALESCE(SUM(spend), 0)::float8 AS spend, COALESCE(SUM(shop_gross_revenue), 0)::float8 AS gmv,
              COALESCE(SUM(shop_purchases), 0)::float8 AS orders
         FROM tiktok_ttam_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date`
    )
    .get<Totals>(bid, from, to))!;
}

const sev = { tinggi: 0, sederhana: 1, peluang: 2 } as const;
type Action = {
  severity: keyof typeof sev; kind: string; date: string; subject: string; detail: string; action: string; spend: number;
  /** LIVE-account actions: the TikTok account + the badge shown on its LIVE Sekarang card. */
  acc?: string | null; badge?: string;
};
const rm = (n: number) => `RM${Number(n).toFixed(2)}`;
const STATUS_ACTION: Record<string, { severity: keyof typeof sev; label: string; action: string }> = {
  REJECTED: { severity: "tinggi", label: "Rejected", action: "Video ditolak moderasi TikTok — semak dasar iklan, edit & muat naik semula, atau buat rayuan." },
  UNAVAILABLE: { severity: "tinggi", label: "Unavailable", action: "Video peribadi/dipadam/akaun digantung — keluarkan dan ganti dengan video lain." },
  AUTHORIZATION_NEEDED: { severity: "sederhana", label: "Authorization needed", action: "Minta kod kebenaran video daripada creator supaya video boleh diiklankan." },
  NOT_DELIVERYING: { severity: "sederhana", label: "Not delivering", action: "Video tidak lulus ujian penukaran — ganti hook / buat video baharu." },
};

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  // Pure reads of synced tables: cached per brand sync stamp (lib/brandCache.ts).
  return brandCached(bid, req, () => read(req, bid, t));
}

async function read(req: Request, bid: number, t: TFn): Promise<Response> {
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "";
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!isDate(from) || !isDate(to) || from > to)
    return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  const type = url.searchParams.get("type") === "PRODUCT" ? "PRODUCT" : "LIVE";
  const [pf, pt] = prevRange(from, to);

  const base = await memoBrand(bid, `brandBase|${serverLang()}|${from}|${to}`, () => loadBrandBase(bid, { from, to }));
  if (!base.connection || (base.shop_active && !base.ads_ready)) {
    // No GMV Max data (not linked / no ad account picked yet), TikTok Shop connected: Tindakan from
    // shop data alone; other views are GMV Max only.
    if (base.shop_active && view === "actions")
      return NextResponse.json({ ...base, rows: await shopActions(bid, from, to, t) });
    return NextResponse.json({ ...base, rows: [] });
  }
  const out = (body: Record<string, unknown>) => NextResponse.json({ ...base, ...body });

  switch (view) {
    case "sales": {
      const rows = await db
        .prepare(
          `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS campaigns,
                  SUM(cost)::float8 AS cost, SUM(${netCostSql()})::float8 AS net_cost, COUNT(${netCostSql()})::int AS net_n,
                  SUM(gross_revenue)::float8 AS gmv, SUM(orders)::int AS orders,
                  SUM(live_views)::float8 AS live_views,
                  SUM(CASE WHEN operation_status = 'ENABLE' THEN ${BUDGET} ELSE 0 END)::float8 AS budget
             FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND promotion_type = ? AND stat_date BETWEEN ?::date AND ?::date
            GROUP BY stat_date ORDER BY stat_date DESC`
        )
        .all(bid, type, from, to);
      return out({ rows, prev: await campTotals(bid, type, pf, pt) });
    }

    case "campaigns": {
      // Most campaign-days are empty (a campaign listed with no cost / GMV / orders that day: 121 had
      // 11,584 rows in Dec with 16 non-empty). Ordered by date alone, recent empty days filled the cap
      // and cut older days that had spend, so the KPIs (summed from these rows) came out short.
      // Non-empty rows first: every row the page adds up is in the list (max 1,774 per brand all-time).
      const full = "(COALESCE(d.cost, 0) > 0 OR COALESCE(d.gross_revenue, 0) > 0 OR COALESCE(d.orders, 0) > 0)";
      const rows = await db
        .prepare(
          `WITH ${ADV}
           SELECT to_char(d.stat_date, 'YYYY-MM-DD') AS date, d.advertiser_id,
                  COALESCE(adv.advertiser_name, d.advertiser_id) AS advertiser_name,
                  d.campaign_id, d.campaign_name, d.operation_status, d.tt_account_name, d.bid_type,
                  d.roas_bid::float8 AS roas_bid, ${BUDGET}::float8 AS budget,
                  d.cost::float8 AS cost, ${netCostSql("d.")}::float8 AS net_cost, d.gross_revenue::float8 AS gmv,
                  d.orders, d.roi::float8 AS roi, d.live_views::float8 AS live_views
             FROM tiktok_gmv_campaign_daily d LEFT JOIN adv USING (advertiser_id)
            WHERE d.brand_user_id = ? AND d.promotion_type = ? AND d.stat_date BETWEEN ?::date AND ?::date
            ORDER BY ${full} DESC, d.stat_date DESC, d.cost DESC NULLS LAST, d.campaign_id, d.advertiser_id
            LIMIT ${CAMP_ROW_CAP}`
        )
        .all(bid, bid, type, from, to);
      // The page's totals, counts and % change come from here (all rows of the range), never from the
      // list. "_all" = with the empty rows, for the "show empty" toggle (views / campaigns can differ).
      const totals = await db
        .prepare(
          `SELECT COALESCE(SUM(d.cost), 0)::float8 AS spend, COALESCE(SUM(d.gross_revenue), 0)::float8 AS gmv,
                  COALESCE(SUM(d.orders), 0)::int AS orders,
                  COALESCE(SUM(d.live_views) FILTER (WHERE ${full}), 0)::float8 AS views,
                  COALESCE(SUM(d.live_views), 0)::float8 AS views_all,
                  COUNT(DISTINCT d.campaign_id) FILTER (WHERE ${full})::int AS campaigns,
                  COUNT(DISTINCT d.campaign_id)::int AS campaigns_all,
                  COUNT(*) FILTER (WHERE ${full})::int AS rows_full, COUNT(*)::int AS rows_all
             FROM tiktok_gmv_campaign_daily d
            WHERE d.brand_user_id = ? AND d.promotion_type = ? AND d.stat_date BETWEEN ?::date AND ?::date`
        )
        .get<CampListTotals>(bid, type, from, to);
      if (totals) for (const k of ["spend", "gmv", "views", "views_all"] as const) totals[k] = r2(totals[k]);
      return out({ rows, totals, cap: CAMP_ROW_CAP, prev: await campTotals(bid, type, pf, pt) });
    }

    case "card": {
      const q = (f: string, t: string) =>
        db.prepare(
          `WITH ${CN}, ${PN}
           SELECT to_char(c.stat_date, 'YYYY-MM-DD') AS date, c.campaign_id, cn.campaign_name,
                  c.item_group_id, pn.product_name, c.cost::float8 AS cost, c.orders,
                  c.gross_revenue::float8 AS gmv, c.roi::float8 AS roi, COUNT(*) OVER ()::int AS t_rows
             FROM tiktok_gmv_creative_daily c
             LEFT JOIN cn USING (campaign_id) LEFT JOIN pn USING (item_group_id)
            WHERE c.brand_user_id = ? AND c.item_id = '-1' AND c.stat_date BETWEEN ?::date AND ?::date
            ORDER BY c.stat_date DESC, c.cost DESC NULLS LAST, c.campaign_id, c.item_group_id LIMIT ${CARD_ROW_CAP}`
        ).all<{ cost: number; gmv: number; orders: number }>(bid, bid, bid, f, t);
      const rows = guardRows(await q(from, to));
      // The previous period is summed in SQL over all its product-card rows, never from the capped list.
      const prev = await db
        .prepare(
          `SELECT COALESCE(SUM(cost), 0)::float8 AS spend, COALESCE(SUM(gross_revenue), 0)::float8 AS gmv,
                  COALESCE(SUM(orders), 0)::int AS orders
             FROM tiktok_gmv_creative_daily
            WHERE brand_user_id = ? AND item_id = '-1' AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<Totals>(bid, pf, pt);
      return out({ ...rows, cap: CARD_ROW_CAP, prev: prev ?? { spend: 0, gmv: 0, orders: 0 } });
    }

    case "ttam": {
      const rows = await db
        .prepare(
          `WITH ${ADV}
           SELECT to_char(t.stat_date, 'YYYY-MM-DD') AS date, t.advertiser_id,
                  COALESCE(adv.advertiser_name, t.advertiser_id) AS advertiser_name,
                  t.spend::float8 AS spend, t.shop_gross_revenue::float8 AS gmv, t.shop_purchases::float8 AS purchases
             FROM tiktok_ttam_daily t LEFT JOIN adv USING (advertiser_id)
            WHERE t.brand_user_id = ? AND t.stat_date BETWEEN ?::date AND ?::date
            ORDER BY t.stat_date DESC, t.spend DESC`
        )
        .all(bid, bid, from, to);
      return out({ rows, prev: await ttamTotals(bid, pf, pt) });
    }

    case "overall": {
      const rows = await db
        .prepare(
          `WITH c AS (
             SELECT stat_date,
                    SUM(cost) FILTER (WHERE promotion_type = 'LIVE') AS live_cost,
                    SUM(gross_revenue) FILTER (WHERE promotion_type = 'LIVE') AS live_gmv,
                    SUM(orders) FILTER (WHERE promotion_type = 'LIVE') AS live_orders,
                    SUM(cost) FILTER (WHERE promotion_type = 'PRODUCT') AS prod_cost,
                    SUM(gross_revenue) FILTER (WHERE promotion_type = 'PRODUCT') AS prod_gmv,
                    SUM(orders) FILTER (WHERE promotion_type = 'PRODUCT') AS prod_orders
               FROM tiktok_gmv_campaign_daily
              WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY stat_date),
           t AS (
             SELECT stat_date, SUM(spend) AS ttam_cost, SUM(shop_gross_revenue) AS ttam_gmv, SUM(shop_purchases) AS ttam_orders
               FROM tiktok_ttam_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY stat_date)
           SELECT to_char(COALESCE(c.stat_date, t.stat_date), 'YYYY-MM-DD') AS date,
                  COALESCE(c.live_cost, 0)::float8 AS live_cost, COALESCE(c.live_gmv, 0)::float8 AS live_gmv,
                  COALESCE(c.live_orders, 0)::int AS live_orders,
                  COALESCE(c.prod_cost, 0)::float8 AS prod_cost, COALESCE(c.prod_gmv, 0)::float8 AS prod_gmv,
                  COALESCE(c.prod_orders, 0)::int AS prod_orders,
                  COALESCE(t.ttam_cost, 0)::float8 AS ttam_cost, COALESCE(t.ttam_gmv, 0)::float8 AS ttam_gmv,
                  COALESCE(t.ttam_orders, 0)::float8 AS ttam_orders
             FROM c FULL JOIN t ON t.stat_date = c.stat_date
            ORDER BY 1 DESC`
        )
        .all(bid, from, to, bid, from, to);
      const [l, p, t] = [await campTotals(bid, "LIVE", pf, pt), await campTotals(bid, "PRODUCT", pf, pt), await ttamTotals(bid, pf, pt)];
      return out({
        rows,
        prev: { spend: l.spend + p.spend + t.spend, gmv: l.gmv + p.gmv + t.gmv, orders: l.orders + p.orders + t.orders },
      });
    }

    case "gmvshop": {
      // GMV Max (attributed to ads) and Shop Analytics (every sale) count a sale differently, so the
      // two are shown side by side and NEVER added together. The product report only covers Product
      // GMV Max campaigns (LIVE campaigns are not split per product).
      const products = await db
        .prepare(
          `WITH ${PN},
           g AS (
             SELECT item_group_id, SUM(cost) AS cost, SUM(gross_revenue) AS gmv, SUM(orders) AS orders
               FROM tiktok_gmv_product_daily
              WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY item_group_id),
           shop AS (SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1),
           s AS (
             SELECT product_id, SUM(gmv) AS gmv, SUM(orders) AS orders,
                    (array_agg(title ORDER BY stat_date DESC))[1] AS title,
                    (array_agg(image_url ORDER BY stat_date DESC))[1] AS image_url
               FROM tiktok_shop_product_daily
              WHERE brand_user_id = ? AND shop_id = (SELECT shop_id FROM shop)
                AND stat_date BETWEEN ?::date AND ?::date GROUP BY product_id)
           SELECT g.item_group_id AS product_id, COALESCE(pn.product_name, s.title) AS name,
                  COALESCE(pn.product_image_url, s.image_url) AS image_url,
                  g.cost::float8 AS spend, g.gmv::float8 AS gmv_max, g.orders::int AS max_orders,
                  s.gmv::float8 AS shop_gmv, s.orders::int AS shop_orders,
                  COUNT(*) OVER ()::int AS t_products, COALESCE(SUM(g.cost) OVER (), 0)::float8 AS t_spend,
                  COALESCE(SUM(g.gmv) OVER (), 0)::float8 AS t_gmv_max, COALESCE(SUM(g.orders) OVER (), 0)::int AS t_max_orders,
                  (SUM(s.gmv) OVER ())::float8 AS t_shop_gmv, (SUM(s.orders) OVER ())::int AS t_shop_orders
             FROM g LEFT JOIN pn USING (item_group_id) LEFT JOIN s ON s.product_id = g.item_group_id
            WHERE g.cost > 0 OR g.gmv > 0
            ORDER BY COALESCE(g.gmv, 0) DESC, COALESCE(g.cost, 0) DESC, g.item_group_id LIMIT ${GS_LIST_CAP}`
        )
        .all<Record<string, unknown>>(bid, bid, from, to, bid, bid, from, to);
      // Totals are window sums over EVERY product of the range, taken before the LIMIT (127 had 279 products
      // in Dec, so the old page summed only the top 200). Shop figures stay null when no shop is linked.
      const g0 = products[0] ?? {};
      const gNum = (k: string) => (g0[k] == null ? null : Math.round(Number(g0[k]) * 100) / 100);
      const totals: GsTotals = {
        products: gNum("t_products") ?? 0, spend: gNum("t_spend") ?? 0, gmv_max: gNum("t_gmv_max") ?? 0,
        max_orders: gNum("t_max_orders") ?? 0, shop_gmv: gNum("t_shop_gmv"), shop_orders: gNum("t_shop_orders"),
      };
      const list = products.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("t_"))));
      const shop = await db
        .prepare(
          `SELECT s.shop_id IS NOT NULL AS linked,
                  (SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') FROM tiktok_shop_product_daily d
                    WHERE d.brand_user_id = ? AND d.shop_id = s.shop_id AND d.stat_date BETWEEN ?::date AND ?::date) AS data_to
             FROM (SELECT (SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1) AS shop_id) s`
        )
        .get<{ linked: boolean; data_to: string | null }>(bid, from, to, bid);
      // ROI well above target usually means the 1-day attribution also caught organic / affiliate
      // sales. Small spend is left out (one order on RM5 gives a meaningless ROI).
      const flags = await db
        .prepare(
          `WITH ${CN},
           c AS (
             SELECT campaign_id, MAX(promotion_type) AS type, SUM(cost) AS cost, SUM(gross_revenue) AS gmv
               FROM tiktok_gmv_campaign_daily
              WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY campaign_id)
           SELECT c.campaign_id, cn.campaign_name, cn.tt_account_name, c.type,
                  c.cost::float8 AS spend, c.gmv::float8 AS gmv, (c.gmv / c.cost)::float8 AS roi,
                  cn.roas_bid::float8 AS target
             FROM c JOIN cn USING (campaign_id)
            WHERE c.cost >= ? AND cn.roas_bid > 0 AND c.gmv / c.cost > cn.roas_bid * 1.2
            ORDER BY c.gmv / c.cost / cn.roas_bid DESC, c.campaign_id LIMIT 20`
        )
        .all(bid, bid, from, to, FLAG_MIN_SPEND);
      return out({
        products: list, totals, cap: GS_LIST_CAP, flags, shop_linked: !!shop?.linked, shop_to: shop?.data_to ?? null,
        flag_min_spend: FLAG_MIN_SPEND,
      });
    }

    case "hourly": {
      const rows = await db
        .prepare(
          `WITH ${CN}
           SELECT to_char(h.stat_hour, 'YYYY-MM-DD"T"HH24:MI:SS') AS hour, h.campaign_id, cn.campaign_name,
                  cn.tt_account_name, h.cost::float8 AS cost, h.gross_revenue::float8 AS gmv, h.orders,
                  h.live_views::float8 AS views, COUNT(*) OVER ()::int AS t_rows
             FROM tiktok_live_hourly h LEFT JOIN cn USING (campaign_id)
            WHERE h.brand_user_id = ? AND h.stat_hour >= ?::date AND h.stat_hour < (?::date + 1)
            ORDER BY h.stat_hour DESC, h.cost DESC NULLS LAST, h.campaign_id LIMIT ${HOURLY_ROW_CAP}`
        )
        .all<Record<string, unknown>>(bid, bid, from, to);
      const prev = await db
        .prepare(
          `SELECT COALESCE(SUM(cost), 0)::float8 AS spend, COALESCE(SUM(gross_revenue), 0)::float8 AS gmv,
                  COALESCE(SUM(orders), 0)::int AS orders
             FROM tiktok_live_hourly WHERE brand_user_id = ? AND stat_hour >= ?::date AND stat_hour < (?::date + 1)`
        )
        .get(bid, pf, pt);
      return out({ ...guardRows(rows), cap: HOURLY_ROW_CAP, prev });
    }

    case "products": {
      const products = await db
        .prepare(
          `WITH ${PN}
           SELECT p.item_group_id, pn.product_name, pn.product_image_url, pn.product_status,
                  COUNT(DISTINCT p.campaign_id)::int AS campaigns,
                  SUM(p.cost)::float8 AS cost, SUM(p.gross_revenue)::float8 AS gmv, SUM(p.orders)::int AS orders
             FROM tiktok_gmv_product_daily p LEFT JOIN pn USING (item_group_id)
            WHERE p.brand_user_id = ? AND p.stat_date BETWEEN ?::date AND ?::date
            GROUP BY p.item_group_id, pn.product_name, pn.product_image_url, pn.product_status
            ORDER BY SUM(p.gross_revenue) DESC`
        )
        .all(bid, bid, from, to);
      // Creative rows: daily, or whole months + daily (data diet step 4, lib/creativeSource.ts).
      const cplan = await creativePlan(bid, !!base.connection.demo, from, to);
      const cx = creativeCte("cx", cplan, bid);
      // A brand can have tens of thousands of creatives in a range (120: 94,467 in 1-21 Dec), so the list
      // is capped: the best CREATIVE_LIST_CAP by GMV, plus the CREATIVE_LIST_CAP "Lemah" ones with the most
      // spend (the weak-only view). Totals, the creative count and the "Lemah" count are over ALL creatives,
      // never sums of the list. Aggregate once (g), take top-N without a full sort, and look up names /
      // status / covers only for the rows returned.
      const ORD = "COALESCE(gmv, 0) DESC, COALESCE(cost, 0) DESC, campaign_id, item_group_id, item_id";
      const WORD = "COALESCE(cost, 0) DESC, COALESCE(gmv, 0) DESC, campaign_id, item_group_id, item_id";
      const rowsOut = await db
        .prepare(
          `WITH ${CN}, ${PN}, ${cx.sql},
           g AS MATERIALIZED (
             SELECT c.campaign_id, c.item_group_id, c.item_id, MAX(c.advertiser_id) AS advertiser_id,
                    SUM(c.cost) AS cost, SUM(c.gross_revenue) AS gmv, SUM(c.orders) AS orders,
                    SUM(c.product_impressions) AS impressions, SUM(c.product_clicks) AS clicks
               FROM cx c WHERE c.item_id <> '-1'
              GROUP BY c.campaign_id, c.item_group_id, c.item_id),
           top AS (SELECT * FROM g ORDER BY ${ORD} LIMIT ?),
           best AS (SELECT * FROM top WHERE COALESCE(gmv, 0) > 0 ORDER BY ${ORD} LIMIT ?),
           wk AS (
             SELECT g.* FROM g
              WHERE COALESCE(g.cost, 0) >= ? AND COALESCE(g.gmv, 0) < g.cost
                AND NOT EXISTS (SELECT 1 FROM best b WHERE b.campaign_id = g.campaign_id
                                   AND b.item_group_id = g.item_group_id AND b.item_id = g.item_id)),
           wtop AS (SELECT * FROM wk ORDER BY ${WORD} LIMIT ?),
           tot AS (SELECT COUNT(*) AS n, SUM(cost) AS cost, SUM(gmv) AS gmv, SUM(orders) AS orders FROM g),
           wtot AS (SELECT COUNT(*) AS n, SUM(cost) AS cost, SUM(gmv) AS gmv, SUM(orders) AS orders FROM wk),
           pick AS (
             SELECT 'top'::text AS list, ROW_NUMBER() OVER (ORDER BY ${ORD}) AS pos, top.* FROM top
             UNION ALL
             SELECT 'weak'::text, ROW_NUMBER() OVER (ORDER BY ${WORD}), wtop.* FROM wtop)
           SELECT p.list, p.pos::int AS pos, p.campaign_id, cn.campaign_name, p.item_group_id, pn.product_name, p.item_id,
                  a.title, a.tt_account_name, a.authorization_type, a.delivery_status, vc.url AS thumb,
                  p.cost::float8 AS cost, p.gmv::float8 AS gmv, p.orders::int AS orders,
                  p.impressions::float8 AS impressions, p.clicks::float8 AS clicks,
                  tot.n::int AS t_n, COALESCE(tot.cost, 0)::float8 AS t_cost, COALESCE(tot.gmv, 0)::float8 AS t_gmv,
                  COALESCE(tot.orders, 0)::int AS t_orders, wtot.n::int AS t_weak, COALESCE(wtot.cost, 0)::float8 AS t_weak_cost,
                  COALESCE(wtot.gmv, 0)::float8 AS t_weak_gmv, COALESCE(wtot.orders, 0)::int AS t_weak_orders
             FROM pick p CROSS JOIN tot CROSS JOIN wtot
             LEFT JOIN tiktok_gmv_creatives a ON a.brand_user_id = ? AND a.advertiser_id = p.advertiser_id
                  AND a.campaign_id = p.campaign_id AND a.item_group_id = p.item_group_id AND a.item_id = p.item_id
             LEFT JOIN cn ON cn.campaign_id = p.campaign_id LEFT JOIN pn ON pn.item_group_id = p.item_group_id
             LEFT JOIN tiktok_video_covers vc ON vc.video_id = p.item_id
            ORDER BY p.list, p.pos`
        )
        .all<CreativeOut>(bid, bid, ...cx.params, CREATIVE_LIST_CAP, PERF.best.creative, PERF.weakMinSpend.creative, CREATIVE_LIST_CAP, bid);
      const t0 = rowsOut[0];
      const creative_totals = {
        creatives: t0?.t_n ?? 0, spend: r2(t0?.t_cost ?? 0), gmv: r2(t0?.t_gmv ?? 0), orders: t0?.t_orders ?? 0,
        weak: t0?.t_weak ?? 0, weak_spend: r2(t0?.t_weak_cost ?? 0), weak_gmv: r2(t0?.t_weak_gmv ?? 0), weak_orders: t0?.t_weak_orders ?? 0,
      };
      const strip = (r: CreativeOut) => ({
        campaign_id: r.campaign_id, campaign_name: r.campaign_name, item_group_id: r.item_group_id, product_name: r.product_name,
        item_id: r.item_id, title: r.title, tt_account_name: r.tt_account_name, authorization_type: r.authorization_type,
        delivery_status: r.delivery_status, thumb: r.thumb, cost: r.cost, gmv: r.gmv, orders: r.orders,
        impressions: r.impressions, clicks: r.clicks,
      });
      const creatives = rowsOut.filter((r) => r.list === "top").map(strip);
      const weak_creatives = rowsOut.filter((r) => r.list === "weak").map(strip);
      return out({ products, creatives, weak_creatives, creative_totals, creative_cap: CREATIVE_LIST_CAP, creative_range: planNote(cplan) });
    }

    case "quality": {
      // One creative set for the whole tab: when the range has daily status snapshots, the cards
      // and product table use exactly the snapshotted creatives at their LATEST status in the
      // range (so a 1-day range reconciles with that day's snapshot row by row). Ranges from
      // before snapshots began fall back to creatives seen in the range at their current status.
      const rows = await db
        .prepare(
          `WITH ${CN}, ${PN},
           snap AS (
             SELECT DISTINCT ON (advertiser_id, campaign_id, item_group_id, item_id)
                    advertiser_id, campaign_id, item_group_id, item_id, delivery_status, snap_date
               FROM tiktok_gmv_creative_status_daily
              WHERE brand_user_id = ? AND snap_date BETWEEN ?::date AND ?::date AND item_id <> ''
              ORDER BY advertiser_id, campaign_id, item_group_id, item_id, snap_date DESC),
           has AS (SELECT EXISTS (SELECT 1 FROM snap) AS has_snap)
           SELECT a.campaign_id, cn.campaign_name, a.item_group_id, pn.product_name, a.item_id, a.title,
                  a.tt_account_name, a.authorization_type, a.shop_content_type,
                  COALESCE(s.delivery_status, a.delivery_status) AS delivery_status,
                  to_char(a.last_seen_date, 'YYYY-MM-DD') AS last_seen,
                  to_char(s.snap_date, 'YYYY-MM-DD') AS status_date,
                  to_char(a.synced_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS synced_at,
                  vc.url AS thumb
             FROM tiktok_gmv_creatives a
             LEFT JOIN snap s ON s.advertiser_id = a.advertiser_id AND s.campaign_id = a.campaign_id
                  AND s.item_group_id = a.item_group_id AND s.item_id = a.item_id
             LEFT JOIN cn ON cn.campaign_id = a.campaign_id LEFT JOIN pn ON pn.item_group_id = a.item_group_id
             LEFT JOIN tiktok_video_covers vc ON vc.video_id = a.item_id
            WHERE a.brand_user_id = ? AND a.item_id <> ''
              AND CASE WHEN (SELECT has_snap FROM has) THEN s.item_id IS NOT NULL
                       ELSE a.last_seen_date BETWEEN ?::date AND ?::date END
            ORDER BY pn.product_name, 10`
        )
        .all(bid, bid, bid, from, to, bid, from, to);
      // Per day × product status counts from the daily snapshot (status is current-state in the
      // API, so history only exists from the first snapshot on).
      const daily = await db
        .prepare(
          `WITH ${PN}
           SELECT to_char(s.snap_date, 'YYYY-MM-DD') AS date, s.item_group_id, pn.product_name, s.delivery_status,
                  COUNT(*)::int AS n
             FROM tiktok_gmv_creative_status_daily s LEFT JOIN pn ON pn.item_group_id = s.item_group_id
            WHERE s.brand_user_id = ? AND s.snap_date BETWEEN ?::date AND ?::date AND s.item_id <> ''
            GROUP BY 1, 2, 3, 4 ORDER BY 1 DESC, 3`
        )
        .all(bid, bid, from, to);
      // Coverage: (campaign, product) pairs that spent in the range, and how many were checked today (MYT).
      const coverage = await db
        .prepare(
          `WITH p AS (
             SELECT DISTINCT advertiser_id, campaign_id, item_group_id FROM tiktok_gmv_product_daily
              WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date AND (cost > 0 OR gross_revenue > 0))
           SELECT COUNT(*)::int AS pairs,
                  COUNT(*) FILTER (WHERE EXISTS (
                    SELECT 1 FROM tiktok_gmv_creative_status_daily s
                     WHERE s.brand_user_id = ? AND s.advertiser_id = p.advertiser_id AND s.campaign_id = p.campaign_id
                       AND s.item_group_id = p.item_group_id AND s.snap_date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)
                    OR EXISTS (
                    SELECT 1 FROM tiktok_gmv_creatives a
                     WHERE a.brand_user_id = ? AND a.advertiser_id = p.advertiser_id AND a.campaign_id = p.campaign_id
                       AND a.item_group_id = p.item_group_id AND a.item_id = ''
                       AND (a.synced_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date))::int AS checked_today,
                  (SELECT to_char(MIN(snap_date), 'YYYY-MM-DD') FROM tiktok_gmv_creative_status_daily WHERE brand_user_id = ?) AS since
             FROM p`
        )
        .get(bid, from, to, bid, bid, bid);
      return out({ rows, daily, coverage });
    }

    case "creators": {
      const daily = await db
        .prepare(
          `SELECT to_char(c.stat_date, 'YYYY-MM-DD') AS date,
                  COUNT(DISTINCT a.tt_account_name)::int AS creators,
                  COUNT(DISTINCT a.tt_account_name) FILTER (WHERE a.authorization_type = 'AFFILIATE')::int AS affiliates,
                  COUNT(DISTINCT a.tt_account_name) FILTER (WHERE a.authorization_type = 'TTS_TT')::int AS official,
                  COUNT(DISTINCT a.tt_account_name) FILTER (WHERE a.authorization_type NOT IN ('AFFILIATE', 'TTS_TT'))::int AS others,
                  COUNT(DISTINCT c.item_id)::int AS videos,
                  COUNT(DISTINCT c.item_id) FILTER (WHERE a.tt_account_name IS NULL)::int AS unmapped,
                  SUM(c.cost)::float8 AS cost, SUM(c.gross_revenue)::float8 AS gmv, SUM(c.orders)::int AS orders
             FROM tiktok_gmv_creative_daily c
             LEFT JOIN tiktok_gmv_creatives a ON a.brand_user_id = c.brand_user_id AND a.advertiser_id = c.advertiser_id
                  AND a.campaign_id = c.campaign_id AND a.item_group_id = c.item_group_id AND a.item_id = c.item_id
            WHERE c.brand_user_id = ? AND c.item_id <> '-1' AND c.cost > 0 AND c.stat_date BETWEEN ?::date AND ?::date
            GROUP BY c.stat_date ORDER BY c.stat_date DESC`
        )
        .all(bid, from, to);
      // Per-account list: daily, or whole months + daily (lib/creativeSource.ts). Rows with cost > 0 only; the
      // _pos sums and day masks keep "cost > 0" and the distinct days exact for whole months.
      const cplan = await creativePlan(bid, !!base.connection.demo, from, to);
      const cx = creativeCte("cx", cplan, bid);
      const creators = await db
        .prepare(
          `WITH ${cx.sql},
           r AS (
             SELECT COALESCE(a.tt_account_name, '') AS acc, a.authorization_type, c.item_id, c.month, c.day_mask_pos,
                    c.cost_pos, c.gross_pos, c.orders_pos
               FROM cx c
               LEFT JOIN tiktok_gmv_creatives a ON a.brand_user_id = c.brand_user_id AND a.advertiser_id = c.advertiser_id
                  AND a.campaign_id = c.campaign_id AND a.item_group_id = c.item_group_id AND a.item_id = c.item_id
              WHERE c.item_id <> '-1' AND c.cost_pos > 0),
           dm AS (SELECT acc, month, bit_or(day_mask_pos) AS mask FROM r GROUP BY acc, month),
           dd AS (SELECT acc, SUM(length(replace((mask::bit(32))::text, '0', ''))) AS days FROM dm GROUP BY acc)
           SELECT r.acc AS tt_account_name, MAX(r.authorization_type) AS authorization_type,
                  COUNT(DISTINCT r.item_id)::int AS videos, MAX(dd.days)::int AS days,
                  SUM(r.cost_pos)::float8 AS cost, SUM(r.gross_pos)::float8 AS gmv, SUM(r.orders_pos)::int AS orders
             FROM r JOIN dd USING (acc)
            GROUP BY r.acc ORDER BY SUM(r.gross_pos) DESC`
        )
        .all(...cx.params);

      // "Beg Kuning" — GMV Max authorized posts (identity/get + video/get). For each snapshot day the
      // counts are DISTINCT over every ticked ad account × store (a post is present on day d when
      // first_seen ≤ d ≤ last_seen), so they match the creator list; + GMV Max video GMV that day.
      const postDays = await db
        .prepare(
          `WITH d AS (
             SELECT snap_date, COUNT(*) FILTER (WHERE status = 'error')::int AS errors,
                    COUNT(*) FILTER (WHERE status = 'partial')::int AS partial,
                    COUNT(*) FILTER (WHERE status = 'skipped')::int AS skipped, COUNT(*)::int AS stores,
                    MAX(error) FILTER (WHERE status IN ('error', 'partial')) AS error,
                    MAX(identities)::int AS identities
               FROM tiktok_gmv_post_daily
              WHERE brand_user_id = ? AND snap_date BETWEEN ?::date AND ?::date GROUP BY snap_date),
           aff AS (
             SELECT DISTINCT lower(tt_account_name) AS a FROM tiktok_gmv_creatives
              WHERE brand_user_id = ? AND authorization_type = 'AFFILIATE' AND tt_account_name IS NOT NULL),
           -- Affiliate splits need creative metadata (authorization type); without any, they are unknown, not 0.
           meta AS (SELECT EXISTS (SELECT 1 FROM tiktok_gmv_creatives WHERE brand_user_id = ? AND item_id NOT IN ('-1', '')) AS has),
           x AS (
             SELECT d.snap_date, COUNT(DISTINCT p.item_id) AS posts,
                    COUNT(DISTINCT p.item_id) FILTER (WHERE p.spu_count > 0) AS posts_with_links,
                    COUNT(DISTINCT lower(COALESCE(p.user_name, p.identity_id))) AS creators,
                    COUNT(DISTINCT lower(p.user_name)) FILTER (WHERE lower(p.user_name) IN (SELECT a FROM aff)) AS mass,
                    COUNT(DISTINCT p.item_id) FILTER (WHERE lower(p.user_name) IN (SELECT a FROM aff)) AS post_mass,
                    COUNT(p.user_name) AS named
               FROM d JOIN tiktok_gmv_posts p
                 ON p.brand_user_id = ? AND p.first_seen <= d.snap_date AND p.last_seen >= d.snap_date
              GROUP BY d.snap_date),
           -- Video GMV that day: all videos (Post Gross Rev) and affiliate creators' videos (Creator Gross Rev).
           g AS (
             SELECT cd.stat_date, SUM(cd.gross_revenue) AS gmv,
                    SUM(cd.gross_revenue) FILTER (WHERE EXISTS (
                      SELECT 1 FROM tiktok_gmv_creatives c
                       WHERE c.brand_user_id = cd.brand_user_id AND c.item_id = cd.item_id AND c.authorization_type = 'AFFILIATE')) AS creator_gmv
               FROM tiktok_gmv_creative_daily cd
              WHERE cd.brand_user_id = ? AND cd.item_id NOT IN ('-1', '') AND cd.stat_date BETWEEN ?::date AND ?::date GROUP BY cd.stat_date)
           SELECT to_char(d.snap_date, 'YYYY-MM-DD') AS date, COALESCE(x.posts, 0)::int AS posts,
                  COALESCE(x.posts_with_links, 0)::int AS posts_with_links, COALESCE(x.creators, 0)::int AS creators,
                  -- Mass-auth splits need the post's username (Business Center identities have none): else unknown.
                  CASE WHEN COALESCE(x.named, 0) > 0 THEN COALESCE(x.mass, 0) END::int AS mass_auth_creators,
                  CASE WHEN COALESCE(x.named, 0) > 0 THEN COALESCE(x.post_mass, 0) END::int AS post_mass,
                  d.identities, (SELECT has FROM meta) AS has_meta, d.errors, d.partial, d.skipped, d.stores, d.error,
                  COALESCE(g.gmv, 0)::float8 AS gmv, COALESCE(g.creator_gmv, 0)::float8 AS creator_gmv
             FROM d LEFT JOIN x ON x.snap_date = d.snap_date LEFT JOIN g ON g.stat_date = d.snap_date
            ORDER BY d.snap_date DESC`
        )
        .all(bid, from, to, bid, bid, bid, bid, from, to);
      const postCreators = await db
        .prepare(
          `WITH cur AS (
             SELECT * FROM tiktok_gmv_posts
              WHERE brand_user_id = ? AND last_seen = (SELECT MAX(last_seen) FROM tiktok_gmv_posts WHERE brand_user_id = ?)),
           aff AS (
             SELECT DISTINCT lower(tt_account_name) AS a FROM tiktok_gmv_creatives
              WHERE brand_user_id = ? AND authorization_type = 'AFFILIATE' AND tt_account_name IS NOT NULL),
           ${cx.sql},
           g AS (SELECT item_id, SUM(gross_revenue) AS gmv, SUM(cost) AS cost FROM cx GROUP BY item_id)
           SELECT MAX(cur.user_name) AS user_name, MAX(cur.display_name) AS display_name, MAX(cur.identity_id) AS identity_id,
                  string_agg(DISTINCT cur.identity_type, ', ') AS identity_type,
                  COUNT(*)::int AS posts, COUNT(*) FILTER (WHERE cur.spu_count > 0)::int AS posts_with_links,
                  bool_or(lower(cur.user_name) IN (SELECT a FROM aff)) AS mass_auth,
                  COALESCE(SUM(g.gmv), 0)::float8 AS gmv, COALESCE(SUM(g.cost), 0)::float8 AS cost,
                  to_char(MIN(cur.first_seen), 'YYYY-MM-DD') AS first_seen
             FROM cur LEFT JOIN g ON g.item_id = cur.item_id
            GROUP BY lower(COALESCE(cur.user_name, cur.identity_id, ''))
            ORDER BY COUNT(*) DESC`
        )
        .all(bid, bid, bid, ...cx.params);
      const postSnap = await db
        .prepare(
          `SELECT to_char(MAX(snap_date), 'YYYY-MM-DD') AS last, to_char(MIN(snap_date), 'YYYY-MM-DD') AS first
             FROM tiktok_gmv_post_daily WHERE brand_user_id = ?`
        )
        .get(bid);
      return out({
        rows: daily, creators, post_creators: postCreators, post_snap: postSnap, creative_range: planNote(cplan),
        // TikTok's refusal stored with our Malay wrapper ("kumpulan 1: … (kod …)") → viewer's language.
        post_days: postDays.map((r) => ({ ...r, error: serverText(r.error) })),
      });
    }

    case "actions": {
      const actions: Action[] = [];
      // 1) Bakar duit — a LIVE (room) or a Product campaign-day: spend ≥ RM50, GMV 0.
      const burnRooms = await db
        .prepare(
          `SELECT tt_account_name, campaign_name, to_char(launched_at, 'YYYY-MM-DD') AS date,
                  to_char(launched_at, 'HH24:MI') AS start, to_char(ended_at, 'HH24:MI') AS "end",
                  live_status, cost::float8 AS cost, live_views::float8 AS views
             FROM tiktok_live_rooms
            WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)
              AND cost >= 50 AND gross_revenue = 0`
        )
        .all<{ tt_account_name: string | null; campaign_name: string | null; date: string; start: string; end: string | null; live_status: string; cost: number; views: number }>(bid, from, to);
      for (const r of burnRooms)
        actions.push({
          severity: "tinggi", kind: t("Bakar duit (LIVE)"), date: r.date, subject: `@${r.tt_account_name ?? "—"}`,
          acc: r.tt_account_name, badge: "burn",
          detail: `LIVE ${r.start}–${r.live_status === "ONGOING" ? t("sedang berjalan") : r.end ?? "?"} · Spend ${rm(r.cost)} · GMV RM0 · ${Math.round(r.views)} views`,
          action: r.live_status === "ONGOING"
            ? t("LIVE masih berjalan tanpa jualan — semak hos, produk yang dipin & harga sekarang; pertimbang hentikan iklan.")
            : t("Semak rakaman LIVE (hos, produk, harga) sebelum LIVE seterusnya; jangan naikkan bajet akaun ini dulu."),
          spend: r.cost,
        });
      const burnProd = await db
        .prepare(
          `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, campaign_name, campaign_id, cost::float8 AS cost
             FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND promotion_type = 'PRODUCT' AND stat_date BETWEEN ?::date AND ?::date
              AND cost >= 50 AND gross_revenue = 0`
        )
        .all<{ date: string; campaign_name: string | null; campaign_id: string; cost: number }>(bid, from, to);
      for (const r of burnProd)
        actions.push({
          severity: "tinggi", kind: t("Bakar duit (Product)"), date: r.date, subject: r.campaign_name || r.campaign_id,
          detail: `Spend ${rm(r.cost)} · GMV RM0`, action: t("Semak harga, stok & kreatif kempen ini; tukar kreatif lemah sebelum tambah bajet."),
          spend: r.cost,
        });

      // 2) ROI below TikTok target after ≥ RM100; 3) ROI ≥ 1.3× target with ≥ 80% of budget used.
      const camps = await db
        .prepare(
          `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, promotion_type, campaign_id, campaign_name, tt_account_name,
                  roas_bid::float8 AS roas_bid, ${BUDGET}::float8 AS budget, cost::float8 AS cost,
                  gross_revenue::float8 AS gmv, roi::float8 AS roi
             FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date AND roas_bid > 0 AND cost > 0`
        )
        .all<{ date: string; promotion_type: string; campaign_id: string; campaign_name: string | null; tt_account_name: string | null; roas_bid: number; budget: number; cost: number; gmv: number; roi: number }>(bid, from, to);
      const todayMyt = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      for (const c of camps) {
        const roi = c.cost > 0 ? c.gmv / c.cost : 0;
        const liveAcc = c.promotion_type === "LIVE" ? c.tt_account_name : null;
        const subject = liveAcc ? `@${liveAcc}` : c.campaign_name || c.campaign_id;
        if (c.cost >= 100 && c.gmv > 0 && roi < c.roas_bid) {
          actions.push({
            acc: liveAcc, badge: liveAcc ? "low_roas" : undefined,
            severity: "sederhana", kind: t("ROI bawah sasaran ({type})", { type: c.promotion_type === "LIVE" ? "LIVE" : "Product" }), date: c.date, subject,
            detail: t("ROI {roi} vs sasaran {target} · Spend {spend} · GMV {gmv}", {
              roi: roi.toFixed(2), target: c.roas_bid.toFixed(2), spend: rm(c.cost), gmv: rm(c.gmv),
            }),
            action: t("Semak kreatif/hos; turunkan sasaran ROI sedikit atau alihkan bajet ke kempen yang lebih untung."),
            spend: c.cost,
          });
        } else if (c.budget > 0 && roi >= 1.3 * c.roas_bid && c.cost >= 0.8 * c.budget) {
          actions.push({
            acc: liveAcc, badge: liveAcc ? "scale" : undefined,
            severity: "peluang", kind: t("SKALA — naikkan bajet"), date: c.date, subject,
            detail: t("ROI {roi} ≥ 1.3× sasaran {target} · Spend {spend} daripada bajet {budget} ({pct}%)", {
              roi: roi.toFixed(2), target: c.roas_bid.toFixed(2), spend: rm(c.cost), budget: rm(c.budget),
              pct: Math.round((c.cost / c.budget) * 100),
            }),
            action: t("SKALA — naikkan bajet harian ~20–30% selagi ROI kekal atas sasaran."),
            spend: c.cost,
          });
        } else if (liveAcc && c.date === todayMyt && c.budget > 0 && c.cost >= 0.9 * c.budget && roi >= c.roas_bid) {
          // Today only: a LIVE campaign about to run out of daily budget while it still earns its target.
          actions.push({
            acc: liveAcc, badge: "budget",
            severity: "sederhana", kind: t("Bajet hampir habis (LIVE)"), date: c.date, subject,
            detail: t("Spend {spend} daripada bajet {budget} ({pct}%) · ROI {roi} vs sasaran {target}", {
              spend: rm(c.cost), budget: rm(c.budget), pct: Math.round((c.cost / c.budget) * 100), roi: roi.toFixed(2), target: c.roas_bid.toFixed(2),
            }),
            action: t("Naikkan bajet harian kempen LIVE ini supaya iklan tidak berhenti semasa LIVE masih berjalan."),
            spend: c.cost,
          });
        }
      }

      // 4) Creatives TikTok flags as needing a fix.
      const bad = await db
        .prepare(
          `WITH ${PN}
           SELECT a.item_id, a.title, a.tt_account_name, a.delivery_status, pn.product_name,
                  to_char(a.last_seen_date, 'YYYY-MM-DD') AS date
             FROM tiktok_gmv_creatives a LEFT JOIN pn ON pn.item_group_id = a.item_group_id
            WHERE a.brand_user_id = ? AND a.item_id <> ''
              AND a.delivery_status IN ('AUTHORIZATION_NEEDED', 'REJECTED', 'NOT_DELIVERYING', 'UNAVAILABLE')
              AND a.last_seen_date BETWEEN ?::date AND ?::date`
        )
        .all<{ item_id: string; title: string | null; tt_account_name: string | null; delivery_status: string; product_name: string | null; date: string }>(bid, bid, from, to);
      for (const b of bad) {
        const s = STATUS_ACTION[b.delivery_status];
        actions.push({
          severity: s.severity, kind: t("Kreatif: {label}", { label: s.label }), date: b.date,
          subject: b.title || `Video ${b.item_id}`,
          detail: `${b.product_name ?? "—"} · creator @${b.tt_account_name ?? "—"} · ID ${b.item_id}`,
          action: t(s.action), spend: 0,
        });
      }

      // 5) TikTok Shop connected (Phase 2): ad gaps inside a LIVE, and big organic-only LIVEs.
      const lives = await joinedLives(bid, from, to);
      // One "LIVE organik laku" per account (not per LIVE): accounts with no GMV Max LIVE campaign at all.
      const organicAcc = new Map<string, { n: number; gmv: number; views: number; date: string; type: string }>();
      for (const l of lives) {
        if (l.source !== "Organik" || !l.creator_username || !l.reasons.includes("Akaun ini tiada kempen GMV Max LIVE")) continue;
        const a = organicAcc.get(l.creator_username) ?? { n: 0, gmv: 0, views: 0, date: l.date, type: l.account_type };
        a.n += 1; a.gmv += l.gmv; a.views += l.views;
        if (l.date > a.date) a.date = l.date;
        organicAcc.set(l.creator_username, a);
      }
      for (const [acc, a] of organicAcc) {
        if (a.gmv < 300) continue;
        actions.push({
          severity: "peluang", kind: t("LIVE organik laku"), date: a.date, subject: `@${acc}`, acc, badge: "organic",
          detail: t(a.n === 1
            ? "1 LIVE tanpa iklan dalam julat ini · GMV kedai {gmv} · {views} views · akaun {type}"
            : "{n} LIVE tanpa iklan dalam julat ini · GMV kedai {gmv} · {views} views · akaun {type}", {
            n: a.n, gmv: rm(a.gmv), views: Math.round(a.views), type: a.type.replace("_ACCOUNTS", "").toLowerCase(),
          }),
          action: t("Akaun ini menjual tanpa iklan — pertimbang jalankan GMV Max LIVE pada slot LIVE akaun ini untuk skala."),
          spend: 0,
        });
      }
      for (const l of lives) {
        const who = `@${l.creator_username ?? "—"}`;
        const when = `${l.started_at.slice(11, 16)}–${l.ended_at ? l.ended_at.slice(11, 16) : "?"}`;
        if (l.source === "Iklan" && l.gap_hours.length) {
          actions.push({
            severity: "sederhana", kind: t("Jurang iklan (LIVE)"), date: l.date, subject: who, acc: l.creator_username, badge: "gap",
            detail: t("LIVE {when} · iklan GMV Max tiada spend jam {hours} · GMV kedai {gmv} vs GMV iklan {adGmv}", {
              when, hours: l.gap_hours.join(", "), gmv: rm(l.gmv), adGmv: rm(l.ad_gmv),
            }) +
              (l.reasons.length ? ` · ${l.reasons.map((r) => serverText(r) ?? r).join(" · ")}` : ""),
            action: l.reasons.some((r) => r.startsWith("Bajet"))
              ? t("Bajet habis sebelum LIVE tamat — naikkan bajet harian kempen LIVE ini atau mulakan LIVE lebih awal.")
              : l.reasons.some((r) => r.startsWith("Kempen dimatikan"))
                ? t("Kempen dimatikan semasa LIVE masih berjalan — hidupkan semula kempen untuk slot LIVE seterusnya.")
                : t("Iklan berhenti tetapi LIVE masih berjalan — semak jadual & bajet kempen GMV Max untuk akaun ini."),
            spend: l.ad_cost,
          });
        }
      }

      actions.sort((a, b) => sev[a.severity] - sev[b.severity] || b.date.localeCompare(a.date) || b.spend - a.spend);
      return out({ rows: actions, shop_lives: lives.length });
    }

    default:
      return NextResponse.json({ error: t("View tidak sah.") }, { status: 400 });
  }
}
