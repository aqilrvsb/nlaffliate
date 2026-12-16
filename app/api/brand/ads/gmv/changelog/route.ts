import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { syncChangelog } from "@/lib/adsChangelog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

/**
 * Run Iklan GMV opened → bring TikTok's change log up to date (lib/adsChangelog.ts): changes made
 * directly in TikTok Ads Manager count toward ROI protection and show in "Sejarah perubahan".
 * Read only on TikTok; at most one read per ad account every 10 minutes. "pending" = TikTok is
 * still preparing the file — the page asks again a few seconds later.
 */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    const r = await syncChangelog(ctx.brandUserId);
    return NextResponse.json({ ...r, note: r.note ? t(r.note) : null }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("changelog sync", ctx.brandUserId, String((e as any)?.message ?? e).slice(0, 200));
    return NextResponse.json({ error: t("Tidak dapat membaca log perubahan TikTok. Cuba lagi sebentar.") }, { status: 500 });
  }
}
