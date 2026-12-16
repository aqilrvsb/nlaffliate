import db from "@/lib/db";
import { shopAppKey, shopConfigured } from "@/lib/tiktokShop";
import { shopDemoAllowed, syncShop } from "@/lib/tiktokShopSync";
import { serverText } from "@/lib/i18nServer";
import { adsState } from "@/lib/shopJoin";
import { SCOPES_APPROVED_AT, missingShopScopes } from "@/lib/scopeUpgrade";

/**
 * Phase 2 base for every TikTok Shop response: app status, the shop
 * connection (backfill progress, T+1 readiness) and the selected shop.
 */
export type ShopConn = {
  demo: boolean; seller_name: string | null; connected_at: string | null;
  last_sync_at: string | null; last_sync_ok: boolean | null; last_error: string | null;
  history_status: string; latest_available_date: string | null; data_from: string | null;
  shop_id: string | null; shop_name: string | null; shop_region: string | null; shops: number;
  today_live: { gmv: number; sku_orders: number; items_sold: number; views: number | null; updated_at: string | null; date: string } | null;
  /** Seller revoked the app, the authorisation ran out, TikTok refused the token, or the app changed — reconnect needed. */
  needs_reauth: boolean;
  /** Why: app = tokens from an older TikTok Shop app; token = TikTok refused the refresh; revoked; expired. */
  reauth: "app" | "token" | "revoked" | "expired" | null;
  /** TikTok's own words when it refused the token (reauth = token). */
  reauth_detail: string | null;
  /** Authorisation ends within 30 days (or TikTok sent the expiry webhook). */
  expiring: string | null;
  /** Whole-shop real-time figures for TODAY (MYT), per hour + overall; null until the first reading. */
  today_shop: TodayShop | null;
  /** Shop scopes this token lacks (new permissions → "Sambung semula"); [] for demo. */
  missing_scopes: string[];
  /** Reconnected after the new permissions were approved, yet TikTok still left some out. */
  scopes_retry: boolean;
};
export type TodayShop = {
  date: string; gmv: number; items_sold: number; customers: number; visitors: number; ready_at: string | null;
  hours: { hour: number; gmv: number; items_sold: number; visitors: number }[];
};
export type ShopBase = {
  shop_configured: boolean; shop_demo_allowed: boolean; shop: ShopConn | null;
  /** GMV Max ads connected + synced (or demo): only then is a LIVE/product/video split into Organik vs Iklan. */
  ads_ready: boolean;
};

// latest_available_date (T+1 readiness) = TikTok's date, or the newest day the
// selected shop already has rows for if later, so a day we hold is never hidden.
const SQL = `
  SELECT c.demo, c.seller_name,
         to_char(c.connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS connected_at,
         to_char(c.last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_sync_at,
         c.last_sync_ok, c.last_error, c.history_status,
         to_char(GREATEST(c.latest_available_date,
           (SELECT MAX(d.stat_date) FROM tiktok_shop_daily d
             WHERE d.brand_user_id = c.brand_user_id AND d.shop_id = s.shop_id)), 'YYYY-MM-DD') AS latest_available_date,
         to_char(COALESCE(c.history_cursor,
           (SELECT MIN(stat_date) FROM tiktok_shop_daily d WHERE d.brand_user_id = c.brand_user_id)), 'YYYY-MM-DD') AS data_from,
         s.shop_id, s.shop_name, s.region AS shop_region,
         (SELECT COUNT(*)::int FROM tiktok_shop_shops x WHERE x.brand_user_id = c.brand_user_id) AS shops,
         c.today_live,
         CASE WHEN c.demo THEN NULL
              WHEN c.revoked_at IS NOT NULL OR c.access_token_enc IS NULL THEN 'revoked'
              WHEN c.app_key IS DISTINCT FROM ?::text OR c.reauth_reason = 'app_changed' THEN 'app'
              WHEN c.reauth_reason IS NOT NULL THEN 'token'
              WHEN c.refresh_expires_at IS NOT NULL AND c.refresh_expires_at < now() THEN 'expired' END AS reauth,
         CASE WHEN NOT c.demo AND c.reauth_reason <> 'app_changed' THEN c.reauth_reason END AS reauth_detail,
         CASE WHEN NOT c.demo AND c.refresh_expires_at IS NOT NULL
                   AND (c.refresh_expires_at < now() + interval '30 days' OR c.expiry_warned_at IS NOT NULL)
              THEN to_char(c.refresh_expires_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD') END AS expiring,
         (c.last_sync_at IS NULL OR c.last_sync_at < now() - interval '30 minutes') AS stale,
         c.granted_scopes, (c.connected_at >= '${SCOPES_APPROVED_AT}'::timestamptz) AS after_approval
    FROM tiktok_shop_connections c
    LEFT JOIN tiktok_shop_shops s ON s.brand_user_id = c.brand_user_id AND s.selected
   WHERE c.brand_user_id = ?`;

