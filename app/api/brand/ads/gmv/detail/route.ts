import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { loadGmvDetail } from "@/lib/adsGmvDetail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Run Iklan GMV → "Butiran" of one campaign: videos, products, LIVE rooms (stored data, no TikTok calls). */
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
    const d = await loadGmvDetail(ctx.brandUserId, adv, cid);
    if (!d) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca butiran kempen.") }, { status: 500 });
  }
}
