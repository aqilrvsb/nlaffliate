import db from "@/lib/db";
import { syncBrand } from "@/lib/tiktokSync";
import { syncShop } from "@/lib/tiktokShopSync";

/**
 * LIVE Sekarang: pull today's LIVEs from TikTok for ONE brand right now —
 * GMV Max LIVE campaigns + rooms (spend / GMV / status) and the Seller Center
 * LIVE list — at most once per 100 s per brand (server-side, so several open
 * tabs or the 60 s auto-refresh never multiply TikTok calls). Both syncs keep
 * their own DB lock, so a pull never runs alongside the cron for the same data.
 */
export const LIVE_PULL_COOLDOWN_S = 100;

/** Today's LIVE numbers, to tell the viewer whether the pull changed anything. */
async function fingerprint(bid: number): Promise<string> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT concat_ws('|', COUNT(*), SUM(cost), SUM(gross_revenue), SUM(live_views), SUM(orders),
                           COUNT(*) FILTER (WHERE live_status = 'ONGOING'))
            FROM tiktok_live_rooms
           WHERE brand_user_id = ? AND launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS a,
         (SELECT concat_ws('|', COUNT(*), SUM(gmv), SUM(views), SUM(orders), COUNT(*) FILTER (WHERE ended_at IS NULL))
            FROM tiktok_shop_lives
           WHERE brand_user_id = ? AND stat_date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS b`
    )
    .get<{ a: string; b: string }>(bid, bid);
  return `${r?.a}#${r?.b}`;
}

export type LivePull = {
  /** false = within the cooldown: nothing was asked from TikTok. */
  pulled: boolean;
  /** Seconds until the next pull is allowed (cooldown only). */
  wait: number;
  changed: boolean;
  /** Last TikTok pull, Malaysia wall clock "YYYY-MM-DD HH:MM:SS". */
  at: string | null;
};

/** force: the brand pressed Refresh — every ticked ad account, not only the ones in the live lane. */
export async function pullLiveNow(bid: number, budgetMs = 22_000, opts: { force?: boolean } = {}): Promise<LivePull> {
  // Claim the slot atomically: only one caller per minute gets a row back.
  const claim = await db
    .prepare(
      `INSERT INTO brand_live_pulls (brand_user_id, pulled_at) VALUES (?, now())
       ON CONFLICT (brand_user_id) DO UPDATE SET pulled_at = now()
         WHERE brand_live_pulls.pulled_at < now() - make_interval(secs => ?)
       RETURNING brand_user_id`
    )
    .get(bid, LIVE_PULL_COOLDOWN_S);
  if (!claim) {
    const r = await db
      .prepare(
        `SELECT GREATEST(0, CEIL(? - EXTRACT(EPOCH FROM (now() - pulled_at))))::int AS wait, changed,
                to_char(pulled_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at
           FROM brand_live_pulls WHERE brand_user_id = ?`
      )
      .get<{ wait: number; changed: boolean | null; at: string }>(LIVE_PULL_COOLDOWN_S, bid);
    return { pulled: false, wait: r?.wait ?? LIVE_PULL_COOLDOWN_S, changed: false, at: r?.at ?? null };
  }
  const before = await fingerprint(bid);
  const t0 = Date.now();
  const ads = await db
    .prepare("SELECT 1 AS x FROM tiktok_ads_connections WHERE brand_user_id = ? AND (demo OR access_token_enc IS NOT NULL)")
    .get(bid);
  if (ads) await syncBrand(bid, Math.max(6_000, budgetMs - 8_000), "live", { force: opts.force }).catch(() => null);
  const shop = await db
    .prepare("SELECT 1 AS x FROM tiktok_shop_connections WHERE brand_user_id = ? AND revoked_at IS NULL")
    .get(bid);
  const left = budgetMs - (Date.now() - t0);
  if (shop && left > 4_000) await syncShop(bid, Math.min(9_000, left), "live").catch(() => null);
  const changed = (await fingerprint(bid)) !== before;
  const r = await db
    .prepare(
      `UPDATE brand_live_pulls SET pulled_at = now(), changed = ? WHERE brand_user_id = ?
       RETURNING to_char(pulled_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at`
    )
    .get<{ at: string }>(changed, bid);
  return { pulled: true, wait: LIVE_PULL_COOLDOWN_S, changed, at: r?.at ?? null };
}

/** Brands with a LIVE on air right now (GMV Max ONGOING room or a shop LIVE with no end yet). */
export async function brandsOnAir(): Promise<number[]> {
  const rows = await db
    .prepare(
      // Least recently pulled first, so with many brands on air nobody waits behind the same few.
      // A LIVE "on air" for over 12 h is a row whose end TikTok never sent us: not on air.
      `SELECT a.brand_user_id FROM (
         SELECT brand_user_id FROM tiktok_live_rooms
          WHERE NOT demo AND live_status = 'ONGOING'
            AND launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours'
         UNION
         SELECT brand_user_id FROM tiktok_shop_lives
          WHERE NOT demo AND ended_at IS NULL AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1
            AND started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours') a
       LEFT JOIN brand_live_pulls p USING (brand_user_id)
       ORDER BY p.pulled_at NULLS FIRST`
    )
    .all<{ brand_user_id: number }>();
  return rows.map((r) => Number(r.brand_user_id));
}
