import { NextResponse } from "next/server";
import db from "@/lib/db";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { isDate, loadBrandBase, prevRange } from "@/lib/brandData";
import { getRates } from "@/lib/fx";
import { handleFromUrl } from "@/lib/tiktok";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Brand LIVE room data — ONLY from the TikTok-synced tables. No manual table
 * (bookings, live_results, imports…) ever feeds a Brand number.
 *
 *   ?view=connection          Sambungan: status + ad-account picker
 *   ?view=live                LIVE Sekarang: rooms TikTok reports ONGOING
 *   ?view=report&from=&to=    rooms launched in range (+ previous-period
 *                             totals and each account's TikTok target ROI)
 *
 * The only non-TikTok read is an optional label: if a tt_account_name matches
 * an affiliate's TikTok link handle, the affiliate's name is attached as
 * `affiliate` — display only, never used in any total.
 */

const ROOM_COLS = `
  id, advertiser_id, advertiser_name, store_id, campaign_id, campaign_name, room_id,
  tt_account_name, live_name, live_status, duration, demo,
  to_char(launched_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS launched_at,
  to_char(ended_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS ended_at,
  live_views::float8 AS live_views, cost::float8 AS cost,
  gross_revenue::float8 AS gross_revenue, roi::float8 AS roi, orders,
  to_char(synced_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS synced_at`;

async function affiliateLabels(): Promise<Map<string, { affiliate: string; marketer: string | null }>> {
  const rows = await db
    .prepare(
      `SELECT p.url, p.label, u.name AS aff, u.staff_id AS aff_staff, m.name AS mk
         FROM tiktok_profiles p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN users m ON m.id = u.marketer_id`
    )
    .all<{ url: string | null; label: string | null; aff: string; aff_staff: string | null; mk: string | null }>();
  const map = new Map<string, { affiliate: string; marketer: string | null }>();
  for (const r of rows) {
    const v = { affiliate: `${r.aff}${r.aff_staff ? ` (${r.aff_staff})` : ""}`, marketer: r.mk };
    for (const h of [handleFromUrl(r.url), r.label ?? ""]) {
      const k = h.replace(/^@/, "").trim().toLowerCase();
      if (k && k !== "tiktok" && !map.has(k)) map.set(k, v);
    }
  }
  return map;
}

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "live";

  const rf = url.searchParams.get("from"), rt = url.searchParams.get("to");
  const base = await loadBrandBase(bid, isDate(rf) && isDate(rt) ? { from: rf, to: rt } : undefined);

  if (view === "connection") {
    const links = await db
      .prepare(
        `SELECT advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected,
                timezone, currency, link_status
           FROM tiktok_ads_links WHERE brand_user_id = ?
          ORDER BY selected DESC, (link_status = 'no_rate') DESC, (store_id = '') ASC, advertiser_name, store_name`
      )
      .all(bid);
    const counts = await db
      .prepare(
        `SELECT advertiser_id, store_id, COUNT(*)::int AS rooms,
                to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_row
           FROM tiktok_live_rooms WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
      )
      .all<{ advertiser_id: string; store_id: string; rooms: number; last_row: string }>(bid);
    // Per pair: last day with ad spend + spend of the last 30 days (RM, converted if needed).
    const spend = await db
      .prepare(
        `SELECT advertiser_id, store_id, to_char(MAX(stat_date) FILTER (WHERE cost > 0), 'YYYY-MM-DD') AS last_spend,
                SUM(cost) FILTER (WHERE stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 29)::float8 AS spend_30d
           FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
      )
      .all<{ advertiser_id: string; store_id: string; last_spend: string | null; spend_30d: number | null }>(bid);
    const shops = await db
      .prepare(
        `SELECT s.shop_id, s.shop_name FROM tiktok_shop_shops s
           JOIN tiktok_shop_connections c ON c.brand_user_id = s.brand_user_id AND c.revoked_at IS NULL
          WHERE s.brand_user_id = ? AND s.selected`
      )
      .all<{ shop_id: string; shop_name: string | null }>(bid);
    const rates = await getRates(bid);
    const catalogue = await brandCatalogue(bid);
    return NextResponse.json({
      ...base,
      catalogue, shops, rates,
      links: links.map((l: any) => {
        const c = counts.find((x) => x.advertiser_id === l.advertiser_id && x.store_id === l.store_id);
        const sp = spend.find((x) => x.advertiser_id === l.advertiser_id && x.store_id === l.store_id);
        return { ...l, rooms: c?.rooms ?? 0, last_row: c?.last_row ?? null, last_spend: sp?.last_spend ?? null, spend_30d: sp?.spend_30d ?? 0 };
      }),
    });
  }

  let rooms: any[];
  let extra: Record<string, unknown> = {};
  if (view === "live") {
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND live_status = 'ONGOING'
            AND synced_at > now() - interval '45 minutes'
          ORDER BY launched_at`
      )
      .all(bid);
    // When TikTok was last asked (cron, on-air pass or "Muat semula") — the wall's "updated" stamp.
    const p = await db
      .prepare(
        `SELECT to_char(GREATEST(
                  (SELECT pulled_at FROM brand_live_pulls WHERE brand_user_id = ?),
                  (SELECT last_sync_at FROM tiktok_ads_connections WHERE brand_user_id = ?),
                  (SELECT last_sync_at FROM tiktok_shop_connections WHERE brand_user_id = ?)
                ) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at`
      )
      .get<{ at: string | null }>(bid, bid, bid);
    extra = { pulled_at: p?.at ?? null };
  } else if (view === "report") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!isDate(from) || !isDate(to) || from > to)
      return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)
          ORDER BY launched_at DESC`
      )
      .all(bid, from, to);
    const [pf, pt] = prevRange(from, to);
    const prev = await db
      .prepare(
        `SELECT COUNT(*)::int AS lives, COALESCE(SUM(live_views), 0)::float8 AS views,
                COALESCE(SUM(cost), 0)::float8 AS spend, COALESCE(SUM(gross_revenue), 0)::float8 AS gmv,
                COALESCE(SUM(orders), 0)::int AS orders
           FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)`
      )
      .get(bid, pf, pt);
    // TikTok "Target ROI" (roas_bid) of each LIVE account's campaign, latest in range.
    const targets = await db
      .prepare(
        `SELECT DISTINCT ON (tt_account_name) tt_account_name, roas_bid::float8 AS roas_bid
           FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL
            AND roas_bid > 0 AND stat_date <= ?::date
          ORDER BY tt_account_name, stat_date DESC`
      )
      .all<{ tt_account_name: string; roas_bid: number }>(bid, to);
    extra = {
      prev: { from: pf, to: pt, ...(prev as object) },
      targets: Object.fromEntries(targets.map((t) => [t.tt_account_name, t.roas_bid])),
    };
  } else {
    return NextResponse.json({ error: t("View tidak sah.") }, { status: 400 });
  }

  const labels = rooms.length ? await affiliateLabels() : new Map();
  return NextResponse.json({
    ...base,
    ...extra,
    rooms: rooms.map((r) => {
      const hit = labels.get(String(r.tt_account_name ?? "").toLowerCase());
      return { ...r, affiliate: hit?.affiliate ?? null, marketer: hit?.marketer ?? null };
    }),
  });
}
