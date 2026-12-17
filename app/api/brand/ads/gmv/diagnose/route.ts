import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { runDiagnosis } from "@/lib/adsDiagnose";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Run Iklan GMV → "Kenapa tak spend?" for one campaign (lib/adsDiagnose.ts). Read only: stored
 * data plus one fresh campaign-info read from TikTok (through the limiter). Never writes.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const cid = u.searchParams.get("campaign_id") ?? "";
  if (!/^\d{5,25}$/.test(adv) && !/^DEMO-\d+$/.test(adv)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  if (!/^[\w-]{3,40}$/.test(cid)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    const d = await runDiagnosis(ctx.brandUserId, adv, cid, !ctx.viaMarketer);
    if (!d) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("gmv diagnose", ctx.brandUserId, String((e as any)?.message ?? e).slice(0, 200));
    return NextResponse.json({ error: t("Tidak dapat menyemak kempen sekarang. Cuba lagi sebentar.") }, { status: 500 });
  }
}
