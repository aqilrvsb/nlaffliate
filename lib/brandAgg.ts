import { createHash } from "node:crypto";
import db, { type TxQuery } from "@/lib/db";
import { aggUsable, dataStampNow, dataStampSql } from "@/lib/brandCache";
import { adsReady, joinShopLives, type JoinedLive } from "@/lib/shopJoin";

/**
 * Pre-aggregates for the Brand dashboard's heaviest reads — REPORT Affiliate, Report LIVE
 * targets, the shop LIVE list (+ Insight actions) and Sambungan — rebuilt by the sync worker
 * after each brand sync (app/api/cron/tiktok-sync).
 *
 * Same numbers by construction:
 *  - brand_live_join stores the finished rows of joinShopLives() itself, run once over the
 *    brand's whole history (a LIVE's ad match only looks at rooms around its own day);
 *  - every other table is a plain GROUP BY of the source rows at the grain the reads filter on
 *    (day / creator / video / ad-account pair), so a range read sums exactly the same numerics;
 *  - a build is tagged with the data stamp it was read at (dataStampSql). Readers use the tables
 *    only while that stamp is still the brand's current one (aggUsable) and otherwise compute
 *    from the source tables exactly as before. No build runs while a sync holds the brand, and a
 *    build whose stamp moved while it ran is thrown away (the next run redoes it).
 */

const ALL_FROM = "2000-01-01";
const ALL_TO = "2999-12-31";
const CHUNK = 400;
/**
 * LIVE join window (22 Dec 2026): a regular rebuild recomputes only the LIVEs of the last
 * LIVE_JOIN_WINDOW_DAYS days (MYT) — the regular syncs rewrite at most the last 7 days (week re-pull,
 * shop fine pass) — and keeps the older stored rows as they are. The two whole-history reads
 * (the stored hashes and the shop LIVEs) were the database's two most expensive statements.
 * A full rebuild still runs when anything that can change older days moved (fullSig: back-fill,
 * repair job, ticked ad accounts / shops, exchange rates, connect / disconnect, Organik/Iklan
 * readiness), once a night (00:00–07:00 MYT), at least every FULL_MAX_H hours, and for demo brands.
 */
const LIVE_JOIN_WINDOW_DAYS = 14;
const FULL_MAX_H = 30;
/** Everything that can rewrite days older than the window (not the per-sync timestamps). */
const FULL_SIG_SQL = `
  SELECT concat_ws('|',
    COALESCE((SELECT string_agg(concat_ws(',', demo, history_status, history_cursor, history_from, connected_at,
                                          disconnected_at, history_requested_at), ';')
                FROM tiktok_ads_connections WHERE brand_user_id = ?), '-'),
    COALESCE((SELECT COUNT(*) || '#' || COUNT(*) FILTER (WHERE selected) || '#' || COUNT(*) FILTER (WHERE history_done)
                FROM tiktok_ads_links WHERE brand_user_id = ?), '-'),
    COALESCE((SELECT string_agg(concat_ws(',', demo, history_status, history_cursor, history_from, connected_at, revoked_at), ';')
                FROM tiktok_shop_connections WHERE brand_user_id = ?), '-'),
    COALESCE((SELECT string_agg(shop_id, ',' ORDER BY shop_id) FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected), '-'),
    COALESCE((SELECT MAX(id) || '#' || SUM(weeks_done) || '#' || MAX(last_run_at) FROM tiktok_repair_jobs WHERE brand_user_id = ?), '-'),
    COALESCE((SELECT MAX(updated_at) || '#' || COUNT(*) FROM brand_fx_rates WHERE brand_user_id = ?), '-')) AS sig,
    COALESCE((SELECT bool_or(demo) FROM tiktok_ads_connections WHERE brand_user_id = ?), false)
      OR COALESCE((SELECT bool_or(demo) FROM tiktok_shop_connections WHERE brand_user_id = ?), false) AS demo,
    (SELECT sig FROM brand_agg_full WHERE brand_user_id = ?) AS full_sig,
    (SELECT built_at < now() - make_interval(hours => ${FULL_MAX_H})
         OR (EXTRACT(HOUR FROM now() AT TIME ZONE 'Asia/Kuala_Lumpur') < 7
             AND built_at < date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur')
       FROM brand_agg_full WHERE brand_user_id = ?) AS full_old,
    to_char((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - ${LIVE_JOIN_WINDOW_DAYS}, 'YYYY-MM-DD') AS win_from`;
