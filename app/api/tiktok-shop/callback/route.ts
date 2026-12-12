import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { encryptToken } from "@/lib/tiktokAds";
import { exchangeShopCode, listAuthorizedShops, shopConfigured, verifyShopState } from "@/lib/tiktokShop";
import { purgeShopData, syncShop } from "@/lib/tiktokShopSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Seller Center authorisation redirect — register exactly
 * https://www.nlaffliatearmy.com/api/tiktok-shop/callback
 *
 * Exchanges the one-time code (30-minute life) for access + refresh tokens
 * (stored encrypted), lists the authorised shops and selects one: the only
 * shop, or the Malaysian one when there are several.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/brand?tab=sambungan&${q}`, url.origin));

  if (url.searchParams.get("error")) return back("shop_err=denied");
  const code = url.searchParams.get("code") || url.searchParams.get("auth_code");
  const bid = await verifyShopState(url.searchParams.get("state"));
  if (!code || !bid) return back("shop_err=state");

  const ctx = await getBrandContext();
  if (!ctx || ctx.brandUserId !== bid) return back("shop_err=session");
  if (!shopConfigured()) return back("shop_err=config");

  let t;
  try {
    t = await exchangeShopCode(code);
  } catch {
    return back("shop_err=token");
  }

  // A real connection replaces any DEMO shop data outright.
  await purgeShopData(bid);
  await db.prepare("DELETE FROM tiktok_shop_shops WHERE brand_user_id = ?").run(bid);
  await db
    .prepare(
      `INSERT INTO tiktok_shop_connections (brand_user_id, demo, access_token_enc, refresh_token_enc,
         access_expires_at, refresh_expires_at, open_id, seller_name, seller_region, granted_scopes, connected_at,
         history_status, history_from)
       VALUES (?, false, ?, ?, ?, ?, ?, ?, ?, ?, now(), 'pending', ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90))
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = false, access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc, access_expires_at = EXCLUDED.access_expires_at,
         refresh_expires_at = EXCLUDED.refresh_expires_at, open_id = EXCLUDED.open_id,
         seller_name = EXCLUDED.seller_name, seller_region = EXCLUDED.seller_region,
         granted_scopes = EXCLUDED.granted_scopes, connected_at = now(), last_sync_at = NULL, last_sync_ok = NULL,
         last_error = NULL, sync_lock_until = NULL, last_recent_sync_at = NULL, history_status = 'pending',
         history_cursor = NULL, history_from = EXCLUDED.history_from, latest_available_date = NULL, today_live = NULL,
         revoked_at = NULL, expiry_warned_at = NULL`
    )
    .run(
      bid, encryptToken(t.access_token), encryptToken(t.refresh_token), t.access_expires_at.toISOString(),
      t.refresh_expires_at.toISOString(), t.open_id, t.seller_name, t.seller_region, t.granted_scopes.join(" ")
    );

  let shops: Awaited<ReturnType<typeof listAuthorizedShops>> = [];
  try {
    shops = await listAuthorizedShops(t.access_token);
  } catch {
    return back("shop_err=shops");
  }
  const pick = shops.length === 1 ? shops[0] : shops.find((s) => s.region === "MY") ?? null;
  for (const s of shops) {
    await db
      .prepare(
        `INSERT INTO tiktok_shop_shops (brand_user_id, shop_id, shop_name, region, seller_type, shop_code, cipher, selected)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (brand_user_id, shop_id) DO UPDATE SET shop_name = EXCLUDED.shop_name, region = EXCLUDED.region,
           seller_type = EXCLUDED.seller_type, shop_code = EXCLUDED.shop_code, cipher = EXCLUDED.cipher,
           selected = EXCLUDED.selected`
      )
      .run(bid, s.id, s.name, s.region, s.seller_type, s.code, s.cipher, pick?.id === s.id);
  }
  if (pick) await syncShop(bid, 30_000).catch(() => null);
  return back(shops.length ? "shop=connected" : "shop_err=noshop");
}
