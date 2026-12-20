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
 * "Putuskan": revoke the token at TikTok (best-effort), then
 *  - default: KEEP every synced row (90-day history, rooms, ad-account links) and only drop the
 *    token + stamp disconnected_at. Sync, the LIVE pull and the WhatsApp LIVE report pause;
 *    "Sambung semula" with the same TikTok for Business login carries on and fills the gap.
 *  - body { purge: true } (or a DEMO connection): DELETE everything, as before.
 */
export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { purge?: unknown } | null;

  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(ctx.brandUserId);
  const purge = body?.purge === true || !conn || conn.demo;

  let revoked = false;
  if (conn && !conn.demo && conn.access_token_enc && tiktokConfigured()) {
    try {
      await revokeToken(decryptToken(conn.access_token_enc));
      revoked = true;
    } catch {
      /* the token is dropped from our side regardless; it is useless without our app secret */
    }
  }
  if (purge) await purgeBrandTikTok(ctx.brandUserId);
  else
    await db
      .prepare(
        `UPDATE tiktok_ads_connections
            SET access_token_enc = NULL, disconnected_at = COALESCE(disconnected_at, now()),
                sync_lock_until = NULL, last_error = NULL
          WHERE brand_user_id = ? AND NOT demo`
      )
      .run(ctx.brandUserId);
  // WP-02: rules can't act without the connection — switch them off (marked "disconnect") and say so.
  const rules_off = await rulesOff(ctx.brandUserId, "disconnect").catch(() => 0);
  await accessRestored(ctx.brandUserId, "gmvmax", ["token", "scope", "account", "unauthorized"]);
  if (conn)
    await logAppEvent(ctx.brandUserId, await auditWho(ctx), { platform: "all", action: "disconnect", object_type: "connection", object_name: "TikTok Ads",
      after: { rules_off, token_revoked: revoked, data_kept: !purge } });
  return NextResponse.json({ ok: true, revoked, rules_off, data_kept: !purge });
}
