import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { CardError, cardCheck, cardDefaults } from "@/lib/liveCardCreate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * LIVE Sekarang → "Cipta kempen" on a card without ads. READ only (lib/liveCardCreate.ts):
 *   GET ?part=check&u=user1,user2             per host: can a LIVE GMV Max campaign be created now, else why
 *   GET ?part=defaults&adv=…&store=…&u=user   the agreed defaults for that host (ROI, budget, promotion days)
 * The create is POST /api/brand/ads/gmv/create (same request as GMV Max → Cipta); the follow-ups are
 * /api/brand/ads/gmv/action auto_budget + promotion_days. Nothing is written here.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const part = u.searchParams.get("part") ?? "check";
  try {
    if (part === "defaults") {
      const d = await cardDefaults(bid, u.searchParams.get("adv") ?? "", u.searchParams.get("store") ?? "", u.searchParams.get("u") ?? "",
        { marketer: !!ctx.viaMarketer });
      return NextResponse.json({ defaults: d });
    }
    const users = (u.searchParams.get("u") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const { gate, verdicts } = await cardCheck(bid, users);
    for (const v of Object.values(verdicts)) if (v.reason) v.reason = t(v.reason);
    return NextResponse.json({ gate: { allowed: gate.allowed, mode: gate.mode, demo: gate.demo, reasonKey: gate.reasonKey, reason: gate.reason ? t(gate.reason) : null }, verdicts });
  } catch (e: any) {
    // Our own Malay messages pass through; anything else (TikTok / network) is a generic retry.
    if (e instanceof CardError) return NextResponse.json({ error: t(e.message) }, { status: 400 });
    return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
  }
}