type FullSig = { sig: string; demo: boolean; full_sig: string | null; full_old: boolean | null; win_from: string };
/** null = full rebuild (and the signature to store); else the first day of the window. */
export async function joinWindow(bid: number, ready: boolean, force = false): Promise<{ from: string | null; sig: string }> {
  const r = await db.prepare(FULL_SIG_SQL).get<FullSig>(...Array(10).fill(bid));
  const sig = `${r?.sig ?? "-"}|ready=${ready}`;
  const full = force || !r || r.demo || r.full_sig !== sig || r.full_old !== false;
  return { from: full ? null : r.win_from, sig };
}
/**
 * At most one rebuild attempt per brand per AGG_GAP_S (brand_agg_tries). A rebuild reads the brand's
 * WHOLE history; during LIVE hours the data stamp moves with every 2-minute pull and every sync, so a
 * rebuild after each of them was mostly thrown away ("moved") yet was the biggest DB cost of all —
 * on 20-12-2026 it saturated the pooler (reads 10–60 s, WhatsApp report slots at risk). Readers
 * compute from the source tables while the pre-aggregate is stale, so a later rebuild only costs speed.
 */
const AGG_GAP_S = 600;

export type AggResult = { built: boolean; reason?: string; ms: number; lives?: number; changed?: number; window?: string };

/**
 * Each derived table: rebuild from source, writing only rows that changed (all `?` = brand id).
 * The NOT EXISTS filter drops rows already stored as-is BEFORE the insert: ON CONFLICT … DO UPDATE
 * … WHERE would skip them too, but only after locking each one — a WAL record and a dirtied page
 * per row, every rebuild. That made no-op rebuilds a third of all database writes.
 */
