import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { bestsellers, keywords, marketCategories, MarketError, promotions, shopRanking } from "@/lib/marketInsight";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Insight → Pasaran & Kata Kunci (lib/marketInsight.ts). Brand only (it shows the shop's own rank and promotions).
 * READ only; answers cached per brand, fresh=1 re-reads.
 *   GET ?view=best&kind=products|creators|videos|lives&slot=1D|7D|30D[&category]
 *   GET ?view=kw&type=TOP_SEARCH|RISING|HIGH_POTENTIAL&window=DAY|WEEK&intent=PRODUCT|CONTENT[&category]
 *   GET ?view=rank&period=DAY|LAST_7_DAYS|LAST_30_DAYS&type=TOTAL_GMV|LIVE_GMV|VIDEO_GMV|PRODUCT_CARD_GMV[&category]
 *   GET ?view=promo&from&to
 *   GET ?view=cats → level-1 product categories of the shop's market
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url);
  const p = (k: string) => u.searchParams.get(k);
  const fresh = p("fresh") === "1";
  const bid = ctx.brandUserId;
  try {
    const view = p("view");
    const data =
      view === "kw" ? await keywords(bid, { type: p("type"), window: p("window"), intent: p("intent"), category: p("category") }, fresh)
      : view === "rank" ? await shopRanking(bid, { period: p("period"), type: p("type"), category: p("category") }, fresh)
      : view === "promo" ? await promotions(bid, p("from"), p("to"), fresh)
      : view === "cats" ? await marketCategories(bid)
      : await bestsellers(bid, p("kind"), p("slot"), p("category"), fresh);
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    if (e instanceof MarketError) return NextResponse.json({ error: t(e.message) }, { status: 400 });
    console.error("[market route]", String(e?.message || e).slice(0, 200));
    return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
  }
}
