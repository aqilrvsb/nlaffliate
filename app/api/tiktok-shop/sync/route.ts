import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { syncShop } from "@/lib/tiktokShopSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Summary = { days: number; daily: number; lives: number; hours: number; products: number; videos: number };

/** What this run wrote: every shop row upserted since `t0` (DB clock) carries synced_at ≥ t0. */
async function summary(bid: number, t0: string): Promise<Summary> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT COUNT(DISTINCT d)::int FROM (
            SELECT stat_date AS d FROM tiktok_shop_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz
            UNION SELECT stat_date FROM tiktok_shop_lives WHERE brand_user_id = ? AND synced_at >= ?::timestamptz
            UNION SELECT stat_date FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz
            UNION SELECT stat_date FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz
            UNION SELECT stat_date FROM tiktok_shop_hourly WHERE brand_user_id = ? AND synced_at >= ?::timestamptz) x) AS days,
         (SELECT COUNT(*)::int FROM tiktok_shop_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz) AS daily,
         (SELECT COUNT(*)::int FROM tiktok_shop_lives WHERE brand_user_id = ? AND synced_at >= ?::timestamptz) AS lives,
         (SELECT COUNT(*)::int FROM tiktok_shop_hourly WHERE brand_user_id = ? AND synced_at >= ?::timestamptz AND hour >= 0) AS hours,
         (SELECT COUNT(*)::int FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz) AS products,
         (SELECT COUNT(*)::int FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND synced_at >= ?::timestamptz) AS videos`
    )
    .get<Summary>(bid, t0, bid, t0, bid, t0, bid, t0, bid, t0, bid, t0, bid, t0, bid, t0, bid, t0, bid, t0);
  return r ?? { days: 0, daily: 0, lives: 0, hours: 0, products: 0, videos: 0 };
}

/** "Segerak sekarang" for the TikTok Shop card — answers with what was updated. */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const has = await db
    .prepare("SELECT demo FROM tiktok_shop_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(ctx.brandUserId);
  if (!has) return NextResponse.json({ error: "TikTok Shop belum disambung." }, { status: 409 });
  if (has.demo) {
    // Force a DEMO rebuild now rather than waiting for the 30-minute cadence.
    await db.prepare("UPDATE tiktok_shop_connections SET last_recent_sync_at = NULL WHERE brand_user_id = ?").run(ctx.brandUserId);
  }
  const t0 = (await db.prepare("SELECT now()::text AS t").get<{ t: string }>())?.t ?? new Date().toISOString();
  const r = await syncShop(ctx.brandUserId, 45_000);
  if (r.skipped) return NextResponse.json({ ok: true, busy: true, note: "Segerak sedang berjalan — cuba sebentar lagi." });
  if (!r.ok) return NextResponse.json({ error: r.error || "Segerak gagal." }, { status: 502 });
  const s = await summary(ctx.brandUserId, t0);
  const records = s.daily + s.lives + s.hours + s.products + s.videos;
  const parts = [
    `${s.days} hari`,
    s.lives ? `${s.lives} LIVE` : "",
    s.hours ? `${s.hours} jam GMV kedai` : "",
    s.products ? `${s.products} baris produk` : "",
    s.videos ? `${s.videos} baris video` : "",
  ].filter(Boolean);
  const note = records
    ? `Selesai — ${records.toLocaleString("en-US")} rekod dikemas kini (${parts.join(" · ")})`
    : "Selesai — tiada data baharu daripada TikTok lagi (analitik harian ialah T+1).";
  return NextResponse.json({ ok: true, partial: !!r.error, summary: s, note: r.error ? `${note} (sebahagian data gagal — lihat butiran)` : note });
}