const DERIVED: { sql: string; params: number }[] = [
  {
    // REPORT Affiliate: shop-video GMV + SKU orders per creator per day.
    params: 4,
    sql: `
      WITH src AS (
        SELECT shop_id, stat_date, lower(creator_username) AS k, MAX(creator_username) AS username,
               MAX(author_type) AS author_type, SUM(gmv) AS gmv, SUM(sku_orders) AS orders
          FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND creator_username IS NOT NULL
         GROUP BY 1, 2, 3),
      gone AS (
        DELETE FROM brand_creator_video_daily d WHERE d.brand_user_id = ?
           AND NOT EXISTS (SELECT 1 FROM src WHERE src.shop_id = d.shop_id AND src.stat_date = d.stat_date AND src.k = d.k))
      INSERT INTO brand_creator_video_daily AS t (brand_user_id, shop_id, stat_date, k, username, author_type, gmv, orders)
      SELECT ?, shop_id, stat_date, k, username, author_type, gmv, orders FROM src
       WHERE NOT EXISTS (SELECT 1 FROM brand_creator_video_daily o
                          WHERE o.brand_user_id = ? AND o.shop_id = src.shop_id AND o.stat_date = src.stat_date AND o.k = src.k
                            AND (o.username, o.author_type, o.gmv, o.orders)
                                IS NOT DISTINCT FROM (src.username, src.author_type, src.gmv, src.orders))
      ON CONFLICT (brand_user_id, shop_id, stat_date, k) DO UPDATE
         SET username = EXCLUDED.username, author_type = EXCLUDED.author_type, gmv = EXCLUDED.gmv, orders = EXCLUDED.orders
       WHERE (t.username, t.author_type, t.gmv, t.orders)
             IS DISTINCT FROM (EXCLUDED.username, EXCLUDED.author_type, EXCLUDED.gmv, EXCLUDED.orders)`,
  },
  {
    // REPORT Affiliate: videos by posting day (content = DISTINCT videos posted in range).
    params: 4,
    sql: `
      WITH src AS (
        SELECT shop_id, posted_at::date AS post_day, lower(creator_username) AS k, video_id,
               MAX(creator_username) AS username, MAX(author_type) AS author_type
          FROM tiktok_shop_video_daily
         WHERE brand_user_id = ? AND creator_username IS NOT NULL AND posted_at IS NOT NULL
         GROUP BY 1, 2, 3, 4),
      gone AS (
        DELETE FROM brand_creator_posts d WHERE d.brand_user_id = ?
           AND NOT EXISTS (SELECT 1 FROM src WHERE src.shop_id = d.shop_id AND src.post_day = d.post_day
                                               AND src.k = d.k AND src.video_id = d.video_id))
      INSERT INTO brand_creator_posts AS t (brand_user_id, shop_id, post_day, k, video_id, username, author_type)
      SELECT ?, shop_id, post_day, k, video_id, username, author_type FROM src
       WHERE NOT EXISTS (SELECT 1 FROM brand_creator_posts o
                          WHERE o.brand_user_id = ? AND o.shop_id = src.shop_id AND o.post_day = src.post_day
                            AND o.k = src.k AND o.video_id = src.video_id
                            AND (o.username, o.author_type) IS NOT DISTINCT FROM (src.username, src.author_type))
      ON CONFLICT (brand_user_id, shop_id, post_day, k, video_id) DO UPDATE
         SET username = EXCLUDED.username, author_type = EXCLUDED.author_type
       WHERE (t.username, t.author_type) IS DISTINCT FROM (EXCLUDED.username, EXCLUDED.author_type)`,
  },
  {
    // Sambungan: GMV Max LIVE rooms per ad-account + shop pair (a NULL shop never matches a pair).
    params: 4,
    sql: `
      WITH src AS (
        SELECT advertiser_id, store_id, COUNT(*)::int AS rooms,
               to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_row
          FROM tiktok_live_rooms WHERE brand_user_id = ? AND store_id IS NOT NULL GROUP BY 1, 2),
      gone AS (
        DELETE FROM brand_pair_stats d WHERE d.brand_user_id = ?
           AND NOT EXISTS (SELECT 1 FROM src WHERE src.advertiser_id = d.advertiser_id AND src.store_id = d.store_id))
      INSERT INTO brand_pair_stats AS t (brand_user_id, advertiser_id, store_id, rooms, last_row)
      SELECT ?, advertiser_id, store_id, rooms, last_row FROM src
       WHERE NOT EXISTS (SELECT 1 FROM brand_pair_stats o
                          WHERE o.brand_user_id = ? AND o.advertiser_id = src.advertiser_id AND o.store_id = src.store_id
                            AND (o.rooms, o.last_row) IS NOT DISTINCT FROM (src.rooms, src.last_row))
      ON CONFLICT (brand_user_id, advertiser_id, store_id) DO UPDATE
         SET rooms = EXCLUDED.rooms, last_row = EXCLUDED.last_row
       WHERE (t.rooms, t.last_row) IS DISTINCT FROM (EXCLUDED.rooms, EXCLUDED.last_row)`,
  },
  {
    // Sambungan: GMV Max spend per pair per day (the 30-day window is applied at read time).
    params: 4,
    sql: `
      WITH src AS (
        SELECT advertiser_id, store_id, stat_date, SUM(cost) AS cost, COALESCE(bool_or(cost > 0), false) AS has_spend
          FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? GROUP BY 1, 2, 3),
      gone AS (
        DELETE FROM brand_pair_cost_daily d WHERE d.brand_user_id = ?
           AND NOT EXISTS (SELECT 1 FROM src WHERE src.advertiser_id = d.advertiser_id AND src.store_id = d.store_id
                                               AND src.stat_date = d.stat_date))
      INSERT INTO brand_pair_cost_daily AS t (brand_user_id, advertiser_id, store_id, stat_date, cost, has_spend)
      SELECT ?, advertiser_id, store_id, stat_date, cost, has_spend FROM src
       WHERE NOT EXISTS (SELECT 1 FROM brand_pair_cost_daily o
                          WHERE o.brand_user_id = ? AND o.advertiser_id = src.advertiser_id AND o.store_id = src.store_id
                            AND o.stat_date = src.stat_date
                            AND (o.cost, o.has_spend) IS NOT DISTINCT FROM (src.cost, src.has_spend))
      ON CONFLICT (brand_user_id, advertiser_id, store_id, stat_date) DO UPDATE
         SET cost = EXCLUDED.cost, has_spend = EXCLUDED.has_spend
       WHERE (t.cost, t.has_spend) IS DISTINCT FROM (EXCLUDED.cost, EXCLUDED.has_spend)`,
  },
  {
    // Report LIVE: TikTok Target ROI per LIVE account per day — same pick order as the live query.
    params: 4,
    sql: `
      WITH src AS (
        SELECT DISTINCT ON (tt_account_name, stat_date) tt_account_name, stat_date, roas_bid
          FROM tiktok_gmv_campaign_daily
         WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL AND roas_bid > 0
         ORDER BY tt_account_name, stat_date, cost DESC NULLS LAST, campaign_id, advertiser_id),
      gone AS (
        DELETE FROM brand_live_targets d WHERE d.brand_user_id = ?
           AND NOT EXISTS (SELECT 1 FROM src WHERE src.tt_account_name = d.tt_account_name AND src.stat_date = d.stat_date))
      INSERT INTO brand_live_targets AS t (brand_user_id, tt_account_name, stat_date, roas_bid)
      SELECT ?, tt_account_name, stat_date, roas_bid FROM src
       WHERE NOT EXISTS (SELECT 1 FROM brand_live_targets o
                          WHERE o.brand_user_id = ? AND o.tt_account_name = src.tt_account_name AND o.stat_date = src.stat_date
                            AND o.roas_bid IS NOT DISTINCT FROM src.roas_bid)
      ON CONFLICT (brand_user_id, tt_account_name, stat_date) DO UPDATE
         SET roas_bid = EXCLUDED.roas_bid
       WHERE t.roas_bid IS DISTINCT FROM EXCLUDED.roas_bid`,
  },
  {
    // Affiliate picker: every TikTok account key seen in the brand's data.
    params: 6,
    sql: `
      WITH src AS (
        SELECT lower(creator_username) AS k FROM tiktok_shop_lives WHERE brand_user_id = ? AND creator_username IS NOT NULL
        UNION SELECT lower(creator_nickname) FROM tiktok_shop_lives WHERE brand_user_id = ? AND creator_nickname IS NOT NULL
        UNION SELECT lower(creator_username) FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND creator_username IS NOT NULL
        UNION SELECT lower(ltrim(tt_account_name, '@')) FROM tiktok_live_rooms WHERE brand_user_id = ? AND tt_account_name IS NOT NULL),
      gone AS (
        DELETE FROM brand_accounts d WHERE d.brand_user_id = ? AND NOT EXISTS (SELECT 1 FROM src WHERE src.k = d.k))
      INSERT INTO brand_accounts (brand_user_id, k) SELECT ?, k FROM src
      ON CONFLICT (brand_user_id, k) DO NOTHING`,
  },
];

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/**
 * Bring one brand's pre-aggregates up to its current data. Cheap no-op when they already are
 * (`reason: "fresh"`); skipped while a sync holds the brand (`"locked"`). Never throws for a
 * stale/raced build — the readers simply keep computing from the source tables.
 */
