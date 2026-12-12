import { NextResponse } from "next/server";
import db from "@/lib/db";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { demoAllowed, syncBrand, tiktokConfigured } from "@/lib/tiktokAds";
import { handleFromUrl } from "@/lib/tiktok";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Every Brand tab reads from here, and ONLY from the TikTok-synced tables
 * (tiktok_ads_connections / tiktok_ads_links / tiktok_live_rooms). No manual
 * table (bookings, live_results, imports…) ever feeds a Brand number.
 *
 *   ?view=connection          Sambungan: status + ad-account picker
 *   ?view=live                LIVE Sekarang: rooms TikTok reports ONGOING
 *   ?view=report&from=&to=    Report LIVE / Ringkasan: rooms launched in range
 *
 * The only non-TikTok read is an optional label: if a tt_account_name matches
 * an affiliate's TikTok link handle, the affiliate's name is attached as
 * `affiliate` — display only, never used in any total.
 */

type Conn = {
  demo: boolean; scope: string | null; connected_at: string | null;
  last_sync_at: string | null; last_sync_ok: boolean | null; last_error: string | null;
};

const ROOM_COLS = `
  id, advertiser_id, advertiser_name, store_id, campaign_id, campaign_name, room_id,
  tt_account_name, live_name, live_status, duration, demo,
  to_char(launched_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS launched_at,
  to_char(ended_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS ended_at,
  live_views::float8 AS live_views, cost::float8 AS cost,
  gross_revenue::float8 AS gross_revenue, roi::float8 AS roi, orders,
  to_char(synced_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS synced_at`;

const isDate = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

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
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const bid = ctx.brandUserId;
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "live";

  let conn = await db
    .prepare(
      `SELECT demo, scope,
              to_char(connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS connected_at,
              to_char(last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_sync_at,
              last_sync_ok, last_error,
              (last_sync_at IS NULL OR last_sync_at < now() - interval '5 minutes') AS stale
         FROM tiktok_ads_connections WHERE brand_user_id = ?`
    )
    .get<Conn & { stale: boolean }>(bid);

  // DEMO rows are rebuilt relative to "now" so LIVE Sekarang stays alive.
  // Pure DB work, a few hundred ms. Real accounts are synced by the cron.
  if (conn?.demo && conn.stale) {
    await syncBrand(bid).catch(() => null);
    conn = await db
      .prepare(
        `SELECT demo, scope,
                to_char(connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS connected_at,
                to_char(last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_sync_at,
                last_sync_ok, last_error, false AS stale
           FROM tiktok_ads_connections WHERE brand_user_id = ?`
      )
      .get<Conn & { stale: boolean }>(bid);
  }

  const base = {
    configured: tiktokConfigured(),
    // Only a demo-flagged login (BRD-001) may ever see seeded data.
    demo_allowed: await demoAllowed(bid),
    connection: conn
      ? {
          demo: !!conn.demo, scope: conn.scope, connected_at: conn.connected_at,
          last_sync_at: conn.last_sync_at, last_sync_ok: conn.last_sync_ok, last_error: conn.last_error,
        }
      : null,
  };

  if (view === "connection") {
    const links = await db
      .prepare(
        `SELECT advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected
           FROM tiktok_ads_links WHERE brand_user_id = ? ORDER BY advertiser_name, store_name`
      )
      .all(bid);
    const counts = await db
      .prepare(
        `SELECT advertiser_id, store_id, COUNT(*)::int AS rooms,
                to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_row
           FROM tiktok_live_rooms WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
      )
      .all<{ advertiser_id: string; store_id: string; rooms: number; last_row: string }>(bid);
    const catalogue = await brandCatalogue(bid);
    return NextResponse.json({
      ...base,
      catalogue,
      links: links.map((l: any) => {
        const c = counts.find((x) => x.advertiser_id === l.advertiser_id && x.store_id === l.store_id);
        return { ...l, rooms: c?.rooms ?? 0, last_row: c?.last_row ?? null };
      }),
    });
  }

  let rooms: any[];
  if (view === "live") {
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND live_status = 'ONGOING'
            AND synced_at > now() - interval '45 minutes'
          ORDER BY launched_at`
      )
      .all(bid);
  } else if (view === "report") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!isDate(from) || !isDate(to))
      return NextResponse.json({ error: "Tarikh tidak sah." }, { status: 400 });
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)
          ORDER BY launched_at DESC`
      )
      .all(bid, from, to);
  } else {
    return NextResponse.json({ error: "View tidak sah." }, { status: 400 });
  }

  const labels = rooms.length ? await affiliateLabels() : new Map();
  return NextResponse.json({
    ...base,
    rooms: rooms.map((r) => {
      const hit = labels.get(String(r.tt_account_name ?? "").toLowerCase());
      return { ...r, affiliate: hit?.affiliate ?? null, marketer: hit?.marketer ?? null };
    }),
  });
}
