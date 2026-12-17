import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { getSetting } from "@/lib/settings";
import { TikTokError, decryptToken, ttFetchMeta } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Shape of a response without its values: keys, array lengths, first item's keys (no data, no secrets). */
function shape(v: any, depth = 0): any {
  if (Array.isArray(v)) return v.length ? [`len ${v.length}`, shape(v[0], depth + 1)] : ["len 0"];
  if (v && typeof v === "object") {
    if (depth > 3) return "{…}";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]));
  }
  return typeof v;
}

/**
 * Admin only, READ only: runs the GMV Max / Smart+ / balance read endpoints once with a brand's
 * stored ads token and reports per endpoint ok / TikTok code + message + the response SHAPE (keys
 * only), to see which reads the token's scopes allow. ?brand=112[&values=1 for the first
 * campaign's own fields: name / status / budget / ROI only]. Auth: admin session or the cron secret.
 */
export async function GET(req: Request) {
  // Admin session, or the cron secret (server-side checks from the ops scripts).
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const secrets = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter((x): x is string => !!x && x.length >= 16);
  const u = await getRealSession();
  if (!(given && secrets.includes(given)) && (!u || u.role !== "admin"))
    return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const url = new URL(req.url);
  const bid = Number(url.searchParams.get("brand"));
  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return NextResponse.json({ error: "No ads token." }, { status: 404 });
  const token = decryptToken(conn.access_token_enc);
  const link = await db
    .prepare(
      `SELECT l.advertiser_id, l.store_id FROM tiktok_ads_links l
        WHERE l.brand_user_id = ? AND l.selected AND l.store_id <> ''
        ORDER BY (SELECT COALESCE(SUM(cost), 0) FROM tiktok_gmv_campaign_daily d
                   WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id
                     AND d.stat_date >= CURRENT_DATE - 7) DESC LIMIT 1`
    )
    .get<{ advertiser_id: string; store_id: string }>(bid);
  // No shop-matched account (e.g. a TTAM-only brand): probe its TTAM-only / first listed account;
  // the store-bound reads are skipped.
  const any = link ?? await db
    .prepare("SELECT advertiser_id, '' AS store_id FROM tiktok_ads_links WHERE brand_user_id = ? ORDER BY ttam_linked DESC, advertiser_id LIMIT 1")
    .get<{ advertiser_id: string; store_id: string }>(bid);
  if (!any) return NextResponse.json({ error: "No linked ad account." }, { status: 404 });
  const adv = any.advertiser_id, store = any.store_id;

  const out: Record<string, unknown> = { advertiser_id: adv, store_id: store };
  const run = async (name: string, path: string, query: Record<string, unknown>) => {
    try {
      const r = await ttFetchMeta(path, { token, query, bigIntSafe: true, timeoutMs: 15_000 });
      out[name] = { ok: true, request_id: r.requestId, shape: shape(r.data) };
      return r.data;
    } catch (e: any) {
      out[name] = { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 200),
        request_id: e instanceof TikTokError ? e.requestId : null };
      return null;
    }
  };

  await withTtContext(bid, "ui", 50_000, async () => {
    await run("advertiser_info", "/advertiser/info/", {
      advertiser_ids: [adv], fields: ["advertiser_id", "name", "currency", "timezone", "status", "balance", "role"],
    });
    const stores = await run("store_list", "/gmv_max/store/list/", { advertiser_id: adv });
    if (stores && url.searchParams.get("values") === "1") {
      const s = (stores.store_list ?? []).find((x: any) => String(x.store_id) === store);
      out.store_values = s ? { exclusive_authorized_advertiser_info: s.exclusive_authorized_advertiser_info ?? null,
        is_gmv_max_available: s.is_gmv_max_available, store_role: s.store_role ?? null } : null;
    }
    if (store) await run("exclusive_auth", "/gmv_max/exclusive_authorization/get/", { advertiser_id: adv, store_id: store });
    const camps = await run("campaign_get_live", "/gmv_max/campaign/get/", {
      advertiser_id: adv, filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX"] }, page_size: 5,
    });
    await run("campaign_get_product", "/gmv_max/campaign/get/", {
      advertiser_id: adv, filtering: { gmv_max_promotion_types: ["PRODUCT_GMV_MAX"] }, page_size: 5,
    });
    const first = camps?.list?.[0]?.campaign_id;
    if (first) {
      const info = await run("campaign_info", "/campaign/gmv_max/info/", { advertiser_id: adv, campaign_id: String(first) });
      if (info && url.searchParams.get("values") === "1")
        out.campaign_values = {
          campaign_name: info.campaign_name, operation_status: info.operation_status, budget: info.budget,
          roas_bid: info.roas_bid, shopping_ads_type: info.shopping_ads_type, schedule_type: info.schedule_type,
          auto_budget: info.auto_budget ?? null, promotion_days: info.promotion_days ?? null,
        };
      await run("changelog", "/gmv_max/campaign/changelog/get/", { advertiser_id: adv, campaign_id: String(first), page_size: 5 });
      await run("session_list", "/campaign/gmv_max/session/list/", { advertiser_id: adv, campaign_id: String(first) });
    }
    if (store) {
      await run("bid_recommend_product", "/gmv_max/bid/recommend/", {
        advertiser_id: adv, store_id: store, shopping_ads_type: "PRODUCT", optimization_goal: "VALUE",
      });
      await run("identity_get", "/gmv_max/identity/get/", { advertiser_id: adv, store_id: store });
    }
    // Auction (TTAM) reads: campaign list + the BASIC report the TTAM sync uses.
    await run("campaign_get_auction", "/campaign/get/", { advertiser_id: adv, page_size: 5 });
    await run("smart_plus_campaign_get", "/smart_plus/campaign/get/", { advertiser_id: adv, page_size: 5 });
    await run("bc_get", "/bc/get/", { page_size: 5 });
  });
  return NextResponse.json(out);
}
