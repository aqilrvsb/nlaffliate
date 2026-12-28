import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { TikTokError } from "@/lib/tiktokAds";
import { liveV2, LiveV2Error } from "@/lib/adsGmvLiveV2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GMV Max → Butiran kempen LIVE (lib/adsGmvLiveV2.ts). READ only, v2.0 GMV Max report.
 *   GET ?advertiser_id&campaign_id[&fresh=1] → the videos promoting the LIVE + spend by optimisation mode, last 7 days
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url);
  try {
    const d = await liveV2(ctx.brandUserId, u.searchParams.get("advertiser_id") ?? "", u.searchParams.get("campaign_id") ?? "", u.searchParams.get("fresh") === "1");
    return NextResponse.json({ ...d, modes_error: d.modes_error ? t(d.modes_error) : null }, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    if (e instanceof LiveV2Error) return NextResponse.json({ error: t(e.message) }, { status: 400 });
    if (e instanceof TikTokError) {
      console.error("[livev2]", e.code, String(e.message).slice(0, 200));
      return NextResponse.json({ error: e.code === 40001 ? t("Token TikTok Ads tiada kebenaran laporan untuk akaun ini — sambung semula di tab Sambungan.") : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
    }
    console.error("[livev2]", String(e?.message || e).slice(0, 200));
    return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
  }
}
