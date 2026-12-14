import db from "@/lib/db";
import { handleFromUrl } from "@/lib/tiktok";
import { joinShopLives } from "@/lib/shopJoin";
import { accKey, affName, affiliateLabels, brandAffiliates, labelFor, pickableAffiliates } from "@/lib/affiliateLabels";

/** Totals of one TikTok account (or one named group of accounts) over the range. */
export type AffTotals = {
  lives: number; secs: number; live_gmv: number; video_gmv: number; orders: number; viewers: number; contents: number;
};
/** One @account from the shop data that no name is attached to yet. */
export type AffAccount = AffTotals & { acc: string; username: string; nickname: string | null; types: string[] };
/** One row of the owner's REPORT Affiliate sheet: a registered affiliate or a brand label. */
export type AffRow = AffTotals & {
  id: string; name: string; kind: "affiliate" | "label"; affiliate_id: number | null; accounts: string[]; handles: string[];
};
export type AffMapping = { acc: string; affiliate_id: number | null; label: string | null; name: string };

const zero = (): AffTotals => ({ lives: 0, secs: 0, live_gmv: 0, video_gmv: 0, orders: 0, viewers: 0, contents: 0 });
const add = (a: AffTotals, b: AffTotals) => {
  a.lives += b.lives; a.secs += b.secs; a.live_gmv += b.live_gmv; a.video_gmv += b.video_gmv;
  a.orders += b.orders; a.viewers += b.viewers; a.contents += b.contents;
};
const wallMs = (s: string) => Date.parse(`${s.replace(" ", "T").slice(0, 19)}Z`);

/** LIVE length; a LIVE still on air counts up to now (Malaysia wall clock), same as the LIVE tabs. */
function liveSecs(started: string, ended: string | null): number {
  const start = wallMs(started);
  if (ended) return Math.max(0, (wallMs(ended) - start) / 1000);
  const now = Date.now() + 8 * 3600_000;
  return now - start < 24 * 3600_000 ? Math.max(0, (now - start) / 1000) : 0;
}

/**
 * REPORT Affiliate — per affiliate over the range, from TikTok Shop analytics only:
 * LIVE (every shop LIVE by @creator; near real time today) + shop videos ("Beg Kuning",
 * T+1). Accounts are named by the automatic affiliate match first, then the brand's
 * own "Tetapkan nama" mappings; the rest are returned as `unmatched`.
 */
export async function affiliateReport(bid: number, shop: string, from: string, to: string, adsReady: boolean) {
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
  const lives = await joinShopLives(bid, from, to, adsReady);
  for (const l of lives) {
    const name = l.creator_username || l.creator_nickname;
    if (!name) continue;
    const a = acc(name, l.creator_nickname && l.creator_nickname !== name ? l.creator_nickname : null);
    a.lives += 1;
    a.secs += liveSecs(l.started_at, l.ended_at);
    a.live_gmv += Number(l.gmv) || 0;
    a.orders += Number(l.sku_orders) || 0;
    a.viewers += adsReady && l.ad_match && (l.ad_views ?? 0) > 0 ? l.ad_views : Number(l.views) || 0;
    if (l.account_type && !a.types.includes(l.account_type)) a.types.push(l.account_type);
  }

  // Shop videos: GMV + SKU orders on the days in range; content = videos POSTED in range.
  const vids = await db
    .prepare(
      `WITH v AS (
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
         FROM v FULL JOIN c ON c.k = v.k`
    )
    .all<{ username: string; author_type: string | null; gmv: number; orders: number; posts: number }>(
      bid, shop, from, to, bid, shop, from, to
    );
  for (const v of vids) {
    const a = acc(v.username, null);
    a.video_gmv += Number(v.gmv) || 0;
    a.orders += Number(v.orders) || 0;
    a.contents += Number(v.posts) || 0;
    if (v.author_type && !a.types.includes(v.author_type)) a.types.push(v.author_type);
  }
  const videoTo = await db
    .prepare(`SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ?`)
    .get<{ d: string | null }>(bid, shop);

  // Names: affiliates on the brand's catalogue (shown even at zero) + every match in the data.
  const labels = await affiliateLabels(bid);
  const affs = await brandAffiliates(bid);
  const handles = new Map<number, string[]>();
  if (affs.length) {
    const prof = await db
      .prepare(`SELECT user_id, url, label FROM tiktok_profiles WHERE user_id IN (${affs.map(() => "?").join(",")})`)
      .all<{ user_id: number; url: string | null; label: string | null }>(...affs.map((a) => a.id));
    for (const p of prof) {
      const h = accKey(handleFromUrl(p.url) || p.label);
      if (!h || h === "tiktok") continue;
      const list = handles.get(Number(p.user_id)) ?? [];
      if (!list.includes(h)) list.push(h);
      handles.set(Number(p.user_id), list);
    }
  }
  const rows = new Map<string, AffRow>();
  for (const a of affs) {
    rows.set(`a:${a.id}`, {
      ...zero(), id: `a:${a.id}`, name: affName(a.name, a.staff_id), kind: "affiliate", affiliate_id: a.id,
      accounts: [], handles: handles.get(a.id) ?? [],
    });
  }
  const unmatched: AffAccount[] = [];
  for (const a of accs.values()) {
    const hit = labelFor(labels, a.username, a.nickname);
    if (!hit) { unmatched.push(a); continue; }
    const id = hit.affiliate_id ? `a:${hit.affiliate_id}` : `l:${hit.affiliate.toLowerCase()}`;
    let r = rows.get(id);
    if (!r) {
      r = {
        ...zero(), id, name: hit.affiliate, kind: hit.custom ? "label" : "affiliate", affiliate_id: hit.affiliate_id,
        accounts: [], handles: [],
      };
      rows.set(id, r);
    }
    add(r, a);
    r.accounts.push(a.username);
  }

  const mappings = await db
    .prepare(
      `SELECT n.acc_key AS acc, n.affiliate_id, n.label, u.name AS aff, u.staff_id AS aff_staff
         FROM brand_account_names n LEFT JOIN users u ON u.id = n.affiliate_id
        WHERE n.brand_user_id = ? ORDER BY n.acc_key`
    )
    .all<{ acc: string; affiliate_id: number | null; label: string | null; aff: string | null; aff_staff: string | null }>(bid);

  const total = (r: AffTotals) => r.live_gmv + r.video_gmv;
  return {
    rows: [...rows.values()].sort((x, y) => total(y) - total(x) || x.name.localeCompare(y.name)),
    unmatched: unmatched.sort((x, y) => total(y) - total(x) || x.username.localeCompare(y.username)),
    affiliates: await pickableAffiliates(bid),
    mappings: mappings.map((m) => ({
      acc: m.acc, affiliate_id: m.affiliate_id ? Number(m.affiliate_id) : null, label: m.label,
      name: m.affiliate_id && m.aff ? affName(m.aff, m.aff_staff) : m.label ?? "",
    })) as AffMapping[],
    video_to: videoTo?.d ?? null,
  };
}
