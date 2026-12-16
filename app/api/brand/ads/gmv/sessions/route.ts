import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { campaignState } from "@/lib/adsGmv";
import { listSessions } from "@/lib/adsSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Run Iklan GMV → "Boost" of one Product campaign: its active max delivery / creative boost
 * sessions. One TikTok read (/campaign/gmv_max/session/list/) when the token has the GMV Max
 * scope; demo brands get their own rehearsals. Read only.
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
    const s = await campaignState(ctx.brandUserId, adv, cid);
    if (!s) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
    const l = await listSessions(ctx.brandUserId, s);
    return NextResponse.json(
      { ...l, note: l.note ? t(l.note) : null, currency: s.currency, status: s.status, bid_type: s.bid_type },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca sesi boost.") }, { status: 500 });
  }
}
