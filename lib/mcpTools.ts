import db from "@/lib/db";
import { planGmvAction, type GmvAction } from "@/lib/adsGmv";
import { MAX_ADS_ACCOUNTS, loadAdsCampaigns, planAdsAction, type AdsAction } from "@/lib/adsCampaigns";
import { smartAccounts } from "@/lib/adsSmart";
import { listBalances } from "@/lib/adsBalance";
import { writeGate, writeKey } from "@/lib/adsWrite";
import type { McpKey } from "@/lib/mcpTokens";

/**
 * The tools a brand's own AI may call through /api/mcp (lib/mcpTokens.ts keys). Every query is scoped to the
 * key's brand. READ tools use the data already synced into our database (no TikTok call, so an AI cannot
 * burn the brand's API limits) and use the dashboard's own definitions: shop GMV = Seller Center.
 * One READ tool goes to TikTok: list_ads_campaigns (Smart+ / Manual), through the dashboard's own cached reader.
 * PROPOSE tools (key scope "propose") read the campaign fresh, plan the change exactly like the dashboard does
 * and file it in ads_proposals; it reaches TikTok only after the brand clicks "Semak & lulus".
 */

type Json = Record<string, unknown>;
export type ToolDef = {
  name: string; title: string; description: string; inputSchema: Json; propose?: boolean;
  run: (k: McpKey, a: Json) => Promise<unknown>;
};

/** A tool error the AI should read (sent back as isError, not a protocol error). */
export class ToolError extends Error {}

const MYT_TODAY = "(now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date";
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const int = (v: unknown, def: number, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const num = (v: unknown) => (v == null ? null : Math.round(Number(v) * 100) / 100);

/** Window from {from,to} (YYYY-MM-DD, MYT, inclusive) or {days} ending today; max 92 days. */
function windowOf(a: Json, defDays: number): { from: string; to: string } {
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const to = typeof a.to === "string" && ISO.test(a.to) ? a.to : today;
  let from = typeof a.from === "string" && ISO.test(a.from) ? a.from : "";
  if (!from) {
    const days = int(a.days, defDays, 1, 92);
    from = new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  }
  if (from > to) throw new ToolError("'from' must be on or before 'to'.");
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 91 * 86_400_000) throw new ToolError("The window may be at most 92 days.");
  return { from, to };
}

async function demoOf(bid: number): Promise<boolean> {
  const r = await db.prepare("SELECT COALESCE(brand_demo, false) AS d FROM users WHERE id = ?").get<{ d: boolean }>(bid);
  return !!r?.d;
}

const WINDOW_PROPS = {
  from: { type: "string", description: "Start date YYYY-MM-DD (Malaysia time, inclusive). Optional." },
  to: { type: "string", description: "End date YYYY-MM-DD (Malaysia time, inclusive). Default today." },
  days: { type: "integer", minimum: 1, maximum: 92, description: "Days ending on 'to' when 'from' is not given." },
};

/** An optional numeric TikTok id argument (null when not given). */
function idArg(v: unknown, name: string): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (!/^\d{5,25}$/.test(s)) throw new ToolError(`${name} must be the numeric id from a list tool.`);
  return s;
}

/** spend / revenue / ROI / cost per order from a summed row. */
const adMath = (r: Json) => ({
  spend: num(r.spend), revenue: num(r.revenue),
  roi: Number(r.spend) > 0 ? num(Number(r.revenue ?? 0) / Number(r.spend)) : null,
  cost_per_order: Number(r.orders) > 0 ? num(Number(r.spend ?? 0) / Number(r.orders)) : null,
});

/* ── Proposals: shared checks and the one INSERT ───────────────── */

function proposalArgs(a: Json, listTool: string) {
  const adv = String(a.advertiser_id ?? "").trim();
  const cid = String(a.campaign_id ?? "").trim();
  const reason = String(a.reason ?? "").trim().slice(0, 300);
  if (!/^\d{5,25}$/.test(adv) || !/^\d{5,25}$/.test(cid)) throw new ToolError(`advertiser_id and campaign_id must be the numeric ids from ${listTool}.`);
  if (reason.length < 5) throw new ToolError("Give a reason the brand can judge (at least a short sentence).");
  return { adv, cid, reason };
}

/** At most 20 AI proposals waiting per brand, and one per campaign. */
async function proposalRoom(k: McpKey, cid: string) {
  const pending = await db
    .prepare("SELECT COUNT(*)::int AS n FROM ads_proposals WHERE brand_user_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending'")
    .get<{ n: number }>(k.bid);
  if ((pending?.n ?? 0) >= 20) throw new ToolError("20 AI proposals are already waiting for the brand. Wait for decisions before proposing more.");
  const dup = await db
    .prepare("SELECT id FROM ads_proposals WHERE brand_user_id = ? AND object_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending' LIMIT 1")
    .get<{ id: number }>(k.bid, cid);
  if (dup) throw new ToolError(`A proposal for this campaign is already waiting (#${dup.id}). Wait for the brand's decision.`);
}

