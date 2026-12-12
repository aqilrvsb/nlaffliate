import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { syncShop } from "@/lib/tiktokShopSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** "Segerak sekarang" for the TikTok Shop card. */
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
  const r = await syncShop(ctx.brandUserId, 45_000);
  if (r.skipped) return NextResponse.json({ ok: true, note: "Segerak sedang berjalan — cuba sebentar lagi." });
  if (!r.ok) return NextResponse.json({ error: r.error || "Segerak gagal." }, { status: 502 });
  if (r.error) return NextResponse.json({ ok: true, note: "Segerak selesai — sebahagian data gagal (lihat butiran)." });
  return NextResponse.json({ ok: true, note: "Segerak TikTok Shop selesai" });
}
