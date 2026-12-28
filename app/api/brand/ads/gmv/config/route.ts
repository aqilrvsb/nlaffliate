import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { campaignState, roiCompensation } from "@/lib/adsGmv";
import { copyProtectedUntil } from "@/lib/adsBatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const CID_RX = /^[\w-]{3,40}$/;
/** TikTok's schedule is UTC "YYYY-MM-DD HH:mm:ss" → MYT "YYYY-MM-DD HH:mm". */
const myt = (v: string | null | undefined) => {
  if (!v) return null;
  const d = new Date(`${v.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? v : new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
};

/**
 * GMV Max → Kempen → campaign drawer "Konfigurasi": store, promotion type, schedule, promotion days, product
 * scope, affiliate posts. One read of /campaign/gmv_max/info/ when the token may read GMV Max (a human opened
 * the drawer); otherwise what the sync stored, with the unknown fields left null.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url).searchParams;
  const adv = u.get("advertiser_id") ?? "";
  const cid = u.get("campaign_id") ?? "";
  if (!ADV_RX.test(adv) || !CID_RX.test(cid)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;
  const keep: { raw?: any; failed?: boolean; deleted?: boolean } = {};
  const [s, comp] = await Promise.all([campaignState(bid, adv, cid, keep), roiCompensation(bid, adv, cid)]);
  if (keep.deleted || s?.status === "DELETE") return NextResponse.json({ error: t("Kempen ini telah dipadam."), deleted: true }, { status: 404 });
  if (!s && keep.failed) return NextResponse.json({ error: t("TikTok lambat menjawab — cuba lagi sebentar.") }, { status: 503 });
  if (!s) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
  const raw = keep.raw ?? null;

  const store = s.store_id
    ? await db
        .prepare("SELECT store_name FROM tiktok_ads_links WHERE brand_user_id = ? AND store_id = ? AND store_name IS NOT NULL LIMIT 1")
        .get<{ store_name: string }>(bid, s.store_id)
    : null;
  let scope: { mode: "ALL" | "CUSTOM"; count: number | null } | null = null;
  if (raw) {
    const custom = String(raw.product_specific_type ?? "") === "CUSTOMIZED_PRODUCTS";
    scope = { mode: custom ? "CUSTOM" : "ALL", count: custom && Array.isArray(raw.item_group_ids) ? raw.item_group_ids.length : null };
  } else if (s.source === "demo" && s.type === "PRODUCT") {
    const n = await db
      .prepare(
        `SELECT COUNT(DISTINCT item_group_id)::int AS n FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND item_group_id NOT IN ('', '-1')`
      )
      .get<{ n: number }>(bid, adv, cid);
    scope = n?.n ? { mode: "CUSTOM", count: n.n } : { mode: "ALL", count: null };
  }
  return NextResponse.json(
    {
      source: s.source, name: s.name, status: s.status, type: s.type, currency: s.currency,
      store_id: s.store_id, store_name: store?.store_name ?? null,
      budget: s.budget, roas_bid: s.roas_bid, bid_type: s.bid_type,
      auto_budget: s.auto_budget, promotion_days: s.promotion_days,
      schedule_start: myt(s.schedule_start), schedule_end: myt(s.schedule_end),
      product_scope: scope,
      affiliate_posts: raw ? raw.affiliate_posts_enabled !== false : null,
      identities: raw && Array.isArray(raw.identity_list) ? raw.identity_list.length : null,
      video_manual: raw ? String(raw.product_video_specific_type ?? "") === "CUSTOM_SELECTION" : null,
      protected_until: await copyProtectedUntil(bid, cid),
      // TikTok's ROI-protection credit status today (null = not read / Max Delivery shows its own line).
      roi_compensation: s.bid_type === "NO_BID" ? null : comp,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
