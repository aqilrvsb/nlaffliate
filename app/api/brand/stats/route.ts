import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { brandCached } from "@/lib/brandCache";
import { statsRead } from "@/lib/brandStatsRead";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The views are described and built in lib/brandStatsRead.ts. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  // Pure reads of synced tables: cached per brand sync stamp (lib/brandCache.ts).
  return brandCached(bid, req, () => statsRead(req, bid, t));
}
