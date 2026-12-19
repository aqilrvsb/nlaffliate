import crypto from "node:crypto";
import db from "@/lib/db";
import { encryptToken } from "@/lib/tiktokAds";
import { shopAppKey, type AuthorizedShop, type ShopToken } from "@/lib/tiktokShop";
import { purgeShopData } from "@/lib/tiktokShopSync";

/**
 * Attaching a Seller Center authorisation to a brand — shared by the normal
 * (state-signed, started from Sambungan) flow and the store-initiated flow
 * (seller installs from the TikTok Shop App & Service Store, which arrives
 * without our state and is parked as a 30-minute claim first).
 */

export type SealedToken = {
  access_token_enc: string; refresh_token_enc: string;
  access_expires_at: string | null; refresh_expires_at: string | null;
  open_id: string | null; seller_name: string | null; seller_region: string | null; granted_scopes: string | null;
  /** Partner Center app that issued these tokens (null = issued before this was recorded = the old app). */
  app_key: string | null;
};
export type ClaimShop = Pick<AuthorizedShop, "id" | "name" | "region" | "seller_type" | "code" | "cipher">;

export function sealToken(t: ShopToken): SealedToken {
  return {
    access_token_enc: encryptToken(t.access_token), refresh_token_enc: encryptToken(t.refresh_token),
    access_expires_at: t.access_expires_at.toISOString(), refresh_expires_at: t.refresh_expires_at.toISOString(),
    open_id: t.open_id || null, seller_name: t.seller_name || null, seller_region: t.seller_region || null,
    granted_scopes: t.granted_scopes.join(" ") || null, app_key: shopAppKey(),
  };
}

/** The shop shown by default: the only one, else the Malaysian one. */
export const defaultShop = (shops: ClaimShop[]) =>
  shops.length === 1 ? shops[0] : shops.find((s) => s.region === "MY") ?? null;

/**
 * Store the connection + authorised shops for a brand. Any DEMO (or older)
 * shop data is replaced outright; the 90-day history restarts.
 */
export async function attachShop(bid: number, t: SealedToken, shops: ClaimShop[]): Promise<ClaimShop | null> {
  await purgeShopData(bid);
  await db.prepare("DELETE FROM tiktok_shop_shops WHERE brand_user_id = ?").run(bid);
  await db
    .prepare(
      `INSERT INTO tiktok_shop_connections (brand_user_id, demo, access_token_enc, refresh_token_enc,
         access_expires_at, refresh_expires_at, open_id, seller_name, seller_region, granted_scopes, connected_at,
         history_status, history_from, app_key)
       VALUES (?, false, ?, ?, ?, ?, ?, ?, ?, ?, now(), 'pending', ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = false, access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc, access_expires_at = EXCLUDED.access_expires_at,
         refresh_expires_at = EXCLUDED.refresh_expires_at, open_id = EXCLUDED.open_id,
         seller_name = EXCLUDED.seller_name, seller_region = EXCLUDED.seller_region,
         granted_scopes = EXCLUDED.granted_scopes, connected_at = now(), last_sync_at = NULL, last_sync_ok = NULL,
         last_error = NULL, sync_lock_until = NULL, last_recent_sync_at = NULL, history_status = 'pending',
         history_cursor = NULL, history_from = EXCLUDED.history_from, latest_available_date = NULL, today_live = NULL,
         revoked_at = NULL, expiry_warned_at = NULL, app_key = EXCLUDED.app_key, reauth_reason = NULL`
    )
    .run(
      bid, t.access_token_enc, t.refresh_token_enc, t.access_expires_at, t.refresh_expires_at,
      t.open_id, t.seller_name, t.seller_region, t.granted_scopes, t.app_key
    );
  // WP-02: a fresh Shop token closes the brand's open lost-access incidents for TikTok Shop.
  await import("@/lib/accessAlerts").then((m) => m.accessRestored(bid, "shop", ["token", "scope"])).catch(() => null);
  const pick = defaultShop(shops);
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
  // Ad accounts are linked by this shop's id: re-match them on the next sync run.
  await db.prepare("UPDATE tiktok_ads_connections SET accounts_checked_at = NULL WHERE brand_user_id = ? AND NOT demo").run(bid);
  return pick;
}

/**
 * Reconnect in place ("Sambung semula": new permissions, revoked or expired token) — the
 * brand's selected shop is still authorised: replace the tokens + scopes only and keep
 * every row and the history. Days missed while the token was dead are pulled again
 * (back from the newest stored day). Returns false when this is not a reconnect of the
 * same shop (first connection, DEMO, or another seller) — the caller then uses attachShop.
 */