export async function refreshBrandAgg(bid: number, opts: { force?: boolean } = {}): Promise<AggResult> {
  const t0 = Date.now();
  const done = (built: boolean, reason?: string, extra: Partial<AggResult> = {}): AggResult => ({
    built, reason, ms: Date.now() - t0, ...extra,
  });

  const head = await db
    .prepare(
      `SELECT clock_timestamp() AS read_at, ${dataStampSql("?")} AS a,
              EXISTS (SELECT 1 FROM tiktok_ads_connections WHERE brand_user_id = ? AND sync_lock_until > now())
           OR EXISTS (SELECT 1 FROM tiktok_shop_connections WHERE brand_user_id = ? AND sync_lock_until > now()) AS busy,
              (SELECT stamp FROM brand_agg_state WHERE brand_user_id = ?) AS st,
              (SELECT ads_ready FROM brand_agg_state WHERE brand_user_id = ?) AS sr`
    )
    .get<{ read_at: Date; a: string; busy: boolean; st: string | null; sr: boolean | null }>(
      ...Array(7).fill(bid), bid, bid, bid, bid
    );
  if (!head) return done(false, "no-head");
  if (head.busy) return done(false, "locked");
  const ready = await adsReady(bid);
  // "!stamp" = built for this data but not representable (duplicate LIVE id): don't redo it every run.
  if (!opts.force && (head.st === head.a || head.st === `!${head.a}`) && head.sr === ready) return done(false, "fresh");
  if (!opts.force) {
    const claim = await db
      .prepare(
        `INSERT INTO brand_agg_tries (brand_user_id, tried_at) VALUES (?, now())
         ON CONFLICT (brand_user_id) DO UPDATE SET tried_at = now()
          WHERE brand_agg_tries.tried_at < now() - make_interval(secs => ?)
         RETURNING 1 AS ok`
      )
      .get<{ ok: number }>(bid, AGG_GAP_S);
    if (!claim) return done(false, "throttled");
  }

  // The LIVE join, computed by the very function the reads use: the whole history, or only the window.
  const win = await joinWindow(bid, ready, !!opts.force || (head.st ?? "").startsWith("!"));
  const rows = await joinShopLives(bid, win.from ?? ALL_FROM, ALL_TO, ready);
  const ids = new Set<string>();
  let dup = false;
  for (const r of rows) {
    if (ids.has(r.live_id)) dup = true;
    ids.add(r.live_id);
  }
  const old = win.from
    ? await db
        .prepare(`SELECT live_id, h FROM brand_live_join WHERE brand_user_id = ? AND stat_date >= ?::date`)
        .all<{ live_id: string; h: string }>(bid, win.from)
    : await db
        .prepare(`SELECT live_id, h FROM brand_live_join WHERE brand_user_id = ?`)
        .all<{ live_id: string; h: string }>(bid);
  const oldH = new Map(old.map((o) => [o.live_id, o.h]));
  const removed = old.filter((o) => !ids.has(o.live_id)).map((o) => o.live_id);
  const changed: { live_id: string; stat_date: string; started_at: string | null; h: string; row: string }[] = [];
  for (const r of rows) {
    const json = JSON.stringify(r);
    const h = md5(json);
    if (oldH.get(r.live_id) !== h) changed.push({ live_id: r.live_id, stat_date: r.date, started_at: r.started_at, h, row: json });
  }

  const state = (q: TxQuery, stamp: string | null, error: string | null) =>
    q(
      `INSERT INTO brand_agg_state (brand_user_id, stamp, ads_ready, read_at, built_at, build_ms, lives, error)
       VALUES (?, ?, ?, ?, now(), ?, ?, ?)
       ON CONFLICT (brand_user_id) DO UPDATE
          SET stamp = EXCLUDED.stamp, ads_ready = EXCLUDED.ads_ready, read_at = EXCLUDED.read_at, built_at = now(),
              build_ms = EXCLUDED.build_ms, lives = EXCLUDED.lives, error = EXCLUDED.error`,
      bid, stamp, ready, head.read_at, Date.now() - t0, rows.length, error
    );

  const outcome = await db.tx(async (q) => {
    // One build per brand at a time; a newer build that already committed wins.
    await q(`SELECT pg_advisory_xact_lock(7311, ?::int)`, bid);
    const cur = (await q<{ read_at: Date | null }>(`SELECT read_at FROM brand_agg_state WHERE brand_user_id = ?`, bid))[0];
    if (cur?.read_at && new Date(cur.read_at).getTime() > new Date(head.read_at).getTime()) return "newer";
    if ((await dataStampNow(bid, q)) !== head.a) return "moved";
    if (dup) {
      // Two shops reporting one LIVE id: not representable here — readers stay on the source tables.
      await state(q, `!${head.a}`, "duplicate live_id");
      return "dup";
    }
    if (removed.length)
      await q(
        `DELETE FROM brand_live_join WHERE brand_user_id = ? AND live_id IN (SELECT json_array_elements_text(?::text::json))`,
        bid, JSON.stringify(removed)
      );
    for (let i = 0; i < changed.length; i += CHUNK)
      await q(
        `INSERT INTO brand_live_join (brand_user_id, live_id, stat_date, started_at, h, row)
         SELECT ?, x.live_id, x.stat_date::date, x.started_at::timestamp, x.h, x.row::json
           FROM json_to_recordset(?::text::json) AS x(live_id text, stat_date text, started_at text, h text, row text)
         ON CONFLICT (brand_user_id, live_id) DO UPDATE
            SET stat_date = EXCLUDED.stat_date, started_at = EXCLUDED.started_at, h = EXCLUDED.h, row = EXCLUDED.row`,
        bid, JSON.stringify(changed.slice(i, i + CHUNK))
      );
    for (const d of DERIVED) await q(d.sql, ...Array(d.params).fill(bid));
    await state(q, head.a, null);
    if (!win.from)
      await q(
        `INSERT INTO brand_agg_full (brand_user_id, sig, built_at) VALUES (?, ?, now())
         ON CONFLICT (brand_user_id) DO UPDATE SET sig = EXCLUDED.sig, built_at = now()`,
        bid, win.sig
      );
    return "ok";
  });
  return done(outcome === "ok", outcome === "ok" ? undefined : outcome, {
    lives: rows.length, changed: changed.length + removed.length, window: win.from ?? "all",
  });
}

