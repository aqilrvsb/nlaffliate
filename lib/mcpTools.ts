import db from "@/lib/db";
import { planGmvAction, type GmvAction } from "@/lib/adsGmv";
import { writeGate, writeKey } from "@/lib/adsWrite";
import type { McpKey } from "@/lib/mcpTokens";

/**
 * The tools a brand's own AI may call through /api/mcp (lib/mcpTokens.ts keys). Every query is scoped to the
 * key's brand. READ tools use the data already synced into our database (no TikTok call, so an AI cannot
 * burn the brand's API limits) and use the dashboard's own definitions: shop GMV = Seller Center.
 * The one PROPOSE tool (key scope "propose") reads the campaign fresh, plans the change exactly like the
 * dashboard does and files it in ads_proposals; it reaches TikTok only after the brand clicks "Semak & lulus".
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
      const adv = String(a.advertiser_id ?? "").trim();
      const cid = String(a.campaign_id ?? "").trim();
      const reason = String(a.reason ?? "").trim().slice(0, 300);
      if (!/^\d{5,25}$/.test(adv) || !/^\d{5,25}$/.test(cid)) throw new ToolError("advertiser_id and campaign_id must be the numeric ids from list_gmv_campaigns.");
      if (reason.length < 5) throw new ToolError("Give a reason the brand can judge (at least a short sentence).");
      // The account must be one of this brand's linked GMV Max accounts.
      const linked = await db
        .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected LIMIT 1")
        .get<{ x: number }>(k.bid, adv);
      if (!linked) throw new ToolError("This ad account is not linked to the brand.");
      const pending = await db
        .prepare("SELECT COUNT(*)::int AS n FROM ads_proposals WHERE brand_user_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending'")
        .get<{ n: number }>(k.bid);
      if ((pending?.n ?? 0) >= 20) throw new ToolError("20 AI proposals are already waiting for the brand. Wait for decisions before proposing more.");
      const dup = await db
        .prepare("SELECT id FROM ads_proposals WHERE brand_user_id = ? AND object_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending' LIMIT 1")
        .get<{ id: number }>(k.bid, cid);
      if (dup) throw new ToolError(`A proposal for this campaign is already waiting (#${dup.id}). Wait for the brand's decision.`);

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
      const gate = await writeGate(k.bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action, path: plan.path, body: plan.body }));
      const r = await db
        .prepare(
          `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id,
              object_name, level, action, value, before, after, warnings, reason, currency, mcp_token_id)
           VALUES (?, NULL, ?, 'gmv_max', ?, 'campaign', ?, ?, NULL, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?, ?) RETURNING id`
        )
        .get<{ id: number }>(
          k.bid, `AI · ${k.name}`.slice(0, 80), adv, cid, plan.objectName, action, JSON.stringify(value), JSON.stringify(plan.before),
          JSON.stringify(plan.after), JSON.stringify(plan.warnings), reason, plan.state.currency, k.id
        );
      return {
        proposal_id: Number(r?.id), status: "pending", campaign: plan.objectName, before: plan.before, after: plan.after, warnings: plan.warnings,
        currency: plan.state.currency,
        next: "Waiting for the brand: they review the live campaign in Kempen GMV Max → Cadangan and click approve or reject. Check list_my_proposals later.",
        ...(gate.allowed ? {} : { note: `Even when approved it will not run until this is cleared: ${gate.reason}` }),
      };
    },
  },
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);
