import { NextResponse } from "next/server";
import db from "@/lib/db";
import { verifyShopWebhook } from "@/lib/tiktokShop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;

/**
 * TikTok Shop webhook — register exactly
 * https://www.nlaffliatearmy.com/api/tiktok-shop/webhook
 *
 * Only two topics are subscribed (no order / package / product data):
 *   SELLER_DEAUTHORIZATION            → the seller revoked the app: tokens are
 *                                       wiped and the connection marked revoked
 *                                       (synced analytics stay until "Putuskan").
 *   UPCOMING_AUTHORIZATION_EXPIRATION → remembered, so the Sambungan tab asks
 *                                       the brand to reconnect in time.
 *
 * Signature: Authorization = hex HMAC-SHA256(app_secret, app_key + raw body).
 * Always answers 200 quickly (TikTok retries on non-200 and Partner Center
 * pings the URL when it is saved); unsigned / bad-signature calls change nothing.
 */
const DEAUTH = new Set(["6", "SELLER_DEAUTHORIZATION"]);
const EXPIRING = new Set(["7", "UPCOMING_AUTHORIZATION_EXPIRATION"]);

export async function POST(req: Request) {
  const raw = await req.text();
  const ok = verifyShopWebhook(raw, req.headers.get("authorization"));
  if (!ok) return NextResponse.json({ ok: true, processed: false });

  let ev: any = null;
  try {
    ev = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: true, processed: false });
  }
  const type = String(ev?.type ?? ev?.event_type ?? "");
  const shopId = String(ev?.shop_id ?? ev?.data?.shop_id ?? "");
  if (!shopId) return NextResponse.json({ ok: true, processed: false });

  const owners = await db
    .prepare("SELECT DISTINCT brand_user_id FROM tiktok_shop_shops WHERE shop_id = ?")
    .all<{ brand_user_id: number }>(shopId);
  for (const o of owners) {
    if (DEAUTH.has(type)) {
      await db
        .prepare(
          `UPDATE tiktok_shop_connections
              SET revoked_at = now(), access_token_enc = NULL, refresh_token_enc = NULL,
                  last_error = 'Kebenaran TikTok Shop ditarik balik oleh penjual — sila sambung semula di tab Sambungan.'
            WHERE brand_user_id = ? AND NOT demo`
        )
        .run(o.brand_user_id);
    } else if (EXPIRING.has(type)) {
      await db
        .prepare("UPDATE tiktok_shop_connections SET expiry_warned_at = now() WHERE brand_user_id = ? AND NOT demo")
        .run(o.brand_user_id);
    }
  }
  return NextResponse.json({ ok: true, processed: owners.length > 0 });
}

/** Partner Center / uptime checks. */
export async function GET() {
  return NextResponse.json({ ok: true });
}
