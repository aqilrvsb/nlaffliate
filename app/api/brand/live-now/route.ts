import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { creatorInvite, viewerAccounts, viewersNow } from "@/lib/creatorLive";
import { serverT } from "@/lib/i18nServer";
import { flushApiCalls } from "@/lib/ttLimit";
import { shopConfigured } from "@/lib/tiktokShop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

/** "Menonton kini" for the LIVE cards (readings, accounts switched on, and the link that switches a host on): polled once a minute by an open, visible dashboard. */
export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  const lives = await viewersNow(ctx.brandUserId);
  await flushApiCalls();
  const on = await viewerAccounts(ctx.brandUserId);
  const invite = shopConfigured() ? await creatorInvite(ctx.brandUserId) : null;
  return NextResponse.json({ lives, on, invite });
}