export async function reauthShop(bid: number, t: SealedToken, shops: ClaimShop[]): Promise<boolean> {
  const cur = await db
    .prepare(
      `SELECT c.demo, s.shop_id FROM tiktok_shop_connections c
         LEFT JOIN tiktok_shop_shops s ON s.brand_user_id = c.brand_user_id AND s.selected
        WHERE c.brand_user_id = ?`
    )
    .get<{ demo: boolean; shop_id: string | null }>(bid);
  if (!cur || cur.demo || !cur.shop_id || !shops.some((s) => s.id === cur.shop_id)) return false;
  await db
    .prepare(
      `UPDATE tiktok_shop_connections SET access_token_enc = ?, refresh_token_enc = ?, access_expires_at = ?,
         refresh_expires_at = ?, open_id = COALESCE(?, open_id), seller_name = COALESCE(?, seller_name),
         seller_region = COALESCE(?, seller_region), granted_scopes = ?, connected_at = now(), app_key = ?,
         revoked_at = NULL, reauth_reason = NULL, expiry_warned_at = NULL, last_error = NULL
        WHERE brand_user_id = ?`
    )
    .run(
      t.access_token_enc, t.refresh_token_enc, t.access_expires_at, t.refresh_expires_at,
      t.open_id, t.seller_name, t.seller_region, t.granted_scopes, t.app_key, bid
    );
  for (const s of shops) {
    await db
      .prepare(
        `INSERT INTO tiktok_shop_shops (brand_user_id, shop_id, shop_name, region, seller_type, shop_code, cipher, selected)
         VALUES (?, ?, ?, ?, ?, ?, ?, false)
         ON CONFLICT (brand_user_id, shop_id) DO UPDATE SET shop_name = EXCLUDED.shop_name, region = EXCLUDED.region,
           seller_type = EXCLUDED.seller_type, shop_code = EXCLUDED.shop_code, cipher = EXCLUDED.cipher`
      )
      .run(bid, s.id, s.name, s.region, s.seller_type, s.code, s.cipher);
  }
  // A gap older than the recent window (token was dead for days): walk the history back to it.
  await db
    .prepare(
      `UPDATE tiktok_shop_connections c
          SET history_status = 'pending', history_cursor = NULL,
              history_from = GREATEST(g.newest - 1, (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90)
         FROM (SELECT MAX(stat_date) AS newest FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = ?) g
        WHERE c.brand_user_id = ? AND g.newest IS NOT NULL
          AND g.newest < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 4`
    )
    .run(bid, cur.shop_id, bid);
  return true;
}

/* ── Store-initiated installs: 30-minute, single-use, browser-bound claims ── */

export const CLAIM_COOKIE = "tts_claim";
export const CLAIM_TTL_MIN = 30;
export const isClaimId = (c: unknown): c is string => typeof c === "string" && /^[a-f0-9]{32}$/.test(c);

export async function createClaim(t: SealedToken, shops: ClaimShop[]): Promise<string> {
  // Old claims carry tokens — never keep them past their life.
  await db.prepare("DELETE FROM tiktok_shop_claims WHERE expires_at < now() OR used_at IS NOT NULL").run();
  const id = crypto.randomBytes(16).toString("hex");
  await db
    .prepare(
      `INSERT INTO tiktok_shop_claims (id, expires_at, access_token_enc, refresh_token_enc, access_expires_at,
         refresh_expires_at, open_id, seller_name, seller_region, granted_scopes, shops, app_key)
       VALUES (?, now() + make_interval(mins => ?::int), ?, ?, ?, ?, ?, ?, ?, ?, (?::text)::jsonb, ?)`
    )
    .run(
      id, CLAIM_TTL_MIN, t.access_token_enc, t.refresh_token_enc, t.access_expires_at, t.refresh_expires_at,
      t.open_id, t.seller_name, t.seller_region, t.granted_scopes, JSON.stringify(shops), t.app_key
    );
  return id;
}

export type Claim = SealedToken & {
  id: string; expires_at: string; shops: ClaimShop[];
};

/** A claim that is still usable (not expired, not used), or null. */
export async function openClaim(id: string): Promise<Claim | null> {
  if (!isClaimId(id)) return null;
  const c = await db
    .prepare(
      `SELECT id, to_char(expires_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS expires_at,
              access_token_enc, refresh_token_enc,
              to_char(access_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS access_expires_at,
              to_char(refresh_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS refresh_expires_at,
              open_id, seller_name, seller_region, granted_scopes, shops, app_key
         FROM tiktok_shop_claims
        WHERE id = ? AND used_at IS NULL AND expires_at > now() AND access_token_enc IS NOT NULL`
    )
    .get<Claim>(id);
  if (!c) return null;
  return { ...c, shops: Array.isArray(c.shops) ? c.shops : [] };
}

/** Brands (other than `bid`) that already hold one of these shops. */
export async function shopTakenBy(bid: number, shopIds: string[]): Promise<{ staff_id: string | null; name: string }[]> {
  if (!shopIds.length) return [];
  return db
    .prepare(
      `SELECT DISTINCT u.staff_id, u.name FROM tiktok_shop_shops s JOIN users u ON u.id = s.brand_user_id
        WHERE s.brand_user_id <> ? AND s.cipher <> 'DEMO' AND s.shop_id IN (${shopIds.map(() => "?").join(",")})`
    )
    .all<{ staff_id: string | null; name: string }>(bid, ...shopIds);
}

/** Mark used (atomically) and wipe its tokens. False when someone else got there first. */
export async function consumeClaim(id: string, bid: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE tiktok_shop_claims SET used_at = now(), used_by = ?, access_token_enc = NULL, refresh_token_enc = NULL
        WHERE id = ? AND used_at IS NULL AND expires_at > now() RETURNING id`
    )
    .get<{ id: string }>(bid, id);
  return !!r;
}