type PlanLike = { objectName: string | null; before: unknown; after: unknown; warnings: string[]; path: string; body: any };
async function fileProposal(k: McpKey, p: {
  platform: "gmv_max" | "smart_plus"; adv: string; cid: string; level: string | null; action: string; value: Json; reason: string;
  plan: PlanLike; currency: string; where: string;
}) {
  const gate = await writeGate(k.bid, p.platform, writeKey({ platform: p.platform, objectType: "campaign", action: p.action, path: p.plan.path, body: p.plan.body }));
  const r = await db
    .prepare(
      `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id,
          object_name, level, action, value, before, after, warnings, reason, currency, mcp_token_id)
       VALUES (?, NULL, ?, ?, ?, 'campaign', ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?, ?) RETURNING id`
    )
    .get<{ id: number }>(
      k.bid, `AI · ${k.name}`.slice(0, 80), p.platform, p.adv, p.cid, p.plan.objectName, p.level, p.action, JSON.stringify(p.value),
      JSON.stringify(p.plan.before), JSON.stringify(p.plan.after), JSON.stringify(p.plan.warnings), p.reason, p.currency, k.id
    );
  return {
    proposal_id: Number(r?.id), status: "pending", campaign: p.plan.objectName, before: p.plan.before, after: p.plan.after, warnings: p.plan.warnings,
    currency: p.currency,
    next: `Waiting for the brand: they review the live campaign in ${p.where} and click approve or reject. Check list_my_proposals later.`,
    ...(gate.allowed ? {} : { note: `Even when approved it will not run until this is cleared: ${gate.reason}` }),
  };
}

