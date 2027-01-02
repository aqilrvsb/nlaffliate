import { DEFAULT_PROFILE, accountKey, accountOf, type Profile } from "@/lib/autoAdsRules";
import { autoAdsView } from "@/lib/autoAds";
import { liveSheet } from "@/lib/liveSheet";
import { cpvOf, hasData, sheetRows, totalOf, vbTotal } from "@/lib/liveSheetRows";
import { liveV2 } from "@/lib/adsGmvLiveV2";
import { bestsellers, contentRates, keywords, marketCategories, promotions, shopRanking } from "@/lib/marketInsight";
import { scorecard } from "@/lib/adsScorecard";
import { listCustomPosts, listEligible, postsContext } from "@/lib/adsCustomPosts";
import { sparkPosts } from "@/lib/adsSpark";
import { growthRadar } from "@/lib/growthRadar";
import { getMargin, liveAov } from "@/lib/marginStore";
import { breakEvenRoi, commissionFor, takePct } from "@/lib/margin";
import { affiliateCommitment, dailySummary } from "@/lib/dailySummary";
import { shopFinance, shopHealth } from "@/lib/shopHealth";
import { shopViolation, shopViolations } from "@/lib/shopViolations";
import { costRows, costSetup } from "@/lib/productCosts";
import { lastSummaryAi } from "@/lib/summaryAi";
import { AFF_TARGETS, KPIS } from "@/lib/summaryKpis";
import db from "@/lib/db";
import { brandCached } from "@/lib/brandCache";
import { statsRead } from "@/lib/brandStatsRead";
import { shopRead } from "@/lib/brandShopRead";
import { serverT } from "@/lib/i18nServer";
import { runDiagnosis } from "@/lib/adsDiagnose";
import { listLabels } from "@/lib/adsLabels";
import { listTasks, preContext } from "@/lib/adsPreReview";
import { bcAccounts, bcList, bcMembers, bcPixels, bcTtAccounts } from "@/lib/adsBc";
import { proposeFlow, read } from "@/lib/mcpAds";
import { ToolError, demoOf, needId, needReason, type Json, type ToolDef } from "@/lib/mcpKit";

/**
 * MCP tools for the dashboard's newer pages: the 15-minute Reporting Sheet, Auto Ads, LIVE spend by mode, market data,
 * creative scorecard, GMV Max custom posts, Spark posts, profit. Each calls the page's own reader (cached, rate-limited).
 */
const S = { type: "string" }, N = { type: "number" };
const ADV = { type: "string", description: "Ad account id (advertiser_id)." };
const DATE = { type: "string", description: "YYYY-MM-DD, Malaysia time." };
const obj = (properties: Json, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
const r4 = (v: number | null) => (v == null ? null : Math.round(v * 10000) / 10000);
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const day = (v: unknown, def: string) => {
  if (v == null || v === "") return def;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(String(v)))) throw new ToolError("Dates must be YYYY-MM-DD.");
  return String(v);
};
const back = (n: number) => new Date(Date.parse(today()) - n * 86400_000).toISOString().slice(0, 10);
/** from / to of a Summary tool: today when left out, at most 92 days. */
function span(a: Json) {
  const to = day(a.to, today()), from = day(a.from, to);
  if (from > to) throw new ToolError("from must not be after to.");
  if (Date.parse(to) - Date.parse(from) > 91 * 86400_000) throw new ToolError("At most 92 days at a time.");
  return { from, to };
}
const pageOf = (v: unknown) => Math.max(1, Math.floor(Number(v)) || 1);

