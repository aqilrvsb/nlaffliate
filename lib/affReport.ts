import db from "@/lib/db";
import { aggUsable } from "@/lib/brandCache";
import { creatorVideos, joinedLives } from "@/lib/brandAgg";
import { accKey, affiliateTags, affTag } from "@/lib/affiliateLabels";
import { brandDemo, creativeCte, creativePlan, planNote } from "@/lib/creativeSource";

/** Totals of one TikTok account over the range. */
export type AffTotals = {
  lives: number; secs: number; live_gmv: number; video_gmv: number; orders: number; viewers: number; contents: number;
  /** GMV Max spend (RM): matched LIVE rooms (same as Report LIVE) + product-campaign video creatives. */
  spend: number;
};
/** One row of the owner's Affiliate sheet: one TikTok account (@username) from the shop data. */
export type AffAccount = AffTotals & {
  acc: string; username: string; nickname: string | null; types: string[];
  /** "Name (AFL-…)" of the registered affiliate whose TikTok link this account is (display only). */
  aff?: string | null;
};

const zero = (): AffTotals => ({ lives: 0, secs: 0, live_gmv: 0, video_gmv: 0, orders: 0, viewers: 0, contents: 0, spend: 0 });
const add = (a: AffTotals, b: AffTotals) => {
  a.lives += b.lives; a.secs += b.secs; a.live_gmv += b.live_gmv; a.video_gmv += b.video_gmv;
  a.orders += b.orders; a.viewers += b.viewers; a.contents += b.contents; a.spend += b.spend;
};

/**
 * GMV Max video spend per TikTok account (RM — stored converted, lib/fx.ts), product campaigns
 * only (LIVE campaigns have no creative rows, so nothing overlaps the LIVE room spend).
 * The creative's tt_account_name is the DISPLAY name, so the account is found by the post id
 * (item_id = shop video id → its @username), else display name → @username from the shop's
 * LIVE list. What still has no account comes back with username null.
 */
const VIDEO_SPEND_SQL = (cx: string) => `
  WITH ${cx},
  c AS (
    SELECT item_id, SUM(cost_pos) AS cost FROM cx WHERE cost_pos > 0 GROUP BY item_id),
  sv AS (
    SELECT DISTINCT ON (video_id) video_id, creator_username FROM tiktok_shop_video_daily
     WHERE brand_user_id = ? AND shop_id = ? AND creator_username IS NOT NULL AND video_id IN (SELECT item_id FROM c)
     ORDER BY video_id, stat_date DESC),
  tt AS (
    SELECT item_id, MAX(tt_account_name) AS tt FROM tiktok_gmv_creatives
     WHERE brand_user_id = ? AND item_id IN (SELECT item_id FROM c) GROUP BY item_id),
  nk AS (
    SELECT DISTINCT ON (lower(creator_nickname)) lower(creator_nickname) AS nk, creator_username AS u
      FROM tiktok_shop_lives
     WHERE brand_user_id = ? AND creator_nickname IS NOT NULL AND creator_username IS NOT NULL
     ORDER BY lower(creator_nickname), stat_date DESC)
  SELECT COALESCE(sv.creator_username, nk.u) AS username, SUM(c.cost)::float8 AS cost
    FROM c LEFT JOIN sv ON sv.video_id = c.item_id
           LEFT JOIN tt ON tt.item_id = c.item_id
           LEFT JOIN nk ON nk.nk = lower(tt.tt)
   GROUP BY 1`;
const wallMs = (s: string) => Date.parse(`${s.replace(" ", "T").slice(0, 19)}Z`);

/** LIVE length; a LIVE still on air counts up to now (Malaysia wall clock), same as the LIVE tabs. */
function liveSecs(started: string, ended: string | null): number {
  const start = wallMs(started);
  if (ended) return Math.max(0, (wallMs(ended) - start) / 1000);
  const now = Date.now() + 8 * 3600_000;
  return now - start < 24 * 3600_000 ? Math.max(0, (now - start) / 1000) : 0;
}

