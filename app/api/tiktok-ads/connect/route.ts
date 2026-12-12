import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { authUrl, connectDemo, signState, tiktokConfigured } from "@/lib/tiktokAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * "Sambung Akaun Iklan TikTok".
 * Real mode: returns the TikTok authorisation URL (signed state carries the
 * brand id; the callback re-checks it against the logged-in brand).
 * Demo mode (no TIKTOK_ADS_APP_ID): connects a DEMO account with seeded data.
 */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });

  if (!tiktokConfigured()) {
    await connectDemo(ctx.brandUserId);
    return NextResponse.json({ ok: true, demo: true });
  }
  const state = await signState(ctx.brandUserId);
  return NextResponse.json({ ok: true, url: authUrl(state) });
}
