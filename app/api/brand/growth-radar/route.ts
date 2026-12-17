import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { growthRadar } from "@/lib/growthRadar";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * M7 Growth Reinvestment radar (Overall tab). Brand only — it shows shop GMV, which a granted
 * marketer does not see. Read only, from synced data.
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json(await growthRadar(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
}
