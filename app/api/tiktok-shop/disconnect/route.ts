import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { purgeShopAll } from "@/lib/tiktokShopSync";
import { serverT } from "@/lib/i18nServer";
import { auditWho, logAppEvent } from "@/lib/adsAudit";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Putuskan TikTok Shop": delete the tokens, the shop list and every synced
 * analytics row for this brand. (TikTok Shop has no token-revoke API — the
 * seller can also remove the app under Seller Center > App Store > My apps.)
 */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  const had = await db.prepare("SELECT demo FROM tiktok_shop_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(ctx.brandUserId).catch(() => null);
  await purgeShopAll(ctx.brandUserId);
  if (had) await logAppEvent(ctx.brandUserId, await auditWho(ctx), { platform: "all", action: "disconnect", object_type: "connection", object_name: "TikTok Shop" });
  return NextResponse.json({ ok: true });
}
