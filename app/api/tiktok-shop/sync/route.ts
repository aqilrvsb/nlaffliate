import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { syncShop } from "@/lib/tiktokShopSync";
import { flushApiCalls } from "@/lib/ttLimit";
import { serverT, serverText } from "@/lib/i18nServer";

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

/** "Kemas kini sekarang" for the TikTok Shop card — answers with what was updated. */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const has = await db
    .prepare("SELECT demo FROM tiktok_shop_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(ctx.brandUserId);
  if (!has) return NextResponse.json({ error: t("TikTok Shop belum disambung.") }, { status: 409 });
  if (has.demo) {
    // Force a DEMO rebuild now rather than waiting for the 30-minute cadence.
    await db.prepare("UPDATE tiktok_shop_connections SET last_recent_sync_at = NULL WHERE brand_user_id = ?").run(ctx.brandUserId);
  }
  const t0 = (await db.prepare("SELECT now()::text AS t").get<{ t: string }>())?.t ?? new Date().toISOString();
  const r = await syncShop(ctx.brandUserId, 45_000);
  await flushApiCalls();
  if (r.skipped) return NextResponse.json({ ok: true, busy: true, note: t("Kemas kini sedang berjalan — cuba sebentar lagi.") });
  if (!r.ok) return NextResponse.json({ error: serverText(r.error) || t("Kemas kini gagal.") }, { status: 502 });
  const s = await summary(ctx.brandUserId, t0);
  const records = s.daily + s.lives + s.hours + s.products + s.videos;
  // "1 …" keys only so English reads "1 day" / "1 LIVE" (BM text is identical either way).
  const count = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });
  const parts = [
    count(s.days, "1 hari", "{n} hari"),
    s.lives ? count(s.lives, "1 LIVE", "{n} LIVE") : "",
    s.hours ? count(s.hours, "1 jam GMV kedai", "{n} jam GMV kedai") : "",
    s.products ? count(s.products, "1 baris produk", "{n} baris produk") : "",
    s.videos ? count(s.videos, "1 baris video", "{n} baris video") : "",
  ].filter(Boolean);
  const note = records
    ? t(records === 1 ? "Selesai — 1 rekod dikemas kini ({parts})" : "Selesai — {n} rekod dikemas kini ({parts})", {
        n: records.toLocaleString("en-US"), parts: parts.join(" · "),
      })
    : t("Selesai — tiada data baharu daripada TikTok lagi (analitik harian ialah T+1).");
  return NextResponse.json({
    ok: true, partial: !!r.error, summary: s,
    note: r.error ? t("{note} (sebahagian data gagal — lihat butiran)", { note }) : note,
  });
}
