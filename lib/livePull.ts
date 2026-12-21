import db from "@/lib/db";
import { syncBrand } from "@/lib/tiktokSync";
import { syncShop } from "@/lib/tiktokShopSync";
import { getSetting } from "@/lib/settings";
import { waSlotSoon } from "@/lib/liveWaReport";

/**
 * LIVE Sekarang: pull today's LIVEs from TikTok for ONE brand right now, each source behind its own
 * per-brand gate (server-side, so several open tabs or the 60 s auto-refresh never multiply calls):
 *  - Marketing API (GMV Max LIVE campaigns + rooms: spend / ROAS): at most once per 100 s while LIVE
 *    Sekarang is open or a WhatsApp report is near, else every ~6 min (liveGaps); with a LIVE on air
 *    the 2-minute lane pulls it too. TikTok's ad numbers move slowly, so faster adds report calls
 *    without fresher numbers.
 *  - Shop API (Seller Center LIVE list + today's total: sales, views, orders): every 55 s while the
 *    brand has a LIVE on air, so each card's "dikemas kini" moves every minute; else every 100 s.
 *    TikTok Shop limits per app × shop (suggested start for analytics: 0.2–1 call/s per shop); one
 *    pull is ~5 calls, i.e. ~0.08 call/s per shop.
 * Both syncs keep their own DB lock, so a pull never runs alongside the cron for the same data.
 */
export const LIVE_PULL_COOLDOWN_S = 100;
/**
 * GMV Max LIVE pull cadence (report-call budget for many brands): every LIVE_PULL_COOLDOWN_S while
 * someone has LIVE Sekarang open (viewed in the last 3 min) or a WhatsApp report of the brand is
 * within 10 min; otherwise every idle seconds (~6 min with the 2-minute cron). Settings, so one
 * change reverts it: live_ads_gap_viewed_s, live_ads_gap_idle_s. Seller Center stays at 60 s.
 */
let gapCache: { at: number; viewed: number; idle: number } | null = null;
export async function liveGaps(): Promise<{ viewed: number; idle: number }> {
  if (gapCache && Date.now() - gapCache.at < 60_000) return gapCache;
  const num = async (k: string, d: number, lo: number, hi: number) => {
    const v = Number(await getSetting(k).catch(() => null));
    return Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : d;
  };
  gapCache = { at: Date.now(), viewed: await num("live_ads_gap_viewed_s", LIVE_PULL_COOLDOWN_S, 50, 600), idle: await num("live_ads_gap_idle_s", 340, 50, 1800) };
  return gapCache;
}
export const SHOP_LIVE_COOLDOWN_S = 55;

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
export async function pullLiveNow(bid: number, budgetMs = 22_000, opts: { force?: boolean; viewer?: boolean } = {}): Promise<LivePull> {
  // Claim each source's slot atomically: only one caller per gate gets a row back.
  await db
    .prepare("INSERT INTO brand_live_pulls (brand_user_id, pulled_at) VALUES (?, now() - interval '1 hour') ON CONFLICT (brand_user_id) DO NOTHING")
    .run(bid);
  // LIVE Sekarang open (its 60-second refresh comes here): the brand keeps the viewer cadence for 3 min.
  if (opts.viewer) await db.prepare("UPDATE brand_live_pulls SET viewed_at = now() WHERE brand_user_id = ?").run(bid);
  const gaps = await liveGaps();
  const fast = !!opts.viewer || (await waSlotSoon(bid).catch(() => true));
  const adsClaim = await db
    .prepare(
      `UPDATE brand_live_pulls SET pulled_at = now()
        WHERE brand_user_id = ? AND pulled_at < now() - make_interval(secs => CASE
              WHEN ?::boolean OR viewed_at > now() - interval '3 minutes' THEN ?::int ELSE ?::int END)
        RETURNING brand_user_id`
    )
    .get(bid, fast, gaps.viewed, gaps.idle);
  const shopClaim = await db
    .prepare(
      `UPDATE brand_live_pulls SET shop_pulled_at = now()
        WHERE brand_user_id = ?
          AND (shop_pulled_at IS NULL OR shop_pulled_at < now() - make_interval(secs => CASE WHEN EXISTS (
                SELECT 1 FROM tiktok_shop_lives
                 WHERE brand_user_id = ? AND NOT demo AND ended_at IS NULL
                   AND started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours')
              THEN ?::int ELSE ?::int END))
        RETURNING brand_user_id`
    )
    .get(bid, bid, SHOP_LIVE_COOLDOWN_S, LIVE_PULL_COOLDOWN_S);
  const state = () =>
    db
      .prepare(
        `SELECT LEAST(GREATEST(0, CEIL(?::int - EXTRACT(EPOCH FROM (now() - pulled_at)))),
                      GREATEST(0, CEIL(?::int - EXTRACT(EPOCH FROM (now() - COALESCE(shop_pulled_at, pulled_at))))))::int AS wait,
                to_char(GREATEST(pulled_at, shop_pulled_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at
           FROM brand_live_pulls WHERE brand_user_id = ?`
      )
      .get<{ wait: number; at: string }>(LIVE_PULL_COOLDOWN_S, SHOP_LIVE_COOLDOWN_S, bid);
  if (!adsClaim && !shopClaim) {
    const r = await state();
    return { pulled: false, wait: r?.wait ?? SHOP_LIVE_COOLDOWN_S, changed: false, at: r?.at ?? null };
  }
  const before = await fingerprint(bid);
  const t0 = Date.now();
  const ads = adsClaim
    ? await db
        .prepare("SELECT 1 AS x FROM tiktok_ads_connections WHERE brand_user_id = ? AND (demo OR access_token_enc IS NOT NULL)")
        .get(bid)
    : null;
  if (ads) await syncBrand(bid, Math.max(6_000, budgetMs - 8_000), "live", { force: opts.force }).catch(() => null);
  const shop = shopClaim
    ? await db.prepare("SELECT 1 AS x FROM tiktok_shop_connections WHERE brand_user_id = ? AND revoked_at IS NULL").get(bid)
    : null;
  const left = budgetMs - (Date.now() - t0);
  if (shop && left > 4_000) await syncShop(bid, Math.min(9_000, left), "live").catch(() => null);
  const changed = (await fingerprint(bid)) !== before;
  await db
    .prepare(
      `UPDATE brand_live_pulls SET changed = ?,
              pulled_at = CASE WHEN ?::boolean THEN now() ELSE pulled_at END,
              shop_pulled_at = CASE WHEN ?::boolean THEN now() ELSE shop_pulled_at END
        WHERE brand_user_id = ?`
    )
    .run(changed, !!adsClaim, !!shopClaim, bid);
  const r = await state();
  return { pulled: true, wait: r?.wait ?? SHOP_LIVE_COOLDOWN_S, changed, at: r?.at ?? null };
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
