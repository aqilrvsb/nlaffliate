import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { decryptToken, revokeToken, tiktokConfigured } from "@/lib/tiktokAds";
import { purgeBrandTikTok } from "@/lib/tiktokSync";
import { serverT } from "@/lib/i18nServer";
import { accessRestored, rulesOff } from "@/lib/accessAlerts";
import { auditWho, logAppEvent } from "@/lib/adsAudit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * "Putuskan": revoke the token at TikTok (best-effort) and DELETE every row
 * synced for this brand — rooms, ad-account links and the connection itself.
 */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });

  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(ctx.brandUserId);

  let revoked = false;
  if (conn && !conn.demo && conn.access_token_enc && tiktokConfigured()) {
    try {
      await revokeToken(decryptToken(conn.access_token_enc));
      revoked = true;
    } catch {
      /* data is deleted regardless; the token is useless without our app secret */
    }
  }
  await purgeBrandTikTok(ctx.brandUserId);
  // WP-02: rules can't act without the connection — switch them off (marked "disconnect") and say so.
  const rules_off = await rulesOff(ctx.brandUserId, "disconnect").catch(() => 0);
  await accessRestored(ctx.brandUserId, "gmvmax", ["token", "scope", "account"]);
  if (conn)
    await logAppEvent(ctx.brandUserId, await auditWho(ctx), { platform: "all", action: "disconnect", object_type: "connection", object_name: "TikTok Ads",
      after: { rules_off, token_revoked: revoked } });
  return NextResponse.json({ ok: true, revoked, rules_off });
}
