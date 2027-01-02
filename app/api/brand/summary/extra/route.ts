import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { brandCached, dropBrandCache } from "@/lib/brandCache";
import { affiliateCommitment } from "@/lib/dailySummary";
import { serverT } from "@/lib/i18nServer";
import { MarketError, contentRates, promotions } from "@/lib/marketInsight";
import { shopFinance, shopHealth, storedHealth } from "@/lib/shopHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Summary tab, opened per pillar: ?part=affiliate (database) | promo | rates | finance | health (read from TikTok, then cached). */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams, from = q.get("from"), to = q.get("to"), bid = ctx.brandUserId;
  if (!isDate(from) || !isDate(to) || from > to) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  try {
    if (q.get("part") === "promo") return NextResponse.json(await promotions(bid, from, to, false), { headers: { "Cache-Control": "no-store" } });
    if (q.get("part") === "health") {
      // changed = a newer reading was stored just now, so the screen asks for the summary once more.
      const before = (await storedHealth(bid))?.at ?? null, at = (await shopHealth(bid))?.at ?? null, changed = at !== null && at !== before;
      if (changed) dropBrandCache(bid);
      return NextResponse.json({ at, changed }, { headers: { "Cache-Control": "no-store" } });
    }
    if (q.get("part") === "finance") return NextResponse.json(await shopFinance(bid, from, to), { headers: { "Cache-Control": "no-store" } });
    if (q.get("part") === "rates") return NextResponse.json(await contentRates(bid, from, to), { headers: { "Cache-Control": "no-store" } });
    return brandCached(bid, req, async () => NextResponse.json(await affiliateCommitment(bid, from, to)));
  } catch (e: any) {
    if (e instanceof MarketError) return NextResponse.json({ error: t(e.message) }, { status: 400 });
    throw e;
  }
}
