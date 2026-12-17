import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { loadSmartControl, loadSmartDetail } from "@/lib/adsSmart";
import { serverT } from "@/lib/i18nServer";
import { loadManualDetail } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Run Iklan Smart+: accounts + Smart+ campaigns (today / 7-day metrics) + write gate.
 * ?advertiser_id=…&campaign_id=… → that campaign's ad groups and ads (loaded when opened).
 * &ctype=MANUAL → the same for a regular (Manual) campaign (lib/adsManual.ts).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const adv = url.searchParams.get("advertiser_id");
  const cid = url.searchParams.get("campaign_id");
  try {
    if (adv && cid) {
      const d = url.searchParams.get("ctype") === "MANUAL" ? await loadManualDetail(ctx.brandUserId, adv, cid)
        : await loadSmartDetail(ctx.brandUserId, adv, cid);
      if (!d) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
      return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json(await loadSmartControl(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca kempen TTAM.") }, { status: 500 });
  }
}