type ShopRow = ShopConn & { stale: boolean; granted_scopes: string | null; after_approval: boolean };

export async function loadShopBase(bid: number): Promise<ShopBase> {
  let conn = await db.prepare(SQL).get<ShopRow>(shopAppKey(), bid);
  if (conn?.demo && conn.stale) {
    await syncShop(bid).catch(() => null);
    conn = await db.prepare(SQL).get<ShopRow>(shopAppKey(), bid);
  }
  // Today's per-hour shop GMV (real time), for the selected shop only.
  let today_shop: TodayShop | null = null;
  if (conn?.shop_id) {
    const hrs = await db
      .prepare(
        `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, hour, gmv::float8 AS gmv, items_sold, customers, visitors,
                to_char(ready_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS ready_at
           FROM tiktok_shop_hourly
          WHERE brand_user_id = ? AND shop_id = ? AND stat_date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
          ORDER BY hour`
      )
      .all<{ date: string; hour: number; gmv: number; items_sold: number; customers: number; visitors: number; ready_at: string | null }>(bid, conn.shop_id);
    const all = hrs.find((h) => h.hour === -1);
    if (all)
      today_shop = {
        date: all.date, gmv: all.gmv, items_sold: all.items_sold, customers: all.customers, visitors: all.visitors,
        ready_at: all.ready_at,
        hours: hrs.filter((h) => h.hour >= 0).map((h) => ({ hour: h.hour, gmv: h.gmv, items_sold: h.items_sold, visitors: h.visitors })),
      };
  }
  const shop: ShopConn | null = conn
    ? {
        // Stored sync errors → the viewer's language; the English "<label>: " prefixes
        // (live today, hourly, products …) are never translated, so failedFor() still parses them.
        demo: !!conn.demo, seller_name: conn.seller_name, connected_at: conn.connected_at,
        last_sync_at: conn.last_sync_at, last_sync_ok: conn.last_sync_ok, last_error: serverText(conn.last_error),
        history_status: conn.history_status, latest_available_date: conn.latest_available_date,
        data_from: conn.data_from, shop_id: conn.shop_id, shop_name: conn.shop_name, shop_region: conn.shop_region,
        shops: Number(conn.shops ?? 0), today_live: conn.today_live ?? null, needs_reauth: !!conn.reauth,
        reauth: conn.reauth ?? null, reauth_detail: serverText(conn.reauth_detail),
        expiring: conn.expiring ?? null, today_shop,
        missing_scopes: conn.demo ? [] : missingShopScopes(conn.granted_scopes),
        scopes_retry: !conn.demo && !!conn.after_approval,
      }
    : null;
  return {
    shop_configured: shopConfigured(),
    shop_demo_allowed: await shopDemoAllowed(bid),
    shop,
    ...(await adsState(bid).then((a) => ({ ads_ready: a.ready, ads_linked: a.linked, ads_picked: a.picked, ads_no_rate: a.no_rate }))),
  };
}

/** True when the brand has shop rows to show (connected + a shop picked). */
export const shopReady = (b: ShopBase) => !!b.shop?.shop_id;
