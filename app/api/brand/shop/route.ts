import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { brandCached } from "@/lib/brandCache";
import { shopRead } from "@/lib/brandShopRead";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The views are described and built in lib/brandShopRead.ts. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  // Connection status (?view=base) is always read fresh; the analytics views are cached per sync stamp.
  const v = new URL(req.url).searchParams.get("view") || "base";
  return v === "base" || v === "accvideos" ? shopRead(req, bid, t) : brandCached(bid, req, () => shopRead(req, bid, t));
}
