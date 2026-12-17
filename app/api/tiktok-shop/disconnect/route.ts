import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { purgeShopAll } from "@/lib/tiktokShopSync";
import { serverT } from "@/lib/i18nServer";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Putuskan TikTok Shop": delete the tokens, the shop list and every synced
 * analytics row for this brand. (TikTok Shop has no token-revoke API — the
 * seller can also remove the app under Seller Center > App Store > My apps.)
 */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  await purgeShopAll(ctx.brandUserId);
  return NextResponse.json({ ok: true });
}
