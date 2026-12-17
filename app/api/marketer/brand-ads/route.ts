import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getRealSession } from "@/lib/session";
import { ACT_AS_BRAND, MARKETER_ADS_ACCESS } from "@/lib/brand";
import { hasGrant, marketerBrands } from "@/lib/adsAccess";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Marketer → "Iklan Brand": brands that granted this marketer ads access.
 *   GET                       → the list
 *   POST { brand_user_id }    → open that brand's ads tabs (/brand?tab=run-gmv)
 *   DELETE                    → back to the marketer dashboard
 * The cookie alone grants nothing: getBrandContext({ marketer: true }) re-checks the grant on
 * every request, and only the ads routes accept a marketer at all.
 */
const isMarketer = (role: string) => role === "marketer" || role === "leader";

export async function GET() {
  const real = await getRealSession();
  if (!real || !isMarketer(real.role)) return NextResponse.json({ error: "Marketer sahaja." }, { status: 403 });
  // Feature off (lib/brand.ts MARKETER_ADS_ACCESS): no brands → the "Iklan Brand" entry stays hidden.
  if (!MARKETER_ADS_ACCESS) return NextResponse.json({ brands: [] });
  return NextResponse.json({ brands: await marketerBrands(real.id) });
}

export async function POST(req: Request) {
  const real = await getRealSession();
  if (!real || !isMarketer(real.role)) return NextResponse.json({ error: "Marketer sahaja." }, { status: 403 });
  if (!MARKETER_ADS_ACCESS) return NextResponse.json({ error: "Ciri ini dimatikan." }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const id = Number(b?.brand_user_id);
  if (!Number.isInteger(id) || !(await hasGrant(id, real.id)))
    return NextResponse.json({ error: "Brand ini tidak memberi anda akses iklan." }, { status: 403 });
  cookies().set(ACT_AS_BRAND, String(id), { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 12 });
  return NextResponse.json({ ok: true });
}

export async function DELETE() {
  cookies().delete(ACT_AS_BRAND);
  return NextResponse.json({ ok: true });
}