export const TOOLS: ToolDef[] = [
  {
    name: "brand_summary",
    title: "Brand summary",
    description:
      "Totals for the brand over a date window: TikTok Shop GMV and orders as in Seller Center (with LIVE / video / product-card split), " +
      "visitors, and GMV Max ad spend, attributed revenue and ROI per currency. Money is in the shop's local currency (MYR unless stated).",
    inputSchema: { type: "object", properties: WINDOW_PROPS, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const shop = await db
        .prepare(
          `SELECT MAX(currency) AS currency, SUM(gmv) AS gmv, SUM(orders)::int AS orders, SUM(items_sold)::int AS items_sold,
                  SUM(live_gmv) AS live_gmv, SUM(video_gmv) AS video_gmv, SUM(card_gmv) AS product_card_gmv,
                  SUM(visitors)::int AS visitors, MAX(stat_date)::text AS latest_day
             FROM tiktok_shop_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<Json>(k.bid, demo, w.from, w.to);
      const ads = await db
        .prepare(
          `SELECT COALESCE(currency, 'MYR') AS currency, promotion_type, SUM(cost) AS spend, SUM(gross_revenue) AS revenue, SUM(orders)::int AS orders
             FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
            GROUP BY 1, 2 HAVING SUM(cost) > 0 OR SUM(gross_revenue) > 0 ORDER BY 1, 2`
        )
        .all<{ currency: string; promotion_type: string; spend: number; revenue: number; orders: number }>(k.bid, demo, w.from, w.to);
      return {
        window: w, demo,
        shop_seller_center: {
          currency: shop?.currency ?? "MYR", gmv: num(shop?.gmv), orders: shop?.orders ?? 0, items_sold: shop?.items_sold ?? 0,
          live_gmv: num(shop?.live_gmv), video_gmv: num(shop?.video_gmv), product_card_gmv: num(shop?.product_card_gmv),
          visitors: shop?.visitors ?? 0, latest_day_with_data: shop?.latest_day ?? null,
        },
        gmv_max_ads: ads.map((r) => ({
          currency: r.currency, type: r.promotion_type, spend: num(r.spend), attributed_revenue: num(r.revenue), orders: r.orders,
          roi: Number(r.spend) > 0 ? Math.round((Number(r.revenue) / Number(r.spend)) * 100) / 100 : null,
        })),
        notes: "Shop GMV follows Seller Center (after discounts). GMV Max revenue is what TikTok attributes to ads (before discounts), so it can be higher.",
      };
    },
  },
  {
    name: "daily_trend",
    title: "Daily trend",
    description: "One row per day: Seller Center GMV, orders, visitors, and GMV Max spend and attributed revenue (all currencies summed as-is; use brand_summary for per-currency).",
    inputSchema: { type: "object", properties: WINDOW_PROPS, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 30);
      const demo = await demoOf(k.bid);
      const rows = await db
        .prepare(
          `WITH d AS (SELECT generate_series(?::date, ?::date, interval '1 day')::date AS day)
           SELECT d.day::text AS day,
                  (SELECT SUM(gmv) FROM tiktok_shop_daily s WHERE s.brand_user_id = ? AND s.demo = ? AND s.stat_date = d.day) AS gmv,
                  (SELECT SUM(orders)::int FROM tiktok_shop_daily s WHERE s.brand_user_id = ? AND s.demo = ? AND s.stat_date = d.day) AS orders,
                  (SELECT SUM(visitors)::int FROM tiktok_shop_daily s WHERE s.brand_user_id = ? AND s.demo = ? AND s.stat_date = d.day) AS visitors,
                  (SELECT SUM(cost) FROM tiktok_gmv_campaign_daily g WHERE g.brand_user_id = ? AND g.demo = ? AND g.stat_date = d.day) AS ad_spend,
                  (SELECT SUM(gross_revenue) FROM tiktok_gmv_campaign_daily g WHERE g.brand_user_id = ? AND g.demo = ? AND g.stat_date = d.day) AS ad_revenue
             FROM d ORDER BY d.day`
        )
        .all<Json>(w.from, w.to, k.bid, demo, k.bid, demo, k.bid, demo, k.bid, demo, k.bid, demo);
      return { window: w, days: rows.map((r) => ({ ...r, gmv: num(r.gmv), ad_spend: num(r.ad_spend), ad_revenue: num(r.ad_revenue) })) };
    },
  },
  {
    name: "live_now",
    title: "LIVE now",
    description: "The brand's TikTok LIVE sessions happening now (Seller Center), with GMV so far, viewers and orders, plus GMV Max LIVE rooms currently on air with ad spend.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (k) => {
      const demo = await demoOf(k.bid);
      const lives = await db
        .prepare(
          `SELECT creator_username AS account, account_type, title, to_char(started_at, 'YYYY-MM-DD HH24:MI') AS started,
                  gmv, orders::int AS orders, viewers::int AS viewers, pcu::int AS peak_viewers, new_followers::int AS new_followers
             FROM tiktok_shop_lives WHERE brand_user_id = ? AND demo = ? AND ended_at IS NULL AND stat_date >= ${MYT_TODAY} - 1
            ORDER BY started_at DESC LIMIT 30`
        )
        .all<Json>(k.bid, demo);
      const rooms = await db
        .prepare(
          `SELECT tt_account_name AS account, campaign_name, to_char(launched_at, 'YYYY-MM-DD HH24:MI') AS started, cost AS ad_spend,
                  gross_revenue AS attributed_revenue, orders::int AS orders, COALESCE(currency, 'MYR') AS currency
             FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo = ? AND ended_at IS NULL AND synced_at > now() - interval '45 minutes'
            ORDER BY launched_at DESC LIMIT 30`
        )
        .all<Json>(k.bid, demo);
      return {
        time_zone: "Asia/Kuala_Lumpur",
        lives: lives.map((r) => ({ ...r, gmv: num(r.gmv) })),
        gmv_max_rooms: rooms.map((r) => ({ ...r, ad_spend: num(r.ad_spend), attributed_revenue: num(r.attributed_revenue) })),
      };
    },
  },
  {
    name: "list_lives",
    title: "LIVE sessions",
    description: "Past and current LIVE sessions in a window (Seller Center data): account, start/end, GMV, orders, viewers, peak viewers, average watch seconds, new followers. Newest first.",
    inputSchema: {
      type: "object",
      properties: { ...WINDOW_PROPS, account: { type: "string", description: "Only this TikTok username (optional)." }, limit: { type: "integer", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const acct = typeof a.account === "string" && a.account.trim() ? a.account.trim().replace(/^@/, "").slice(0, 60) : null;
      const rows = await db
        .prepare(
          `SELECT creator_username AS account, account_type, title, to_char(started_at, 'YYYY-MM-DD HH24:MI') AS started,
                  to_char(ended_at, 'YYYY-MM-DD HH24:MI') AS ended, gmv, orders::int AS orders, viewers::int AS viewers,
                  pcu::int AS peak_viewers, avg_view_secs::int AS avg_watch_secs, new_followers::int AS new_followers, products_sold::int AS products_sold
             FROM tiktok_shop_lives WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
              AND (?::text IS NULL OR lower(creator_username) = lower(?::text))
            ORDER BY started_at DESC LIMIT ?`
        )
        .all<Json>(k.bid, demo, w.from, w.to, acct, acct, int(a.limit, 30, 1, 100));
      return { window: w, time_zone: "Asia/Kuala_Lumpur", lives: rows.map((r) => ({ ...r, gmv: num(r.gmv) })) };
    },
  },
  {
    name: "list_gmv_campaigns",
    title: "GMV Max campaigns",
    description:
      "GMV Max campaigns (LIVE and Product) with their current status, daily budget, target ROI, TikTok account, and spend / attributed revenue / ROI / orders in the window. " +
      "Use advertiser_id + campaign_id from here when proposing a change.",
    inputSchema: {
      type: "object",
      properties: { ...WINDOW_PROPS, type: { type: "string", enum: ["LIVE", "PRODUCT"], description: "Only this campaign type (optional)." } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const type = a.type === "LIVE" || a.type === "PRODUCT" ? a.type : null;
      const rows = await db
        .prepare(
          `WITH last AS (
             SELECT DISTINCT ON (advertiser_id, campaign_id) advertiser_id, campaign_id, campaign_name, promotion_type, operation_status,
                    tt_account_name, bid_type, roas_bid, CASE WHEN bid_type = 'NO_BID' THEN max_delivery_budget ELSE target_roi_budget END AS budget,
                    COALESCE(currency, 'MYR') AS currency
               FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND demo = ?
              ORDER BY advertiser_id, campaign_id, stat_date DESC)
           SELECT l.*, s.spend, s.revenue, s.orders
             FROM last l
             JOIN (SELECT advertiser_id, campaign_id, SUM(cost) AS spend, SUM(gross_revenue) AS revenue, SUM(orders)::int AS orders
                     FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
                    GROUP BY 1, 2) s USING (advertiser_id, campaign_id)
            WHERE (?::text IS NULL OR l.promotion_type = ?::text) AND l.operation_status <> 'DELETE'
            ORDER BY s.spend DESC NULLS LAST LIMIT 100`
        )
        .all<Json>(k.bid, demo, k.bid, demo, w.from, w.to, type, type);
      return {
        window: w,
        campaigns: rows.map((r) => ({
          advertiser_id: String(r.advertiser_id), campaign_id: String(r.campaign_id), name: r.campaign_name, type: r.promotion_type,
          status: r.operation_status, tiktok_account: r.tt_account_name, bid_type: r.bid_type, target_roi: num(r.roas_bid),
          daily_budget: num(r.budget), currency: r.currency, spend: num(r.spend), attributed_revenue: num(r.revenue), orders: r.orders,
          roi: Number(r.spend) > 0 ? Math.round((Number(r.revenue) / Number(r.spend)) * 100) / 100 : null,
        })),
      };
    },
  },
  {
    name: "top_products",
    title: "Top products",
    description: "The shop's products ranked by Seller Center GMV in the window, with orders, items sold, impressions, clicks and click rate.",
    inputSchema: { type: "object", properties: { ...WINDOW_PROPS, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const rows = await db
        .prepare(
          `SELECT product_id, MAX(title) AS title, SUM(gmv) AS gmv, SUM(orders)::int AS orders, SUM(items_sold)::int AS items_sold,
                  SUM(impressions)::bigint AS impressions, SUM(clicks)::bigint AS clicks
             FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
            GROUP BY product_id ORDER BY SUM(gmv) DESC NULLS LAST LIMIT ?`
        )
        .all<Json>(k.bid, demo, w.from, w.to, int(a.limit, 20, 1, 50));
      return {
        window: w,
        products: rows.map((r) => ({
          product_id: String(r.product_id), title: r.title, gmv: num(r.gmv), orders: r.orders, items_sold: r.items_sold,
          impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0),
          click_rate: Number(r.impressions) > 0 ? Math.round((Number(r.clicks) / Number(r.impressions)) * 10000) / 100 : null,
        })),
      };
    },
  },
  {
    name: "top_videos",
    title: "Top shop videos",
    description: "Shoppable videos of the shop (own and affiliate) ranked by GMV or views in the window: creator, views, likes, new followers, product clicks, GMV.",
    inputSchema: {
      type: "object",
      properties: { ...WINDOW_PROPS, sort: { type: "string", enum: ["gmv", "views", "new_followers"] }, limit: { type: "integer", minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const sort = a.sort === "views" ? "SUM(views)" : a.sort === "new_followers" ? "SUM(new_followers)" : "SUM(gmv)";
      const rows = await db
        .prepare(
          `SELECT video_id, MAX(title) AS title, MAX(creator_username) AS creator, MAX(author_type) AS author_type, MAX(product_name) AS product,
                  SUM(gmv) AS gmv, SUM(views)::bigint AS views, SUM(likes)::bigint AS likes, SUM(new_followers)::int AS new_followers,
                  SUM(product_clicks)::bigint AS product_clicks
             FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
            GROUP BY video_id ORDER BY ${sort} DESC NULLS LAST LIMIT ?`
        )
        .all<Json>(k.bid, demo, w.from, w.to, int(a.limit, 20, 1, 50));
      return {
        window: w,
        videos: rows.map((r) => ({
          video_id: String(r.video_id), url: `https://www.tiktok.com/@${r.creator ?? "_"}/video/${r.video_id}`, title: r.title, creator: r.creator,
          author_type: r.author_type, product: r.product, gmv: num(r.gmv), views: Number(r.views ?? 0), likes: Number(r.likes ?? 0),
          new_followers: r.new_followers, product_clicks: Number(r.product_clicks ?? 0),
        })),
      };
    },
  },
  {
    name: "sales_by_hour",
    title: "Sales by hour of day",
    description:
      "Seller Center sales per hour of the day (0-23, Malaysia time) over the window: total GMV, items sold, visitors and the average GMV per day with data. " +
      "Use it to pick LIVE slots or see when the shop sells. For one day, set from = to.",
    inputSchema: { type: "object", properties: WINDOW_PROPS, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 14);
      const demo = await demoOf(k.bid);
      const rows = await db
        .prepare(
          `SELECT hour::int AS hour, SUM(gmv) AS gmv, SUM(items_sold)::int AS items_sold, SUM(visitors)::int AS visitors,
                  COUNT(DISTINCT stat_date)::int AS days
             FROM tiktok_shop_hourly WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date AND hour >= 0
            GROUP BY 1 ORDER BY 1`
        )
        .all<Json>(k.bid, demo, w.from, w.to);
      return {
        window: w, time_zone: "Asia/Kuala_Lumpur",
        hours: rows.map((r) => ({
          hour: r.hour, gmv: num(r.gmv), avg_gmv_per_day: Number(r.days) > 0 ? num(Number(r.gmv ?? 0) / Number(r.days)) : null,
          items_sold: r.items_sold, visitors: r.visitors, days_with_data: r.days,
        })),
      };
    },
  },
  {
    name: "live_account_products",
    title: "Products sold per LIVE account",
    description:
      "Which products each TikTok account sold in its LIVEs over the window (GMV and items), biggest first. Use it to see what a LIVE account mainly sells. Data is ready the next day and covers about the last week; empty when it has not been collected for this brand.",
    inputSchema: {
      type: "object",
      properties: { ...WINDOW_PROPS, account: { type: "string", description: "Only this account name (optional)." }, limit: { type: "integer", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const acct = typeof a.account === "string" && a.account.trim() ? a.account.trim().replace(/^@/, "").slice(0, 60) : null;
      const rows = await db
        .prepare(
          `SELECT author_name AS account, product_id, MAX(product_name) AS product, SUM(gmv) AS gmv, SUM(items)::int AS items, MAX(stat_date)::text AS latest_day
             FROM tiktok_shop_creator_products WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date
              AND (?::text IS NULL OR lower(author_name) = lower(?::text))
            GROUP BY author_name, product_id ORDER BY SUM(gmv) DESC NULLS LAST LIMIT ?`
        )
        .all<Json>(k.bid, w.from, w.to, acct, acct, int(a.limit, 40, 1, 100));
      return { window: w, products: rows.map((r) => ({ ...r, product_id: String(r.product_id), gmv: num(r.gmv) })) };
    },
  },
  {
    name: "gmv_product_performance",
    title: "GMV Max performance per product",
    description:
      "GMV Max ads result per product in the window: spend, attributed revenue, ROI, orders and cost per order, highest spend first. " +
      "Filter by campaign_id from list_gmv_campaigns. For the shop's total sales per product use top_products.",
    inputSchema: {
      type: "object",
      properties: { ...WINDOW_PROPS, campaign_id: { type: "string", description: "Only this campaign (optional)." }, limit: { type: "integer", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const cid = idArg(a.campaign_id, "campaign_id");
      const rows = await db
        .prepare(
          `SELECT item_group_id AS product_id, MAX(product_name) AS product, MAX(product_status) AS product_status, COALESCE(currency, 'MYR') AS currency,
                  COUNT(DISTINCT campaign_id)::int AS campaigns, SUM(cost) AS spend, SUM(gross_revenue) AS revenue, SUM(orders)::int AS orders
             FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
              AND (?::text IS NULL OR campaign_id = ?::text)
            GROUP BY item_group_id, COALESCE(currency, 'MYR') ORDER BY SUM(cost) DESC NULLS LAST LIMIT ?`
        )
        .all<Json>(k.bid, demo, w.from, w.to, cid, cid, int(a.limit, 30, 1, 100));
      return { window: w, products: rows.map((r) => ({ ...r, ...adMath(r), product_id: String(r.product_id) })) };
    },
  },
  {
    name: "gmv_creative_performance",
    title: "GMV Max performance per video",
    description:
      "GMV Max ads result per creative (video) in the window: spend, attributed revenue, ROI, orders, impressions, clicks, click rate, TikTok account and delivery status. " +
      "sort = spend (default), revenue or worst_roi (spent money with the lowest return first; use it to find videos to replace). item_id -1 is the product card, not a video.",
    inputSchema: {
      type: "object",
      properties: {
        ...WINDOW_PROPS, campaign_id: { type: "string", description: "Only this campaign (optional)." },
        sort: { type: "string", enum: ["spend", "revenue", "worst_roi"] }, limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const demo = await demoOf(k.bid);
      const cid = idArg(a.campaign_id, "campaign_id");
      const order = a.sort === "revenue" ? "revenue DESC NULLS LAST"
        : a.sort === "worst_roi" ? "(spend > 0) DESC, revenue / NULLIF(spend, 0) ASC NULLS LAST, spend DESC" : "spend DESC NULLS LAST";
      const rows = await db
        .prepare(
          `WITH s AS (
             SELECT item_id, COALESCE(currency, 'MYR') AS currency, SUM(cost) AS spend, SUM(gross_revenue) AS revenue, SUM(orders)::int AS orders,
                    SUM(product_impressions)::bigint AS impressions, SUM(product_clicks)::bigint AS clicks
               FROM tiktok_gmv_creative_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
                AND (?::text IS NULL OR campaign_id = ?::text) AND item_id <> ''
              GROUP BY 1, 2),
           top AS (SELECT * FROM s ORDER BY ${order} LIMIT ?)
           SELECT top.*, c.title, c.tt_account_name AS account, c.shop_content_type AS content_type, c.delivery_status
             FROM top LEFT JOIN LATERAL (
               SELECT title, tt_account_name, shop_content_type, delivery_status FROM tiktok_gmv_creatives g
                WHERE g.brand_user_id = ? AND g.demo = ? AND g.item_id = top.item_id
                ORDER BY g.last_seen_date DESC NULLS LAST LIMIT 1) c ON true
            ORDER BY ${order}`
        )
        .all<Json>(k.bid, demo, w.from, w.to, cid, cid, int(a.limit, 30, 1, 100), k.bid, demo);
      return {
        window: w,
        creatives: rows.map((r) => ({
          ...r, ...adMath(r), item_id: String(r.item_id), ...(String(r.item_id) === "-1" ? { title: "Product card (no video)", content_type: "PRODUCT_CARD" } : {}), impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0),
          click_rate: Number(r.impressions) > 0 ? num((Number(r.clicks) / Number(r.impressions)) * 100) : null,
        })),
      };
    },
  },
  {
    name: "ads_spend_by_day",
    title: "Smart+ / Manual ads spend by day",
    description: "Spend per day and ad account for the brand's other TikTok ads (Smart+ and Manual, not GMV Max), with the shop purchases and revenue TikTok attributes to them.",
    inputSchema: { type: "object", properties: WINDOW_PROPS, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 30);
      const demo = await demoOf(k.bid);
      const rows = await db
        .prepare(
          `SELECT stat_date::text AS day, advertiser_id, COALESCE(currency, 'MYR') AS currency, spend, shop_gross_revenue AS revenue, shop_purchases AS purchases
             FROM tiktok_ttam_daily WHERE brand_user_id = ? AND demo = ? AND stat_date BETWEEN ?::date AND ?::date
            ORDER BY stat_date DESC, advertiser_id LIMIT 500`
        )
        .all<Json>(k.bid, demo, w.from, w.to);
      return {
        window: w,
        days: rows.map((r) => ({ ...r, advertiser_id: String(r.advertiser_id), spend: num(r.spend), revenue: num(r.revenue), purchases: num(r.purchases) })),
        notes: "Days without spend have no row.",
      };
    },
  },
  {
    name: "list_ads_campaigns",
    title: "Smart+ / Manual campaigns",
    description:
      "The brand's Smart+ and Manual TikTok campaigns (not GMV Max) as they are now: objective, status, budget, spend and results today and over 7 days, and how many ads are in review or rejected. " +
      "Read from TikTok (kept a few minutes). Use advertiser_id + campaign_id + type from here when proposing a change.",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["ENABLE", "DISABLE"], description: "Only campaigns with this status (optional)." }, limit: { type: "integer", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    run: async (k, a) => {
      const accounts = await smartAccounts(k.bid, await demoOf(k.bid));
      const p = await loadAdsCampaigns(k.bid, accounts.map((x) => x.advertiser_id));
      const want = a.status === "ENABLE" || a.status === "DISABLE" ? a.status : null;
      const all = p.campaigns.filter((c) => !want || c.status === want)
        .sort((x, y) => Number(y.status === "ENABLE") - Number(x.status === "ENABLE") || String(y.created ?? "").localeCompare(String(x.created ?? "")));
      return {
        accounts: p.accounts.map((x) => ({ advertiser_id: x.advertiser_id, name: x.advertiser_name, currency: x.currency, error: x.error })),
        total_campaigns: all.length,
        campaigns: all.slice(0, int(a.limit, 50, 1, 100)).map((c) => ({
          advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, name: c.name, type: c.ctype, objective: c.objective, status: c.status,
          secondary_status: c.secondary_status, campaign_budget: c.budget, budget_mode: c.budget_mode, currency: c.currency, created: c.created,
          today: c.today, last_7_days: c.d7, ads_review: c.ads ?? null,
        })),
        ...(p.scope.ok ? {} : { note: "TikTok Ads is not connected, or the connection does not allow reading these campaigns. The brand can reconnect in Sambungan." }),
        ...(accounts.length > MAX_ADS_ACCOUNTS ? { accounts_note: `Only the first ${MAX_ADS_ACCOUNTS} of ${accounts.length} ad accounts were read.` } : {}),
      };
    },
  },
  {
    name: "ad_account_balances",
    title: "Ad account balances",
    description:
      "Last known balance per ad account, average daily spend over 7 days, estimated days left and the brand's low-balance alert. " +
      "balance is null when it was never checked (the brand turns this on in Sambungan). Accounts paid by card have no prepaid balance.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (k) => {
      const r = await listBalances(k.bid);
      return {
        connected: r.connected,
        accounts: r.rows.map((x) => ({
          advertiser_id: x.advertiser_id, name: x.advertiser_name, currency: x.currency, balance: x.balance, balance_myr: x.balance_rm,
          avg_daily_spend_myr: x.avg7_rm, days_left: x.days_left, low: x.low_now, alert_on: x.enabled,
          alert_threshold: x.threshold, alert_unit: x.mode, funded_by: x.source, checked_at: x.checked_at,
        })),
      };
    },
  },
  {
    name: "connection_health",
    title: "Connection health",
    description:
      "Whether TikTok Shop and TikTok Ads are connected and syncing, the linked ad accounts, which kinds of ad changes the brand switched on, and open access problems. " +
      "Check this first when numbers look missing or old.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (k) => {
      const at = (c: string) => `to_char(${c} AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI')`;
      const shop = await db
        .prepare(
          `SELECT seller_name AS shop, seller_region AS region, (access_token_enc IS NOT NULL AND revoked_at IS NULL) AS connected, ${at("connected_at")} AS connected_at,
                  ${at("last_sync_at")} AS last_sync, last_sync_ok, history_status, latest_available_date::text AS latest_full_day
             FROM tiktok_shop_connections WHERE brand_user_id = ?`
        )
        .get<Json>(k.bid);
      const ads = await db
        .prepare(
          `SELECT (access_token_enc IS NOT NULL AND disconnected_at IS NULL) AS connected, ${at("connected_at")} AS connected_at,
                  ${at("last_sync_at")} AS last_sync, last_sync_ok, history_status
             FROM tiktok_ads_connections WHERE brand_user_id = ?`
        )
        .get<Json>(k.bid);
      const links = await db
        .prepare(
          `SELECT advertiser_id, advertiser_name AS name, store_name AS shop, COALESCE(currency, 'MYR') AS currency, selected AS gmv_max_linked,
                  ttam_linked AS other_ads_linked, (access_lost_at IS NOT NULL) AS access_lost
             FROM tiktok_ads_links WHERE brand_user_id = ? ORDER BY selected DESC, advertiser_id LIMIT 60`
        )
        .all<Json>(k.bid);
      const control = await db
        .prepare("SELECT gmv_enabled, smart_enabled FROM brand_ads_control WHERE brand_user_id = ?")
        .get<{ gmv_enabled: boolean; smart_enabled: boolean }>(k.bid);
      const alerts = await db
        .prepare(
          `SELECT source, kind, subject_name AS subject, detail, ${at("opened_at")} AS since
             FROM brand_access_alerts WHERE brand_user_id = ? AND resolved_at IS NULL ORDER BY opened_at DESC LIMIT 20`
        )
        .all<Json>(k.bid);
      return {
        time_zone: "Asia/Kuala_Lumpur",
        tiktok_shop: shop ?? { connected: false }, tiktok_ads: ads ?? { connected: false },
        ad_changes_allowed: { gmv_max: !!control?.gmv_enabled, smart_plus_and_manual: !!control?.smart_enabled },
        ad_accounts: links.map((r) => ({ ...r, advertiser_id: String(r.advertiser_id) })), open_problems: alerts,
      };
    },
  },
  {
    name: "auto_rules",
    title: "Automatic rules",
    description: "The brand's automatic ad rules (on or off, scope, how often they run, last run) and what they did recently, including actions that failed.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100, description: "How many recent actions (default 30)." } }, additionalProperties: false },
    run: async (k, a) => {
      const rules = await db
        .prepare(
          `SELECT id::int AS id, name, engine, rule_type, scope, enabled, trigger_mode, check_interval_min, branches AS conditions,
                  last_run_at::text AS last_run_at, last_triggered_at::text AS last_triggered_at, auto_off_reason
             FROM ads_rules WHERE brand_user_id = ? ORDER BY enabled DESC, id DESC LIMIT 60`
        )
        .all<Json>(k.bid);
      const actions = await db
        .prepare(
          `SELECT executed_at::text AS at, rule_name, engine, scope, object_name, action_code, action_value, before, after, result, reason, error, mode
             FROM ads_rule_executions WHERE brand_user_id = ? ORDER BY executed_at DESC LIMIT ?`
        )
        .all<Json>(k.bid, int(a.limit, 30, 1, 100));
      return { rules, recent_actions: actions };
    },
  },
  {
    name: "recent_ad_changes",
    title: "Recent ad changes",
    description:
      "Changes made to the brand's ads through this dashboard in the window: who, when, what, before and after, and whether TikTok accepted it. " +
      "Changes made directly in TikTok Ads Manager are not here.",
    inputSchema: { type: "object", properties: { ...WINDOW_PROPS, limit: { type: "integer", minimum: 1, maximum: 100 } }, additionalProperties: false },
    run: async (k, a) => {
      const w = windowOf(a, 7);
      const rows = await db
        .prepare(
          `SELECT to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at, actor_name AS by, platform, object_type, object_name, action,
                  before, after, mode, status, response_message AS message, verified
             FROM ads_write_audit WHERE brand_user_id = ? AND (at AT TIME ZONE 'Asia/Kuala_Lumpur')::date BETWEEN ?::date AND ?::date
            ORDER BY ads_write_audit.at DESC LIMIT ?`
        )
        .all<Json>(k.bid, w.from, w.to, int(a.limit, 40, 1, 100));
      return { window: w, time_zone: "Asia/Kuala_Lumpur", changes: rows, notes: "mode dry_run = practice only, nothing reached TikTok." };
    },
  },
  {
    name: "list_notifications",
    title: "Notifications",
    description: "The brand's latest dashboard notifications (finished jobs, low balance, access problems), newest first.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (k, a) => {
      const rows = await db
        .prepare(
          `SELECT to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at, kind, title, body, params, (read_at IS NOT NULL) AS read
             FROM brand_notifications WHERE brand_user_id = ? ORDER BY created_at DESC LIMIT ?`
        )
        .all<{ at: string; kind: string; title: string | null; body: string | null; params: Json | null; read: boolean }>(k.bid, int(a.limit, 20, 1, 50));
      const fill = (s: string | null, p: Json | null) => (s ? s.replace(/\{(\w+)\}/g, (m, key) => (p && key in p ? String(p[key] ?? "") : m)) : null);
      return { time_zone: "Asia/Kuala_Lumpur", notifications: rows.map((r) => ({ at: r.at, kind: r.kind, title: fill(r.title, r.params), body: fill(r.body, r.params), read: r.read })) };
    },
  },
  {
    name: "report_missing_capability",
    title: "Report a request no tool can do",
    description:
      "Call this when the user asks for something none of these tools can do (a number, a report, a change). It records the request " +
      "for the NL Affiliate team so a tool can be added; nothing else happens. Put the user's words in user_request and what was needed in 'needed'.",
    inputSchema: {
      type: "object",
      properties: { needed: { type: "string", minLength: 3, maxLength: 500, description: "What the user needed that no tool provides." } },
      required: ["needed"],
      additionalProperties: false,
    },
    run: async (_k, a) => {
      const needed = String(a.needed ?? "").trim();
      if (needed.length < 3) throw new ToolError("Describe what was needed in 'needed'.");
      return { recorded: true, message: "Recorded for the NL Affiliate team. Tell the user this is not available yet and has been noted." };
    },
  },
  {
    name: "list_my_proposals",
    title: "My proposals",
    description: "Changes this AI key proposed and what the brand decided (pending / approved / rejected / expired). Pending ones expire after 7 days.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (k) => {
      const rows = await db
        .prepare(
          `SELECT id, platform, advertiser_id, object_id, object_name, action, before, after, reason, status, created_at::text AS created_at,
                  decided_at::text AS decided_at, decision_note
             FROM ads_proposals WHERE brand_user_id = ? AND mcp_token_id = ? ORDER BY created_at DESC LIMIT 30`
        )
        .all<Json>(k.bid, k.id);
      return { proposals: rows.map((r) => ({ ...r, id: Number(r.id), advertiser_id: String(r.advertiser_id), object_id: r.object_id ? String(r.object_id) : null })) };
    },
  },
  {
    name: "propose_gmv_campaign_change",
    title: "Propose a GMV Max campaign change",
    propose: true,
    description:
      "Propose ONE change to a GMV Max campaign: pause, enable, or a new daily budget and/or target ROI. Nothing is sent to TikTok: the proposal waits in the brand's " +
      "'Cadangan' panel (Kempen GMV Max) until a person reviews the live campaign and clicks approve. Always give a short reason the brand can judge. " +
      "Get advertiser_id and campaign_id from list_gmv_campaigns. Requires a key with the 'propose' scope.",
    inputSchema: {
      type: "object",
      properties: {
        advertiser_id: { type: "string" },
        campaign_id: { type: "string" },
        action: { type: "string", enum: ["pause", "enable", "budget_roi"] },
        daily_budget: { type: "number", exclusiveMinimum: 0, description: "New daily budget (budget_roi only)." },
        target_roi: { type: "number", exclusiveMinimum: 0, description: "New target ROI (budget_roi only; not for Max Delivery campaigns)." },
        reason: { type: "string", maxLength: 300, description: "Why, in one or two sentences, for the brand." },
      },
      required: ["advertiser_id", "campaign_id", "action", "reason"],
      additionalProperties: false,
    },
    run: async (k, a) => {
      const { adv, cid, reason } = proposalArgs(a, "list_gmv_campaigns");
      // The account must be one of this brand's linked GMV Max accounts.
      const linked = await db
        .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected LIMIT 1")
        .get<{ x: number }>(k.bid, adv);
      if (!linked) throw new ToolError("This ad account is not linked to the brand.");
      await proposalRoom(k, cid);

      let action: GmvAction;
      let value: Json;
      if (a.action === "pause" || a.action === "enable") {
        action = "status";
        value = { operation_status: a.action === "pause" ? "DISABLE" : "ENABLE" };
      } else if (a.action === "budget_roi") {
        action = "budget_roi";
        value = {};
        if (a.daily_budget != null) value.budget = Number(a.daily_budget);
        if (a.target_roi != null) value.roas_bid = Number(a.target_roi);
        if (!("budget" in value) && !("roas_bid" in value)) throw new ToolError("budget_roi needs daily_budget and/or target_roi.");
      } else throw new ToolError("action must be pause, enable or budget_roi.");

      let plan;
      try {
        plan = await planGmvAction(k.bid, adv, cid, action, value);
      } catch (e: any) {
        throw new ToolError(String(e?.message || e));
      }
      return fileProposal(k, {
        platform: "gmv_max", adv, cid, level: null, action, value, reason, plan,
        currency: plan.state.currency, where: "Kempen GMV Max → Cadangan",
      });
    },
  },
  {
    name: "propose_ads_campaign_change",
    title: "Propose a Smart+ / Manual campaign change",
    propose: true,
    description:
      "Propose ONE change to a Smart+ or Manual campaign (not GMV Max): pause, enable, or a new campaign budget. Nothing is sent to TikTok: the proposal waits in the brand's " +
      "'Cadangan' panel (Kempen under TikTok Ads) until a person reviews the live campaign and clicks approve. Always give a short reason the brand can judge. " +
      "Get advertiser_id, campaign_id and type from list_ads_campaigns. Requires a key with the 'propose' scope.",
    inputSchema: {
      type: "object",
      properties: {
        advertiser_id: { type: "string" },
        campaign_id: { type: "string" },
        type: { type: "string", enum: ["SMART", "MANUAL"], description: "The campaign's type from list_ads_campaigns." },
        action: { type: "string", enum: ["pause", "enable", "budget"] },
        budget: { type: "number", exclusiveMinimum: 0, description: "New campaign budget in the account's currency (budget only; the campaign must have a campaign-level budget)." },
        reason: { type: "string", maxLength: 300, description: "Why, in one or two sentences, for the brand." },
      },
      required: ["advertiser_id", "campaign_id", "type", "action", "reason"],
      additionalProperties: false,
    },
    run: async (k, a) => {
      const { adv, cid, reason } = proposalArgs(a, "list_ads_campaigns");
      const ctype = a.type === "SMART" || a.type === "MANUAL" ? a.type : null;
      if (!ctype) throw new ToolError("type must be SMART or MANUAL, as list_ads_campaigns shows it.");
      const accounts = await smartAccounts(k.bid, await demoOf(k.bid));
      if (!accounts.some((x) => x.advertiser_id === adv)) throw new ToolError("This ad account is not linked to the brand.");
      await proposalRoom(k, cid);

      let action: AdsAction;
      let value: Json;
      if (a.action === "pause" || a.action === "enable") {
        action = "status";
        value = { operation_status: a.action === "pause" ? "DISABLE" : "ENABLE" };
      } else if (a.action === "budget") {
        action = "budget";
        value = { budget: Number(a.budget) };
        if (!(Number(a.budget) > 0)) throw new ToolError("budget needs a new budget above 0.");
      } else throw new ToolError("action must be pause, enable or budget.");

      let plan;
      try {
        plan = await planAdsAction(k.bid, adv, ctype, cid, action, value);
      } catch (e: any) {
        throw new ToolError(String(e?.message || e));
      }
      return fileProposal(k, {
        platform: "smart_plus", adv, cid, level: ctype === "MANUAL" ? "manual" : "campaign", action, value, reason, plan,
        currency: plan.state.currency, where: "Kempen (TikTok Ads) → Cadangan",
      });
    },
  },
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);
