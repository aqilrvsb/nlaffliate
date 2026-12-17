import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { shopAuthUrl, shopConfigured, signShopState } from "@/lib/tiktokShop";
import { connectShopDemo, shopDemoAllowed } from "@/lib/tiktokShopSync";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PENDING = "Menunggu konfigurasi app TikTok Shop — sambungan akan dibuka sebaik siap.";

/**
 * "Sambung TikTok Shop".
 * Real mode: returns the Seller Center authorisation link (signed state with
 * the brand id; the callback re-checks it against the logged-in brand).
 * No app secret yet: only the demo-flagged brand (BRD-001) gets a DEMO shop;
 * every real brand is told it is pending — never seeded.
 */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });

  if (!shopConfigured()) {
    if (!(await shopDemoAllowed(ctx.brandUserId))) return NextResponse.json({ error: t(PENDING) }, { status: 409 });
    await connectShopDemo(ctx.brandUserId);
    return NextResponse.json({ ok: true, demo: true });
  }
  const state = await signShopState(ctx.brandUserId);
  return NextResponse.json({ ok: true, url: shopAuthUrl(state) });
}
