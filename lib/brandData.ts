import db from "@/lib/db";
import { tiktokConfigured } from "@/lib/tiktokAds";
import { demoAllowed, syncBrand } from "@/lib/tiktokSync";
import { serverText } from "@/lib/i18nServer";
import { adsState } from "@/lib/shopJoin";
import { fxInfo } from "@/lib/fx";
import { SCOPES_APPROVED_AT } from "@/lib/scopeUpgrade";

/**
 * What every Brand data response starts with: TikTok app status, the
 * connection (incl. history back-fill progress) and `data_from`, the earliest
 * day this brand has synced data for — so the UI can say "Data bermula …"
 * instead of showing zeros for older ranges.
 */
export type BrandConn = {
  demo: boolean; scope: string | null; connected_at: string | null;
  last_sync_at: string | null; last_sync_ok: boolean | null; last_error: string | null;
  history_status: string;
  /** Ad account × store pairs found, and how many are ticked for sync. */
  links_total: number; links_selected: number;
  /** TTAM-only ad accounts the brand ticked (no shop; TTAM tabs only). */
  links_ttam: number;
  /** TikTok's last answer when listing ad accounts (count + request_id), or its error. */
  accounts_checked_at: string | null; accounts_info: string | null; accounts_error: string | null;
  /**
   * New TikTok permissions: the token predates the approval, or TikTok refused the ads-control
   * read (retry = refused although reconnected after the approval). Real connections only.
   */
  upgrade: { needed: boolean; retry: boolean } | null;
  /** "Putuskan" that kept the data (MYT, no token): sync + WhatsApp report paused until reconnect. */
  disconnected_at: string | null;
};

const CONN_SQL = `
  SELECT demo, scope,
         to_char(connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS connected_at,
         to_char(last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_sync_at,
         last_sync_ok, last_error, history_status,
         to_char(accounts_checked_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS accounts_checked_at,
         accounts_info, accounts_error,
         CASE WHEN NOT demo AND access_token_enc IS NULL
              THEN to_char(disconnected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') END AS disconnected_at,
         to_char(COALESCE(history_cursor,
           (SELECT MIN(stat_date) FROM tiktok_gmv_campaign_daily d WHERE d.brand_user_id = c.brand_user_id)),
           'YYYY-MM-DD') AS data_from,
         -- Pages on another table start where THAT table starts (a gap re-pull may fill campaigns, not creatives).
         (SELECT to_char(MIN(stat_date), 'YYYY-MM-DD') FROM tiktok_gmv_creative_daily d WHERE d.brand_user_id = c.brand_user_id) AS creative_from,
         (SELECT to_char(MIN(stat_hour), 'YYYY-MM-DD') FROM tiktok_live_hourly d WHERE d.brand_user_id = c.brand_user_id) AS hourly_from,
         (SELECT to_char(MIN(snap_date), 'YYYY-MM-DD') FROM tiktok_gmv_creative_status_daily d WHERE d.brand_user_id = c.brand_user_id) AS status_from,
         (SELECT COUNT(*)::int FROM tiktok_ads_links l WHERE l.brand_user_id = c.brand_user_id) AS links_total,
         (SELECT COUNT(*)::int FROM tiktok_ads_links l
           WHERE l.brand_user_id = c.brand_user_id AND l.selected AND l.store_id <> '') AS links_selected,
         (SELECT COUNT(DISTINCT l.advertiser_id)::int FROM tiktok_ads_links l
           WHERE l.brand_user_id = c.brand_user_id AND l.ttam_linked) AS links_ttam,
         (last_sync_at IS NULL OR last_sync_at < now() - interval '5 minutes') AS stale,
         (connected_at < '${SCOPES_APPROVED_AT}'::timestamptz) AS before_approval,
         EXISTS (SELECT 1 FROM ads_scope_checks k WHERE k.brand_user_id = c.brand_user_id AND NOT k.ok) AS scope_refused
    FROM tiktok_ads_connections c WHERE brand_user_id = ?`;