/**
 * Affiliate tab — one row per TikTok account (@username) over the range, from TikTok Shop
 * analytics only: LIVE (every shop LIVE by @creator; near real time today) + shop videos
 * ("Beg Kuning", T+1). Every account in the data is its own row (zero-sales ones included),
 * sorted by Total Sales; never grouped. An account whose TikTok link belongs to a registered
 * affiliate carries `aff` = "Name (AFL-…)" for display (owner's format), nothing else.
 */
export async function affiliateReport(bid: number, shop: string, from: string, to: string, adsReady: boolean, useAgg?: boolean) {
  const accs = new Map<string, AffAccount>();
  const acc = (username: string, nickname: string | null) => {
    const k = accKey(username);
    let a = accs.get(k);
    if (!a) { a = { ...zero(), acc: k, username, nickname, types: [] }; accs.set(k, a); }
    if (!a.nickname && nickname) a.nickname = nickname;
    return a;
  };

  // LIVE — the same matched rows as Report LIVE, so Viewer follows its rule
  // (GMV Max LIVE views when the LIVE has an ad match, else Seller Center views).
  // Pre-aggregated when it matches the current data (lib/brandAgg.ts), else computed — same rows either way.
  const agg = useAgg ?? (await aggUsable(bid, adsReady));
  const lives = await joinedLives(bid, from, to, adsReady, agg);
  for (const l of lives) {
    const name = l.creator_username || l.creator_nickname;
    if (!name) continue;
    const a = acc(name, l.creator_nickname && l.creator_nickname !== name ? l.creator_nickname : null);
    a.lives += 1;
    a.secs += liveSecs(l.started_at, l.ended_at);
    a.live_gmv += Number(l.gmv) || 0;
    a.orders += Number(l.sku_orders) || 0;
    a.viewers += adsReady && l.ad_match && (l.ad_views ?? 0) > 0 ? l.ad_views : Number(l.views) || 0;
    // Spend of the GMV Max room matched to this LIVE — exactly the Spend column of Report LIVE.
    if (adsReady && l.ad_match) a.spend += Number(l.ad_cost) || 0;
    if (l.account_type && !a.types.includes(l.account_type)) a.types.push(l.account_type);
  }

  // Shop videos: GMV + SKU orders on the days in range; content = videos POSTED in range.
  const vids = await creatorVideos(bid, shop, from, to, agg);
  for (const v of vids) {
    const a = acc(v.username, null);
    a.video_gmv += Number(v.gmv) || 0;
    a.orders += Number(v.orders) || 0;
    a.contents += Number(v.posts) || 0;
    if (v.author_type && !a.types.includes(v.author_type)) a.types.push(v.author_type);
  }
  // GMV Max video spend (product campaigns) per account; unattributed spend is reported, not guessed.
  let spendUnmatched = 0;
  let creativeRange: ReturnType<typeof planNote> = null;
  if (adsReady) {
    // Creative rows: daily, or whole months + daily (data diet step 4, lib/creativeSource.ts). Same days as asked.
    const plan = await creativePlan(bid, await brandDemo(bid), from, to);
    creativeRange = planNote(plan);
    const cx = creativeCte("cx", plan, bid, "store_id = ? AND item_id <> '-1'", [shop]);
    const vs = await db
      .prepare(VIDEO_SPEND_SQL(cx.sql))
      .all<{ username: string | null; cost: number }>(...cx.params, bid, shop, bid, bid);
    for (const v of vs) {
      if (v.username) acc(v.username, null).spend += Number(v.cost) || 0;
      else spendUnmatched += Number(v.cost) || 0;
    }
  }
  const videoTo = await db
    .prepare(`SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ?`)
    .get<{ d: string | null }>(bid, shop);

  const total = (r: AffTotals) => r.live_gmv + r.video_gmv;
  const tags = accs.size ? await affiliateTags() : new Map<string, string>();
  for (const a of accs.values()) a.aff = affTag(tags, a.username, a.nickname);
  return {
    rows: [...accs.values()].sort((x, y) => total(y) - total(x) || x.username.localeCompare(y.username)),
    video_to: videoTo?.d ?? null,
    /** GMV Max video spend whose creative could not be tied to a TikTok account (RM). */
    spend_unmatched: Math.round(spendUnmatched * 100) / 100,
    creative_range: creativeRange,
  };
}