/** Every report tab of the dashboard: its own reader, so the numbers are the page's numbers. */
const REPORTS: Record<string, { src: "stats" | "shop"; view: string; type?: "LIVE" | "PRODUCT"; about: string }> = {
  overall_ads: { src: "stats", view: "overall", about: "per day: GMV Max LIVE + Product + other ads (Overall)" },
  overall_shop: { src: "shop", view: "summary", about: "per day: shop GMV by source next to ad spend (Overall)" },
  live_organic_vs_ads: { src: "shop", view: "lives", about: "every LIVE with its ad spend and organic / ad split (LIVE Organik & Iklan, Ranking)" },
  best_hours: { src: "shop", view: "hourly", about: "shop GMV and LIVE ad spend per hour (Masa Terbaik LIVE)" },
  live_ads_by_hour: { src: "stats", view: "hourly", about: "GMV Max LIVE per campaign and hour" },
  sales_live: { src: "stats", view: "sales", type: "LIVE", about: "GMV Max LIVE per day (Sales > Live)" },
  sales_live_campaigns: { src: "stats", view: "campaigns", type: "LIVE", about: "per LIVE campaign and day" },
  sales_product: { src: "stats", view: "sales", type: "PRODUCT", about: "GMV Max Product per day (Sales > Product)" },
  sales_product_campaigns: { src: "stats", view: "campaigns", type: "PRODUCT", about: "per Product campaign and day" },
  product_card: { src: "shop", view: "card", about: "product card GMV per day, shop and GMV Max" },
  product_card_ads: { src: "stats", view: "card", about: "GMV Max product card per campaign and day" },
  ttam_daily: { src: "stats", view: "ttam", about: "other ads per ad account and day (Iklan TTAM > Laporan)" },
  gmv_max_vs_shop: { src: "stats", view: "gmvshop", about: "GMV Max against shop GMV per product, campaigns far above their ROI target" },
  best_products_and_creatives: { src: "stats", view: "products", about: "best products and videos, weak videos (Produk & Video Terbaik)" },
  shop_products: { src: "shop", view: "products", about: "Produk Kedai" },
  shop_videos: { src: "shop", view: "videos", about: "Video Kedai" },
  shop_creators: { src: "shop", view: "creators", about: "creators selling the shop's products" },
  ads_creators: { src: "stats", view: "creators", about: "creators behind advertised videos, posting days (Creator Quantity)" },
  data_quality: { src: "stats", view: "quality", about: "delivery status of videos: rejected, needs authorization, not delivering (Data Quality)" },
  affiliate_report: { src: "shop", view: "affreport", about: "one row per TikTok account: LIVE and videos (Laporan Affiliate)" },
  account_videos: { src: "shop", view: "accvideos", about: "one account's shop videos; needs account" },
  action_list: { src: "stats", view: "actions", about: "problems and opportunities the dashboard found, with advice" },
};
/** Picture links: of no use to an AI, and they fill its answer. */
const DROP = new Set(["img", "thumb", "cover", "cover_url", "product_image_url", "image", "avatar"]);
/** What every report answer carries for the page itself (connection state); top level only. */
const PAGE_ONLY = ["configured", "demo_allowed", "shop_configured", "shop_demo_allowed", "connection", "links", "shop", "shops"];
function trim(v: unknown, max: number, cut: Record<string, number>, path = ""): unknown {
  if (Array.isArray(v)) {
    if (v.length > max) cut[path || "rows"] = Math.max(cut[path || "rows"] ?? 0, v.length);
    return v.slice(0, max).map((x) => trim(x, max, cut, path));
  }
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, trim(x, max, cut, path ? `${path}.${k}` : k)]));
  return v;
}
/** An AI client cuts or refuses a very long answer, so lists are shortened until it fits, and the answer says which ones. */
const MAX_CHARS = 50_000;
function fit(v: object, max = 200): Json {
  for (let m = max; ; m = Math.max(3, Math.floor(m / 2))) {
    const cut: Record<string, number> = {};
    const out = trim(v, m, cut) as Json;
    if (JSON.stringify(out).length > MAX_CHARS && m > 3) continue;
    return Object.keys(cut).length ? { ...out, shortened_lists: cut, shortened_note: `Lists were cut to their first ${m} rows; the numbers are their full lengths. Narrow the question (shorter window, one account or campaign, a keyword) to see the rest.` } : out;
  }
}

