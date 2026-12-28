import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";
import { TikTokError } from "@/lib/tiktokAds";
import { scorecard } from "@/lib/adsScorecard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TTAM → Kad Skor Kreatif (lib/adsScorecard.ts). READ only.
 *   GET ?advertiser_id&days=7|30[&fresh=1] → every ad's hook / hold / finish / CTR / CPA, graded against the account,
 *                                           plus TikTok's ad-group suggestions (cached 15 min; fresh=1 re-reads)
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url);
  try {
    const card = await scorecard(ctx.brandUserId, u.searchParams.get("advertiser_id") ?? "", u.searchParams.get("days"), u.searchParams.get("fresh") === "1");
    return NextResponse.json({
      ...card,
      rows: card.rows.map((r) => ({ ...r, advice: r.advice.map((a) => t(a)) })),
      diagnosis: { ...card.diagnosis, error: card.diagnosis.error ? t(card.diagnosis.error) : null },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    if (e instanceof TikTokError) {
      console.error("[scorecard]", e.code, String(e.message).slice(0, 200));
      return NextResponse.json({ error: e.code === 40001 ? t("Token TikTok Ads tiada kebenaran laporan untuk akaun ini — sambung semula di tab Sambungan.") : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
    }
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
