import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { decryptToken } from "@/lib/tiktokAds";
import { ShopError, shopAppKey, shopFetch } from "@/lib/tiktokShop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * TEMPORARY diagnostic (remove after the LIVE-list investigation): calls one
 * TikTok Shop LIVE analytics endpoint for a connected brand with the stored
 * token (never refreshed here) and returns the response SHAPE — counts, keys
 * and a trimmed first session. Analytics only; no token or secret is echoed.
 * Auth: same Bearer secret as the cron.
 */
const PATHS: Record<string, (v: string, liveId: string) => string> = {
  lives: (v) => `/analytics/${v}/shop_lives/performance`,
  overview: (v) => `/analytics/${v}/shop_lives/overview_performance`,
  liveproducts: (v, id) => `/analytics/${v}/shop/${id}/products_performance`,
};
/** Keys of an object, one level of nesting shown as "parent.child". */
const shape = (o: any): string[] =>
  o && typeof o === "object"
    ? Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === "object" && !Array.isArray(v) && !("amount" in (v as any)) ? Object.keys(v as any).map((c) => `${k}.${c}`) : [k])
    : [];

export async function GET(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const u = new URL(req.url);
  const bid = Number(u.searchParams.get("bid"));
  const kind = u.searchParams.get("path") || "lives";
  const v = u.searchParams.get("v") || "202609";
  const liveId = u.searchParams.get("live_id") || "";
  if (!PATHS[kind] || !/^\d{6}$/.test(v) || !Number.isInteger(bid) || (kind === "liveproducts" && !/^\d{6,25}$/.test(liveId)))
    return NextResponse.json({ error: "bad params" }, { status: 400 });

  const conn = await db
    .prepare("SELECT demo, access_token_enc, app_key FROM tiktok_shop_connections WHERE brand_user_id = ? AND revoked_at IS NULL")
    .get<{ demo: boolean; access_token_enc: string | null; app_key: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc || conn.app_key !== shopAppKey())
    return NextResponse.json({ error: "no usable real connection" }, { status: 404 });
  const shop = await db
    .prepare("SELECT cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ cipher: string }>(bid);
  if (!shop) return NextResponse.json({ error: "no selected shop" }, { status: 404 });

  // Pass-through of the analytics query params we want to vary (allowlist).
  const query: Record<string, string> = {};
  for (const k of ["start_date_ge", "end_date_lt", "account_type", "page_size", "sort_field", "sort_order", "currency",
    "granularity", "today", "page_token"]) {
    const val = u.searchParams.get(k);
    if (val !== null && val !== "") query[k] = val;
  }
  const path = PATHS[kind](v, liveId);
  try {
    const d = await shopFetch(path, { token: decryptToken(conn.access_token_enc), cipher: shop.cipher, query });
    const sessions: any[] = Array.isArray(d?.live_stream_sessions) ? d.live_stream_sessions : [];
    const s0 = sessions[0];
    return NextResponse.json({
      path, query, ok: true,
      data_keys: Object.keys(d ?? {}),
      latest_available_date: d?.latest_available_date ?? null,
      next_page_token: d?.next_page_token ? "(present)" : null,
      total_count: d?.total_count ?? null,
      count: sessions.length,
      // Every session, briefly (is an in-progress LIVE returned, and with what end_time?).
      brief: sessions.slice(0, 100).map((s) => ({
        id: s.id, start_time: s.start_time, end_time: s.end_time ?? "(absent)", user: s.creator?.user_name ?? null,
        gmv: s.sales_performance?.live_attributed_gmv?.amount ?? null, views: s.traffic_performance?.views ?? null,
      })),
      first: s0 ? {
        id: s0.id, start_time: s0.start_time, end_time: s0.end_time, title: s0.title,
        creator: s0.creator ? { user_name: s0.creator.user_name, author_type: s0.creator.author_type } : null,
        sales_keys: Object.keys(s0.sales_performance ?? {}),
        live_attributed_gmv: s0.sales_performance?.live_attributed_gmv ?? null,
        shape: shape(s0),
        sales: s0.sales_performance ?? null,
        traffic: s0.traffic ?? s0.traffic_performance ?? null,
      } : null,
      overview: kind === "overview" ? (d?.performance?.intervals ?? []).slice(0, 3) : undefined,
      products: kind === "liveproducts" ? {
        keys: Object.keys(d ?? {}),
        count: Array.isArray(d?.products) ? d.products.length : null,
        first: Array.isArray(d?.products) ? d.products.slice(0, 3) : null,
      } : undefined,
    });
  } catch (e: any) {
    return NextResponse.json({
      path, query, ok: false,
      code: e instanceof ShopError ? e.code : null,
      message: String(e?.message || e).slice(0, 300),
    });
  }
}