export const MORE_READ_TOOLS: ToolDef[] = [
  {
    name: "live_hours",
    title: "Hours streamed LIVE",
    description:
      "How many hours the shop's TikTok accounts were LIVE: total hours, sessions, accounts, GMV, hours per day and GMV per LIVE hour, per day and per account, for up to 3 windows side by side. " +
      "Use it for 'jam LIVE', 'hour live', 'berapa jam live', LIVE duration and comparing them between periods. For WHEN to go LIVE (time of day) use sales_by_hour or dashboard_report best_hours instead.",
    inputSchema: obj({
      windows: { type: "array", minItems: 1, maxItems: 3, description: "e.g. this month so far, the same days last month, last month in full.", items: obj({ label: S, from: DATE, to: DATE }, ["from", "to"]) },
      account: { ...S, description: "Only this TikTok username (optional)." },
    }, ["windows"]),
    run: (k, a) => read(async () => {
      const list = (Array.isArray(a.windows) ? a.windows : []).slice(0, 3);
      if (!list.length) throw new ToolError("windows needs at least one {from, to}.");
      const acc = String(a.account ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 60) || null, demo = await demoOf(k.bid), h1 = (v: number) => Math.round(v * 10) / 10;
      const out = [];
      for (const w of list) {
        const { from, to } = span(w);
        const rows = await db
          .prepare(
            `SELECT to_char(stat_date, 'YYYY-MM-DD') AS day, COALESCE(lower(creator_username), '?') AS account, MAX(account_type) AS kind, COUNT(*)::int AS lives, SUM(gmv)::float8 AS gmv,
                    SUM(LEAST(24, GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, CASE WHEN started_at > (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '24 hours'
                      THEN now() AT TIME ZONE 'Asia/Kuala_Lumpur' ELSE started_at END) - started_at)) / 3600)))::float8 AS hours,
                    COUNT(*) FILTER (WHERE ended_at IS NULL)::int AS open
               FROM tiktok_shop_lives WHERE brand_user_id = ? AND demo = ? AND (demo OR shop_id = (SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1)) AND stat_date BETWEEN ?::date AND ?::date AND (?::text IS NULL OR lower(creator_username) = ?::text)
              GROUP BY 1, 2 ORDER BY 1`
          )
          .all<{ day: string; account: string; kind: string; lives: number; gmv: number; hours: number; open: number }>(k.bid, demo, k.bid, from, to, acc, acc);
        const end = to > today() ? today() : to, days = Math.max(1, Math.round((Date.parse(end) - Date.parse(from)) / 86400_000) + 1);
        const add = (rs: typeof rows) => { const s = rs.reduce((x, r) => ({ h: x.h + (r.hours || 0), l: x.l + r.lives, g: x.g + (r.gmv || 0) }), { h: 0, l: 0, g: 0 }); return { hours: h1(s.h), lives: s.l, gmv: r2(s.g), gmv_per_hour: s.h > 0 ? r2(s.g / s.h) : null }; };
        const group = (key: "day" | "account") => { const m = new Map<string, typeof rows>(); for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), r]); return [...m]; };
        const t = add(rows), accounts = group("account").map(([account, rs]) => ({ account, own: rs[0].kind !== "AFFILIATE_ACCOUNTS", days_live: rs.length, ...add(rs) })).sort((x, y) => y.hours - x.hours);
        out.push({
          label: String(w.label ?? `${from} to ${to}`).slice(0, 60), from, to, days_counted: days, includes_today: end === today(), lives_still_running: rows.reduce((x, r) => x + r.open, 0),
          total: { ...t, accounts: accounts.length, hours_per_day: h1(t.hours / days), hours_per_live: t.lives ? h1(t.hours / t.lives) : null },
          by_day: group("day").map(([day, rs]) => ({ day, accounts: rs.length, ...add(rs) })), by_account: accounts.slice(0, 40), accounts_not_listed: Math.max(0, accounts.length - 40),
        });
      }
      return { time_zone: "Asia/Kuala_Lumpur", note: "Hours = end minus start of each LIVE, added over accounts, so two accounts LIVE at the same time count twice. A LIVE still running counts until now.", windows: out };
    }),
  },
  {
    name: "dashboard_report",
    title: "Any dashboard report tab",
    description: `The same numbers as a report page of the dashboard. report = ${Object.entries(REPORTS).map(([k, v]) => `${k}: ${v.about}`).join("; ")}. Default window: the last 7 days (at most 92).`,
    inputSchema: obj({
      report: { type: "string", enum: Object.keys(REPORTS) }, from: DATE, to: DATE, account: { ...S, description: "account_videos only: TikTok username." },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Rows per list, default 50." },
    }, ["report"]),
    run: (k, a) => read(async () => {
      const r = Object.hasOwn(REPORTS, String(a.report)) ? REPORTS[String(a.report)] : null;
      if (!r) throw new ToolError(`report must be one of: ${Object.keys(REPORTS).join(", ")}.`);
      const to = day(a.to, today()), from = day(a.from, new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10));
      if (from > to || Date.parse(to) - Date.parse(from) > 91 * 86_400_000) throw new ToolError("The window must be 1 to 92 days.");
      if (r.view === "accvideos" && !a.account) throw new ToolError("account_videos needs account (a TikTok username).");
      const q = new URLSearchParams({ view: r.view, from, to, lang: "en", ...(r.type ? { type: r.type } : {}), ...(a.account && r.view === "accvideos" ? { acc: String(a.account) } : {}) });
      const req = new Request(`https://www.nlaffliatearmy.com/api/brand/${r.src}?${q}`);
      const go = () => (r.src === "stats" ? statsRead : shopRead)(req, k.bid, serverT("en"));
      const res = r.view === "accvideos" ? await go() : await brandCached(k.bid, req, go);
      const j = await res.json();
      if (!res.ok) throw new ToolError(String(j?.error ?? "This report is not available now."));
      return { report: a.report, from, to, time_zone: "Asia/Kuala_Lumpur", ...fit(Object.fromEntries(Object.entries(j).filter(([x]) => !PAGE_ONLY.includes(x))), Math.min(200, Math.max(1, Number(a.limit) || 50))) };
    }),
  },
  {
    name: "gmv_campaign_diagnosis",
    title: "Why is this GMV Max campaign not spending?",
    description: "The dashboard's check of one GMV Max campaign: what stops or slows its spend, and what to do.",
    inputSchema: obj({ advertiser_id: ADV, campaign_id: S }, ["advertiser_id", "campaign_id"]),
    run: (k, a) => read(async () => {
      const d = await runDiagnosis(k.bid, needId(a.advertiser_id, "advertiser_id"), needId(a.campaign_id, "campaign_id"), true);
      if (!d) throw new ToolError("This campaign is not in the brand's ad accounts.");
      return d;
    }),
  },
  {
    name: "ads_assets",
    title: "Ad labels, templates, pre-review, Business Center and pixels",
    description:
      "One list of the brand's ad assets: labels (ad account groups), templates (saved ads), prereview (TikTok's pre-check of videos and text; needs advertiser_id), business_centers, " +
      "and with bc_id: bc_ad_accounts, bc_pixels, bc_tiktok_accounts, bc_members. Changing these is done by the brand in the dashboard (Iklan TTAM and Aset).",
    inputSchema: obj({ list: { type: "string", enum: ["labels", "templates", "prereview", "business_centers", "bc_ad_accounts", "bc_pixels", "bc_tiktok_accounts", "bc_members"] }, advertiser_id: ADV, bc_id: S }, ["list"]),
    run: (k, a) => read(async (): Promise<unknown> => {
      const bc = () => needId(a.bc_id, "bc_id");
      switch (a.list) {
        case "labels": return { labels: (await listLabels(k.bid)).map(({ created_name: _c, ...x }) => x) };
        case "templates":
          return { templates: await db.prepare("SELECT id, kind, name, payload, created_at FROM ads_templates WHERE brand_user_id = ? ORDER BY created_at DESC LIMIT 50").all(k.bid) };
        case "prereview": {
          const adv = needId(a.advertiser_id, "advertiser_id");
          if (!(await preContext(k.bid, adv))) throw new ToolError("This ad account is not linked to the brand.");
          return { tasks: (await listTasks(k.bid, adv)).map((t) => { const { raw: _r, ...x } = t as typeof t & { raw?: unknown }; return x; }) };
        }
        case "business_centers": return { business_centers: (await bcList(k.bid)).bcs };
        case "bc_ad_accounts": return { accounts: await bcAccounts(k.bid, bc()) };
        case "bc_pixels": return { pixels: await bcPixels(k.bid, bc(), true) };
        case "bc_tiktok_accounts": return { accounts: await bcTtAccounts(k.bid, bc()) };
        case "bc_members": return { members: (await bcMembers(k.bid, bc())).map(({ email: _e, ...x }) => x) };
        default: throw new ToolError("Unknown list.");
      }
    }),
  },
  {
    name: "live_sheet_15min",
    title: "LIVE reporting sheet (every 15 minutes)",
    description:
      "The Reporting Sheet of one day: each LIVE with one row per 15 minutes since it started: revenue, ad cost, ROI, LIVE views, cost per view, Viewer Boost budget and cost. " +
      "mode cumulative = so far, slot = inside each 15 minutes. Give account to see one livehost; without it only the totals of every LIVE are returned.",
    inputSchema: obj({ date: { ...DATE, description: "YYYY-MM-DD, Malaysia time. Default today." }, account: { ...S, description: "TikTok account name, as in the sheet." }, mode: { type: "string", enum: ["cumulative", "slot"] } }),
    run: (k, a) => read(async () => {
      const d = day(a.date, today());
      const s = await liveSheet(k.bid, d, d, d);
      const all = s.lives.filter(hasData), want = accountKey(String(a.account ?? ""));
      const mine = want ? all.filter((l) => [l.account, l.nickname].some((x) => accountKey(x) === want)) : all;
      if (want && !mine.length) throw new ToolError(`No LIVE by that account on ${d}. Accounts that day: ${[...new Set(all.map((l) => l.account))].join(", ") || "none"}.`);
      return {
        date: d, time_zone: "Asia/Kuala_Lumpur",
        lives: mine.map((l) => {
          const t = totalOf(l);
          return {
            live_id: l.id, account: l.account, started: l.start.slice(0, 16), ended: l.end?.slice(0, 16) ?? null, on_air: l.running, target_roi: l.target,
            total: { revenue: r2(t.gross), cost: r2(l.cost), roi: r2(t.roi), views: l.views, cost_per_view: r4(cpvOf(l.cost, l.views)), viewer_boost_budget: vbTotal(l), viewer_boost_cost: l.boost?.cost ?? null },
            ...(want ? { rows: sheetRows(l, 15, a.mode === "slot" ? "slot" : "cum").map((x) => ({
              minute: x.m1, revenue: r2(x.gross), cost: r2(x.cost), roi: r2(x.roi), views: x.views, cost_per_view: r4(x.cpv),
              viewer_boost_budget: l.vboost[x.m0] ?? x.vb, viewer_boost_cost: r2(x.cvb),
            })) } : {}),
          };
        }),
        notes: "Ad figures run about 30 minutes behind; null = no reading for that moment. Viewer Boost cost is already inside cost.",
      };
    }),
  },
  {
    name: "gmv_live_breakdown",
    title: "GMV Max LIVE campaign: spend by mode and videos",
    description: "Last 7 days of one GMV Max LIVE campaign: spend split into Target ROI, Max Delivery, Viewer Boost and Creative Boost, and the short videos that bring viewers into the LIVE (cost, clicks, views, GMV).",
    inputSchema: obj({ advertiser_id: ADV, campaign_id: S }, ["advertiser_id", "campaign_id"]),
    run: (k, a) => read(async () => {
      const MODE: Record<string, string> = { CUSTOM: "Target ROI", NO_BID: "Max Delivery", BOOST: "Viewer Boost", CREATIVE_NO_BID: "Creative Boost" };
      const d = await liveV2(k.bid, needId(a.advertiser_id, "advertiser_id"), needId(a.campaign_id, "campaign_id"), false);
      return fit({ ...d, modes: d.modes.map(({ bid_type, ...m }) => ({ mode: MODE[bid_type] ?? bid_type, ...m })), notes: "TikTok credits a boost's sales to the campaign, so a boost's own gmv is usually 0." });
    }),
  },
  {
    name: "auto_ads_status",
    title: "Auto Ads (LIVE bot)",
    description: "The Auto Ads bot that changes budget and ROI target during a LIVE: every LIVE account, whether it is on, its rule, and what the bot did recently.",
    inputSchema: obj({ log_limit: { type: "integer", minimum: 1, maximum: 200 } }),
    run: (k, a) => read(async () => {
      const v = await autoAdsView(k.bid);
      const names = [...new Map([...v.accounts, ...Object.values(v.config.accounts).map((x) => x.name)].map((n) => [accountKey(n), n] as const)).values()];
      return {
        accounts: names.map((n) => { const x = accountOf(v.config, n); return { account: n, on: x?.on ?? false, rule: x?.profile ?? null }; }),
        default_rule: DEFAULT_PROFILE, can_run: v.gate.allowed, blocked_reason: v.gate.reason, recent_actions: v.log.slice(0, Math.min(200, Math.max(1, Number(a.log_limit) || 30))),
      };
    }),
  },
  {
    name: "market_insight",
    title: "TikTok Shop market data",
    description:
      "Data about the whole market, not only this brand. view: bestsellers (kind products / creators / videos / lives, slot 1D / 7D / 30D), keywords (type TOP_SEARCH / RISING / HIGH_POTENTIAL, window DAY / WEEK, intent PRODUCT / CONTENT), " +
      "shop_ranking (period DAY / LAST_7_DAYS / LAST_30_DAYS, type TOTAL_GMV / LIVE_GMV / VIDEO_GMV / PRODUCT_CARD_GMV), promotions (the shop's own; from, to), categories (ids for category_id).",
    inputSchema: obj({
      view: { type: "string", enum: ["bestsellers", "keywords", "shop_ranking", "promotions", "categories"] }, kind: { type: "string", enum: ["products", "creators", "videos", "lives"] },
      slot: { type: "string", enum: ["1D", "7D", "30D"] }, type: S, window: { type: "string", enum: ["DAY", "WEEK"] }, intent: { type: "string", enum: ["PRODUCT", "CONTENT"] },
      period: { type: "string", enum: ["DAY", "LAST_7_DAYS", "LAST_30_DAYS"] }, category_id: S, from: DATE, to: DATE,
    }, ["view"]),
    run: (k, a) => read(async (): Promise<unknown> => {
      const p = (x: string) => (a[x] == null || a[x] === "" ? null : String(a[x]));
      switch (a.view) {
        case "bestsellers": return fit(await bestsellers(k.bid, p("kind"), p("slot"), p("category_id"), false));
        case "keywords": return fit(await keywords(k.bid, { type: p("type"), window: p("window"), intent: p("intent"), category: p("category_id") }, false));
        case "shop_ranking": return fit(await shopRanking(k.bid, { period: p("period"), type: p("type"), category: p("category_id") }, false));
        case "promotions": return fit(await promotions(k.bid, p("from"), p("to"), false));
        case "categories": return marketCategories(k.bid);
        default: throw new ToolError("view must be bestsellers, keywords, shop_ranking, promotions or categories.");
      }
    }),
  },
  {
    name: "ad_creative_scorecard",
    title: "Ad creative scorecard",
    description: "Smart+ / Manual ads of one ad account graded against each other: 2-second hook, 6-second hold, finish rate, CTR, cost per result, with advice.",
    inputSchema: obj({ advertiser_id: ADV, days: { type: "integer", minimum: 1, maximum: 30, description: "Default 7." } }, ["advertiser_id"]),
    run: (k, a) => read(async () => fit(await scorecard(k.bid, needId(a.advertiser_id, "advertiser_id"), a.days ?? 7))),
  },
  {
    name: "gmv_custom_posts",
    title: "GMV Max custom posts",
    description: "Shop videos linked to a product for GMV Max (custom posts). Without product_id: the existing ones. With product_id: videos that may be linked to that product (for propose_custom_post).",
    inputSchema: obj({ advertiser_id: ADV, product_id: S, keyword: S, page: { type: "integer", minimum: 1 } }, ["advertiser_id"]),
    run: (k, a) => read(async () => {
      const adv = needId(a.advertiser_id, "advertiser_id"), c = await postsContext(k.bid, adv);
      if (!c) throw new ToolError("This ad account is not linked to the brand.");
      const q = { keyword: String(a.keyword ?? "").slice(0, 100), page: pageOf(a.page) };
      if (!a.product_id) return fit(await listCustomPosts(k.bid, adv, c, q));
      const r = await listEligible(k.bid, adv, c, { ...q, spu: String(a.product_id) });
      return fit({ ...r, videos: r.videos.map(({ identity: _i, ...v }) => v) });
    }),
  },
  {
    name: "list_spark_posts",
    title: "Authorized Spark posts",
    description: "Creator posts the brand may run as Spark Ads in one ad account, with the date each authorization ends. New codes are entered by the brand in Aset → Spark Ads.",
    inputSchema: obj({ advertiser_id: ADV, keyword: S, page: { type: "integer", minimum: 1 } }, ["advertiser_id"]),
    run: (k, a) => read(() => sparkPosts(k.bid, needId(a.advertiser_id, "advertiser_id"), String(a.keyword ?? ""), pageOf(a.page))),
  },
  {
    name: "profit_and_growth",
    title: "Margin, break-even ROI and growth programme",
    description: "The brand's own margin estimate with the break-even ROI it gives (null when the brand has not filled it in; net profit from real product costs is in brand_scorecard), and the last 30 days against TikTok's ad reinvestment programme.",
    inputSchema: obj({}),
    run: (k) => read(async () => {
      const [margin, aov, growth] = await Promise.all([getMargin(k.bid), liveAov(k.bid), growthRadar(k.bid)]);
      return { margin, tiktok_fees: margin ? margin.actual_pct != null ? { source: "TikTok settlement statements, last 90 days: every charge, affiliate commission and shipping", total_pct: r2(margin.actual_pct) }
        : { source: "official TikTok Shop Malaysia rates", commission_pct: commissionFor(margin).pct, category_picked: commissionFor(margin).picked, total_pct: r2(takePct(margin)) } : null, live_average_order: r2(aov), break_even_roi: margin ? r2(breakEvenRoi(margin, aov)) : null, growth };
    }),
  },
  {
    name: "brand_scorecard",
    title: "Summary: 11-pillar scorecard",
    description:
      "The Summary tab: the brand on 11 pillars (P0 shop health, P1 product, P2 content, P3 LIVE, P4 ads, P5 affiliate, P6 KOL, P7 campaigns, P8 retention, P9 data, P10 team) for a date range, with colour, numbers, KPI against target, " +
      "the issues found with what to do, and estimated net profit when the brand has entered product costs. Start here for 'how is the brand doing' or a client report. At most 92 days.",
    inputSchema: obj({ from: DATE, to: DATE }),
    run: (k, a) => read(async () => {
      const { from, to } = span(a), d = await dailySummary(k.bid, from, to, serverT());
      if (!d.has_shop) throw new ToolError("No TikTok Shop data for these dates. Check connection_health.");
      return fit({
        range: d.range, compared_with: d.cmp_note, shop_data_updated: d.updated, totals: d.kpi, change: d.cmp,
        profit: d.pnl ? { ...d.pnl, lines: undefined, note: "Estimate. net is null until costs cover 95% of sales. Per product: summary_details part product_profit." } : null,
        pillars: d.pillars.map((p) => ({ code: p.code, name: p.name, colour: p.rag, data: Object.fromEntries(p.rows), note: p.missing,
          kpis: p.kpis.map((x) => ({ code: x.code, label: x.label, unit: x.unit, value: x.value, target: x.target, typed_in_by_brand: x.manual })) })),
        issues: d.issues.map((i) => ({ pillar: i.area, level: i.sev, issue: i.title, detail: i.detail, action: i.action })),
        notes: "Colours without a target are provisional. red / amber / green / part (some data missing) / none. tinggi = high, sederhana = medium, peluang = opportunity.",
      });
    }),
  },
  {
    name: "violation_records",
    title: "Violation records (Account Health)",
    description:
      "Every violation record TikTok filed against the shop in the last year, as in Seller Center > Account Health > Violation records: product removed, frozen, content less visible; the product, the reason, the exact words TikTok objected to, how to fix it, appeal status and deadline. " +
      "Use it for any question about violations, 'vio', removed / banned / frozen products, 'beg kuning kena vio', appeals. Most records take no points, so a healthy score does not mean no violations. record_id gives one record in full.",
    inputSchema: obj({ show: { type: "string", enum: ["in_force", "all"], description: "in_force (default) = penalties active now; all = also ended and cancelled ones." }, from: DATE, to: DATE, product_id: S, record_id: S }),
    run: (k, a) => read(async () => {
      if (a.record_id) { const one = await shopViolation(k.bid, needId(a.record_id, "record_id")); if (!one) throw new ToolError("This record is not available."); return one; }
      const d = await shopViolations(k.bid);
      if (!d) return { note: "Not available: the shop has to reconnect TikTok Shop once in Sambungan to give this permission. The user can also send a screenshot of the Violation records page." };
      const from = day(a.from, "2000-01-01"), to = day(a.to, today()), pid = a.product_id ? String(a.product_id) : null;
      const inDates = d.records.filter((v) => v.at.slice(0, 10) >= from && v.at.slice(0, 10) <= to && (!pid || v.product_id === pid)), rows = a.show === "all" ? inDates : inDates.filter((v) => v.running);
      const count = (of: (v: (typeof rows)[number]) => string) => Object.fromEntries(Object.entries(rows.reduce<Record<string, number>>((m, v) => { const x = of(v) || "-"; m[x] = (m[x] ?? 0) + 1; return m; }, {})).sort((x, y) => y[1] - x[1]));
      return fit({
        read_at: d.at, records_last_year: d.total, older_records_left_out: d.partial, in_these_dates: inDates.length, in_force_now: inDates.filter((v) => v.running).length, listed: Math.min(rows.length, 60), matching: rows.length,
        products_affected: new Set(rows.map((v) => v.product_id).filter(Boolean)).size, by_penalty: count((v) => v.actions.map((x) => x.title).join(" + ")), by_reason: count((v) => v.reason), by_appeal: count((v) => v.appeal),
        records: rows.slice(0, 60).map(({ detailed, explanation, advice, cancelled, ...v }) => ({ ...v, ...(cancelled ? { cancelled } : {}), ...(detailed ? { explanation, advice } : {}) })),
        notes: "Times are Malaysia time. Newest first. explanation quotes the words TikTok objected to; without it, ask for the record by record_id. Fixing and appealing are done in Seller Center > Account Health, not here.",
      });
    }),
  },
  {
    name: "summary_details",
    title: "Summary details and product costs",
    description:
      "One part of the Summary tab. affiliate_commitment: LIVE hours and videos per affiliate and days the target was met. content_rates: click-to-order, watch time, discounts paid by the shop. shop_health: TikTok's health score, penalties in force (one line each; full records: violation_records), restrictions, low stock, frozen products. " +
      "settlements: what TikTok charged and paid out (by settlement day, not order day). product_profit: estimated profit before ads per product. product_costs: products sold in the last 90 days with unit cost (null = not entered) and cost per order. ai_analysis: the last saved AI analysis for exactly these dates.",
    inputSchema: obj({ part: { type: "string", enum: ["affiliate_commitment", "content_rates", "shop_health", "settlements", "product_profit", "product_costs", "ai_analysis"] }, from: DATE, to: DATE }, ["part"]),
    run: (k, a) => read(async () => {
      const { from, to } = span(a), RECONNECT = "Not available: the shop has to reconnect TikTok Shop once in Sambungan to give this permission.";
      switch (a.part) {
        case "affiliate_commitment": return fit(await affiliateCommitment(k.bid, from, to));
        case "content_rates": return (await contentRates(k.bid, from, to)) ?? { note: "TikTok has no rates for these dates." };
        case "shop_health": { const h = await shopHealth(k.bid); return h ? fit({ ...h, notes: "Malaysia: score 200+ healthy, 151-199 needs attention, 150 and below = penalties on affiliate and campaigns. fees.pct = everything TikTok kept of settled revenue." }) : { note: RECONNECT }; }
        case "settlements": return (await shopFinance(k.bid, from, to)) ?? { note: RECONNECT };
        case "product_profit": { const p = (await dailySummary(k.bid, from, to, serverT())).pnl; return p ? fit(p) : { note: "No product costs entered yet. Read part product_costs, then propose_product_costs." }; }
        case "product_costs": { const [rows, setup] = [await costRows(k.bid, back(90), today()), await costSetup(k.bid)]; return fit({ window: { from: back(90), to: today() }, cost_per_order: setup, products: rows.map(({ image, id, ...r }) => ({ product_id: id, ...r })), notes: "price = average paid per unit after the seller's discount. cost = the brand's unit cost in RM." }); }
        case "ai_analysis": return (await lastSummaryAi(k.bid, from, to, "bm")) ?? { note: "No analysis saved for exactly these dates. The Summary tab makes one when it is opened." };
        default: throw new ToolError("Unknown part.");
      }
    }),
  },
];

