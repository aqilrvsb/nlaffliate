import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { MAX_ADS_ACCOUNTS, loadAdsCampaigns } from "@/lib/adsCampaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;

/**
 * IKLAN → Ads → Campaigns: the Manual + Smart+ campaigns of the chosen ad accounts (max 10), with today / 7-day
 * metrics and the TTAM write gate. ?advertiser_ids=a,b,c  (&fresh=1 = Refresh: skip the 3-minute cache).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const ids = [...new Set((url.searchParams.get("advertiser_ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (!ids.length || ids.some((x) => !ADV_RX.test(x)))
    return NextResponse.json({ error: t("Pilih akaun iklan dahulu.") }, { status: 400 });
  if (ids.length > MAX_ADS_ACCOUNTS)
    return NextResponse.json({ error: t("Maksimum {n} akaun iklan sekali gus.", { n: MAX_ADS_ACCOUNTS }) }, { status: 400 });
  try {
    const d = await loadAdsCampaigns(ctx.brandUserId, ids, url.searchParams.get("fresh") === "1");
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca kempen TTAM.") }, { status: 500 });
  }
}
