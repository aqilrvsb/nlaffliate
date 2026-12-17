import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { smartReviewInfo } from "@/lib/adsSmart";
import { manualAdgroupReviewInfo, manualReviewInfo } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Why TikTok rejected a Smart+ ad (read only). ?advertiser_id=…&ad_id=…&lang=ms|en
 * Manual (ctype=MANUAL): an ad, or an ad group with ?adgroup_id=… instead of ad_id.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const adv = url.searchParams.get("advertiser_id") ?? "";
  const ad = url.searchParams.get("ad_id") ?? "";
  const gid = url.searchParams.get("adgroup_id") ?? "";
  const manual = url.searchParams.get("ctype") === "MANUAL";
  if (!adv || !(ad || (manual && gid))) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ms";
    const d = manual && !ad ? await manualAdgroupReviewInfo(ctx.brandUserId, adv, gid, lang)
      : manual ? await manualReviewInfo(ctx.brandUserId, adv, ad, lang)
      : await smartReviewInfo(ctx.brandUserId, adv, ad, lang);
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: t(String(e?.message || e)) }, { status: 400 });
  }
}