const BRANCH = obj({ budget_pct: { ...N, minimum: 0, maximum: 300 }, target: { type: ["number", "null"], description: "New ROI target, null = keep." } }, ["budget_pct"]);
export const MORE_PROPOSE_TOOLS: ToolDef[] = [
  {
    name: "propose_product_costs",
    title: "Propose product costs",
    propose: true,
    description:
      "Propose the brand's unit cost per product and its cost per order, so the Summary can show net profit. Use only figures the user gave (a list, a spreadsheet): never guess a cost. Read summary_details part product_costs first for product ids. " +
      "TikTok's fees, affiliate commission and shipping are read automatically once the shop has reconnected; then shipping_rm, extra_pct and paylater_pct are not needed. Nothing goes to TikTok.",
    inputSchema: obj({
      costs: { type: "array", maxItems: 500, items: obj({ product_id: S, cost_rm: { type: ["number", "null"], description: "Cost of one unit in RM; null clears it." } }, ["product_id", "cost_rm"]) },
      per_order: obj({ packaging_rm: N, shipping_rm: N, other_rm: N, extra_pct: N, paylater_pct: N, target_pct: { ...N, description: "Net margin the brand aims for." }, ads_sst: { type: "boolean", description: "Add 8% SST on top of ad spend." } }),
      reason: { type: "string", maxLength: 300, description: "Where the figures come from, for the brand." },
    }, ["reason"]),
    run: (k, a) => proposeFlow(k, "product_costs", {
      ...(Array.isArray(a.costs) && a.costs.length ? { costs: Object.fromEntries((a.costs as Json[]).map((c) => [String(c?.product_id ?? ""), c?.cost_rm ?? null])) } : {}),
      ...(a.per_order && typeof a.per_order === "object" ? { setup: a.per_order } : {}),
    }, needReason(a.reason)),
  },
  {
    name: "propose_kpi_numbers",
    title: "Propose KPI targets or Seller Center numbers",
    propose: true,
    description:
      "Propose KPI targets for the Summary scorecard, and / or today's numbers that only Seller Center shows (chat response, store rating, late shipment...). Use only figures the user gave. null clears one. Nothing goes to TikTok. " +
      `Target codes: ${[...KPIS.map((x) => x.code), ...AFF_TARGETS].join(", ")}. Number codes: ${KPIS.filter((x) => x.manual).map((x) => x.code).join(", ")}. Percentages are 0-100.`,
    inputSchema: obj({
      targets: { type: "object", additionalProperties: { type: ["number", "null"] } }, numbers: { type: "object", additionalProperties: { type: ["number", "null"] } },
      reason: { type: "string", maxLength: 300, description: "Why, or where the figures come from, for the brand." },
    }, ["reason"]),
    run: (k, a) => proposeFlow(k, "kpi_numbers", { ...(a.targets ? { targets: a.targets } : {}), ...(a.numbers ? { manual: a.numbers } : {}) }, needReason(a.reason)),
  },
  {
    name: "propose_auto_ads",
    title: "Propose Auto Ads on / off or a rule",
    propose: true,
    description:
      "Propose switching the Auto Ads LIVE bot on or off for one or more LIVE accounts, and / or their rule. Read auto_ads_status first. Parts of rule left out keep the account's current rule (or the default). " +
      "rule: setup (budget and ROI target when the LIVE starts), checks (at a minute: ROI reached → hi, else → lo), loop (when used_pct of the budget is spent and ROI is reached → raise budget_pct), max_budget. " +
      "Once the brand approves, the bot changes that account's budget and ROI target by itself. Tell the user that.",
    inputSchema: obj({
      accounts: { type: "array", minItems: 1, maxItems: 50, items: S }, on: { type: "boolean" },
      rule: obj({
        setup: obj({ on: { type: "boolean" }, budget: N, roi: N }), checks: { type: "array", maxItems: 8, items: obj({ min: { type: "integer" }, roi: N, hi: BRANCH, lo: BRANCH }, ["min", "roi", "hi", "lo"]) },
        loop: obj({ on: { type: "boolean" }, used_pct: N, roi: N, budget_pct: N }), max_budget: N, min_spend: N, protect: { type: "boolean", description: "Avoid changes that would lose TikTok's ROI protection." },
      }),
      reason: { type: "string", maxLength: 300, description: "Why, in one or two sentences, for the brand." },
    }, ["accounts", "reason"]),
    run: async (k, a) => {
      const names = (Array.isArray(a.accounts) ? a.accounts : []).map(String);
      const rule = a.rule && typeof a.rule === "object" ? (a.rule as Partial<Profile>) : null;
      let profile: Profile | null = null;
      if (rule || a.on === true) {
        const cfg = (await autoAdsView(k.bid)).config;
        const cur = names.map((n) => accountOf(cfg, n)?.profile ?? null);
        if (rule) {
          if (names.length > 1 && new Set(cur.map((x) => JSON.stringify(x))).size > 1 && !(rule.setup && rule.checks && rule.loop && rule.max_budget))
            throw new ToolError("These accounts have different rules. Give the whole rule (setup, checks, loop, max_budget), or propose them one by one.");
          const base = cur[0] ?? DEFAULT_PROFILE;
          profile = { ...base, ...rule, setup: { ...base.setup, ...rule.setup }, loop: { ...base.loop, ...rule.loop } };
        } else if (cur.some((x) => !x)) {
          if (cur.some((x) => x)) throw new ToolError("Some of these accounts have a rule and some do not. Propose them separately.");
          profile = DEFAULT_PROFILE;
        }
      }
      return proposeFlow(k, "auto_ads", { accounts: names, ...(typeof a.on === "boolean" ? { on: a.on } : {}), ...(profile ? { profile } : {}) }, needReason(a.reason));
    },
  },
  {
    name: "propose_custom_post",
    title: "Propose linking a video to a product for GMV Max",
    propose: true,
    description:
      "Propose creating (or deleting) GMV Max custom posts: a shop video linked to a product. Take item_id from gmv_custom_posts with that product_id. " +
      "TikTok adds a new custom post to running Product campaigns of that product, so it can start spending when approved.",
    inputSchema: obj({
      advertiser_id: ADV, action: { type: "string", enum: ["create", "delete"] },
      items: { type: "array", minItems: 1, maxItems: 20, items: obj({ item_id: S, product_id: S }, ["item_id", "product_id"]) },
      reason: { type: "string", maxLength: 300, description: "Why, in one or two sentences, for the brand." },
    }, ["advertiser_id", "action", "items", "reason"]),
    run: (k, a) => proposeFlow(k, "custom_post", {
      advertiser_id: needId(a.advertiser_id, "advertiser_id"), op: a.action,
      items: (Array.isArray(a.items) ? a.items : []).map((x: any) => ({ item_id: String(x?.item_id ?? ""), spu: String(x?.product_id ?? "") })),
    }, needReason(a.reason)),
  },
];
