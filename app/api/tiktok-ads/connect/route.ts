import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { authUrl, signState, tiktokConfigured } from "@/lib/tiktokAds";
import { connectDemo, demoAllowed } from "@/lib/tiktokSync";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PENDING_APPROVAL = "Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan.";

/**
 * "Sambung Akaun Iklan TikTok".
 * Real mode: returns the TikTok authorisation URL (signed state carries the
 * brand id; the callback re-checks it against the logged-in brand).
 * No TIKTOK_ADS_APP_ID yet: only a demo-flagged brand (BRD-001) may connect a
 * DEMO account; every real brand is told the app is pending — never seeded.
 */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });

  if (!tiktokConfigured()) {
    if (!(await demoAllowed(ctx.brandUserId)))
      return NextResponse.json({ error: t(PENDING_APPROVAL) }, { status: 409 });
    await connectDemo(ctx.brandUserId);
    return NextResponse.json({ ok: true, demo: true });
  }
  const state = await signState(ctx.brandUserId);
  return NextResponse.json({ ok: true, url: authUrl(state) });
}