type ConnRow = BrandConn & {
  stale: boolean; data_from: string | null; before_approval: boolean; scope_refused: boolean;
  creative_from: string | null; hourly_from: string | null; status_from: string | null;
};

export async function loadBrandBase(bid: number, range?: { from: string; to: string }) {
  let conn = await db.prepare(CONN_SQL).get<ConnRow>(bid);
  // DEMO rows are rebuilt relative to "now" so LIVE Sekarang stays alive.
  // Real accounts are synced by the cron only.
  if (conn?.demo && conn.stale) {
    await syncBrand(bid).catch(() => null);
    conn = await db.prepare(CONN_SQL).get<ConnRow>(bid);
  }
  // A connected TikTok Shop (shop picked) + no GMV Max data yet (not linked, or linked with no ad
  // account picked / synced): tabs run on Seller Center data instead of "Belum disambung" / empty ad views.
  const ads = conn && !conn.demo ? await adsState(bid) : null;
  const ads_ready = conn ? (conn.demo ? true : !!ads?.ready) : false;
  // shop_active = a TikTok Shop is connected (with or without GMV Max): Seller Center is then the main
  // LIVE source (Report LIVE, Ranking), GMV Max only adds spend / gross / ROI.
  const shop = await db
        .prepare(
          `SELECT EXISTS (
             SELECT 1 FROM tiktok_shop_connections c
               JOIN tiktok_shop_shops s ON s.brand_user_id = c.brand_user_id AND s.selected
              WHERE c.brand_user_id = ? AND c.revoked_at IS NULL) AS ok`
        )
        .get<{ ok: boolean }>(bid);
  return {
    configured: tiktokConfigured(),
    // Only a demo-flagged login (BRD-001) may ever see seeded data.
    demo_allowed: await demoAllowed(bid),
    shop_active: !!shop?.ok,
    ads_ready,
    // Linked with an ad account picked (no campaign yet) / ad accounts needing a rate → the ads hint's wording.
    ads_picked: !!ads?.picked,
    ads_no_rate: ads?.no_rate ?? [],
    // Ad accounts billing in another currency: converted at the brand's fixed rate (≈), or not counted (no rate).
    fx: conn && !conn.demo ? await fxInfo(bid, range) : null,
    data_from: conn?.data_from ?? null,
    // First day per source table: creative pages (Produk & Video, Creators, Product Card), LIVE by hour, Data Quality.
    data_from_by: conn ? { creative: conn.creative_from ?? null, hourly: conn.hourly_from ?? null, status: conn.status_from ?? null } : null,
    connection: conn
      ? {
          demo: !!conn.demo, scope: conn.scope, connected_at: conn.connected_at,
          // Stored sync / account-listing messages → the viewer's language (BM unchanged).
          last_sync_at: conn.last_sync_at, last_sync_ok: conn.last_sync_ok, last_error: serverText(conn.last_error),
          history_status: conn.history_status,
          links_total: Number(conn.links_total ?? 0), links_selected: Number(conn.links_selected ?? 0),
          links_ttam: Number(conn.links_ttam ?? 0),
          accounts_checked_at: conn.accounts_checked_at, accounts_info: serverText(conn.accounts_info),
          accounts_error: serverText(conn.accounts_error),
          upgrade: conn.demo || conn.disconnected_at
            ? null
            : { needed: !!conn.before_approval || !!conn.scope_refused, retry: !conn.before_approval && !!conn.scope_refused },
          disconnected_at: conn.disconnected_at ?? null,
        }
      : null,
  };
}

export const isDate = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The equally long window right before [from, to] — for "vs tempoh sebelum". */
export function prevRange(from: string, to: string): [string, string] {
  const f = new Date(`${from}T00:00:00Z`).getTime();
  const t = new Date(`${to}T00:00:00Z`).getTime();
  const days = Math.round((t - f) / 86400_000) + 1;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return [iso(f - days * 86400_000), iso(f - 86400_000)];
}
