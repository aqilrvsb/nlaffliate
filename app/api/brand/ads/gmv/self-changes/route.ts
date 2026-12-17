import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { selfChanges } from "@/lib/adsSelfChange";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Run Iklan GMV banner: budget rises / pauses made outside this app in the last 24 h (read only, from our stored change log). */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json({ items: await selfChanges(ctx.brandUserId, t) }, { headers: { "Cache-Control": "no-store" } });
}