/** Brands whose pre-aggregate no longer matches their data (or was never built), oldest build first. */
export async function staleAggBrands(): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT b.id FROM (SELECT brand_user_id AS id FROM tiktok_shop_connections
                         UNION SELECT brand_user_id FROM tiktok_ads_connections) b
         LEFT JOIN brand_agg_state g ON g.brand_user_id = b.id
        CROSS JOIN LATERAL (SELECT ${dataStampSql("b.id")} AS a) s
        WHERE g.stamp IS DISTINCT FROM s.a AND g.stamp IS DISTINCT FROM '!' || s.a
          AND NOT EXISTS (SELECT 1 FROM brand_agg_tries t
                           WHERE t.brand_user_id = b.id AND t.tried_at >= now() - make_interval(secs => ${AGG_GAP_S}))
        ORDER BY g.built_at NULLS FIRST, b.id`
    )
    .all<{ id: number }>();
  return rows.map((r) => Number(r.id));
}

/* ───────────────────────── readers ───────────────────────── */

/**
 * joinShopLives() for a range: from brand_live_join while it matches the brand's current data,
 * else computed from the source tables. `ready` = Organik/Iklan readiness (computed if omitted);
 * `agg` forces one path (the zero-diff check runs both).
 */
export async function joinedLives(bid: number, from: string, to: string, ready?: boolean, agg?: boolean): Promise<JoinedLive[]> {
  const r = ready ?? (await adsReady(bid));
  if (agg ?? (await aggUsable(bid, r))) {
    const rows = await db
      .prepare(
        `SELECT row FROM brand_live_join
          WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date
          ORDER BY started_at DESC, live_id`
      )
      .all<{ row: JoinedLive }>(bid, from, to);
    return rows.map((x) => x.row);
  }
  return joinShopLives(bid, from, to, r);
}

/** REPORT Affiliate shop videos per creator: GMV + SKU orders on days in range, videos POSTED in range. */
export type CreatorVideos = { username: string; author_type: string | null; gmv: number; orders: number; posts: number };

export const CREATOR_VIDEOS_LIVE_SQL = `
  WITH v AS (
    SELECT lower(creator_username) AS k, MAX(creator_username) AS username, MAX(author_type) AS author_type,
           SUM(gmv)::float8 AS gmv, SUM(sku_orders)::int AS orders
      FROM tiktok_shop_video_daily
     WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date AND creator_username IS NOT NULL
     GROUP BY 1),
  c AS (
    SELECT lower(creator_username) AS k, MAX(creator_username) AS username, MAX(author_type) AS author_type,
           COUNT(DISTINCT video_id)::int AS posts
      FROM tiktok_shop_video_daily
     WHERE brand_user_id = ? AND shop_id = ? AND posted_at >= ?::date AND posted_at < (?::date + 1)
       AND creator_username IS NOT NULL
     GROUP BY 1)
  SELECT COALESCE(v.username, c.username) AS username, COALESCE(v.author_type, c.author_type) AS author_type,
         COALESCE(v.gmv, 0) AS gmv, COALESCE(v.orders, 0) AS orders, COALESCE(c.posts, 0) AS posts
    FROM v FULL JOIN c ON c.k = v.k
   ORDER BY 1, 2`;

const CREATOR_VIDEOS_AGG_SQL = `
  WITH v AS (
    SELECT k, MAX(username) AS username, MAX(author_type) AS author_type,
           SUM(gmv)::float8 AS gmv, SUM(orders)::int AS orders
      FROM brand_creator_video_daily
     WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
     GROUP BY 1),
  c AS (
    SELECT k, MAX(username) AS username, MAX(author_type) AS author_type, COUNT(DISTINCT video_id)::int AS posts
      FROM brand_creator_posts
     WHERE brand_user_id = ? AND shop_id = ? AND post_day BETWEEN ?::date AND ?::date
     GROUP BY 1)
  SELECT COALESCE(v.username, c.username) AS username, COALESCE(v.author_type, c.author_type) AS author_type,
         COALESCE(v.gmv, 0) AS gmv, COALESCE(v.orders, 0) AS orders, COALESCE(c.posts, 0) AS posts
    FROM v FULL JOIN c ON c.k = v.k
   ORDER BY 1, 2`;

export async function creatorVideos(bid: number, shop: string, from: string, to: string, agg: boolean): Promise<CreatorVideos[]> {
  return db
    .prepare(agg ? CREATOR_VIDEOS_AGG_SQL : CREATOR_VIDEOS_LIVE_SQL)
    .all<CreatorVideos>(bid, shop, from, to, bid, shop, from, to);
}

/** Every TikTok account key in the brand's data (affiliate picker), sorted. */
export async function brandAccountKeys(bid: number, agg: boolean): Promise<string[]> {
  const rows = agg
    ? await db.prepare(`SELECT k FROM brand_accounts WHERE brand_user_id = ? ORDER BY k`).all<{ k: string }>(bid)
    : await db
        .prepare(
          `SELECT lower(creator_username) AS k FROM tiktok_shop_lives WHERE brand_user_id = ? AND creator_username IS NOT NULL
           UNION SELECT lower(creator_nickname) FROM tiktok_shop_lives WHERE brand_user_id = ? AND creator_nickname IS NOT NULL
           UNION SELECT lower(creator_username) FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND creator_username IS NOT NULL
           UNION SELECT lower(ltrim(tt_account_name, '@')) FROM tiktok_live_rooms WHERE brand_user_id = ? AND tt_account_name IS NOT NULL
           ORDER BY 1`
        )
        .all<{ k: string }>(bid, bid, bid, bid);
  return rows.map((r) => r.k);
}

/** Sambungan: GMV Max LIVE rooms per ad-account + shop pair. */
export async function pairRooms(bid: number, agg: boolean) {
  return db
    .prepare(
      agg
        ? `SELECT advertiser_id, store_id, rooms, last_row FROM brand_pair_stats WHERE brand_user_id = ?`
        : `SELECT advertiser_id, store_id, COUNT(*)::int AS rooms,
                  to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_row
             FROM tiktok_live_rooms WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
    )
    .all<{ advertiser_id: string; store_id: string; rooms: number; last_row: string }>(bid);
}

