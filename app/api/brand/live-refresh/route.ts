import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { pullLiveNow } from "@/lib/livePull";
import { flushApiCalls } from "@/lib/ttLimit";
import { serverT } from "@/lib/i18nServer";
import { dropBrandCache } from "@/lib/brandCache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * LIVE Sekarang "Muat semula" (and its 60 s auto-refresh): pull this brand's
 * LIVEs from TikTok now — once a minute at most (lib/livePull.ts); within the
 * cooldown nothing is asked from TikTok and the page just re-reads.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  // A click on "Muat semula" ({manual: true}) reads every ticked ad account; the 60 s auto-refresh
  // only the ones in the live lane (lib/tiktokSync.ts linkActivity).
  const body = await req.json().catch(() => ({}));
  const r = await pullLiveNow(ctx.brandUserId, undefined, { force: body?.manual === true, viewer: true });
  await flushApiCalls();
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true, ...r });
}
