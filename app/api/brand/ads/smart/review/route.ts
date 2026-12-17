import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { smartReviewInfo } from "@/lib/adsSmart";
import { manualReviewInfo } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Why TikTok rejected a Smart+ ad (read only). ?advertiser_id=…&ad_id=…&lang=ms|en */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const adv = url.searchParams.get("advertiser_id") ?? "";
  const ad = url.searchParams.get("ad_id") ?? "";
  if (!adv || !ad) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ms";
    const d = url.searchParams.get("ctype") === "MANUAL" ? await manualReviewInfo(ctx.brandUserId, adv, ad, lang)
      : await smartReviewInfo(ctx.brandUserId, adv, ad, lang);
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: t(String(e?.message || e)) }, { status: 400 });
  }
}