/** Sambungan: per pair, the last day with ad spend + spend of the last 30 days (RM, converted if needed). */
export async function pairSpend(bid: number, agg: boolean) {
  return db
    .prepare(
      agg
        ? `SELECT advertiser_id, store_id, to_char(MAX(stat_date) FILTER (WHERE has_spend), 'YYYY-MM-DD') AS last_spend,
                  SUM(cost) FILTER (WHERE stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 29)::float8 AS spend_30d
             FROM brand_pair_cost_daily WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
        : `SELECT advertiser_id, store_id, to_char(MAX(stat_date) FILTER (WHERE cost > 0), 'YYYY-MM-DD') AS last_spend,
                  SUM(cost) FILTER (WHERE stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 29)::float8 AS spend_30d
             FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? GROUP BY advertiser_id, store_id`
    )
    .all<{ advertiser_id: string; store_id: string; last_spend: string | null; spend_30d: number | null }>(bid);
}

/** Report LIVE: TikTok "Target ROI" (roas_bid) of each LIVE account's campaign, latest on or before `to`. */
export async function liveTargets(bid: number, to: string, agg: boolean) {
  return db
    .prepare(
      agg
        ? `SELECT DISTINCT ON (tt_account_name) tt_account_name, roas_bid::float8 AS roas_bid
             FROM brand_live_targets WHERE brand_user_id = ? AND stat_date <= ?::date
            ORDER BY tt_account_name, stat_date DESC`
        : `SELECT DISTINCT ON (tt_account_name) tt_account_name, roas_bid::float8 AS roas_bid
             FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL
              AND roas_bid > 0 AND stat_date <= ?::date
            -- several LIVE campaigns of one account on one day: the one that spent most (fixed tie order)
            ORDER BY tt_account_name, stat_date DESC, cost DESC NULLS LAST, campaign_id, advertiser_id`
    )
    .all<{ tt_account_name: string; roas_bid: number }>(bid, to);
}
