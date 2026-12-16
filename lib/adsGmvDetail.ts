import db from "@/lib/db";
import { coversFor } from "@/lib/videoCovers";

/**
 * "Butiran" of one GMV Max campaign in Run Iklan GMV — read from what the sync already stores
 * (no extra TikTok calls): its videos (creatives) with status, linked products and 7-day / today
 * results, its products (Product GMV Max) and its recent LIVE rooms (LIVE GMV Max). Creative
 * changes sent in the last 30 minutes are returned too, because TikTok needs ~20 minutes before
 * the new status shows.
 */

export type DetailMetric = {
  spend: number; gmv: number; orders: number; roas: number | null;
  impressions: number; clicks: number; ctr: number | null;
};
export type DetailCreative = {
  item_id: string; title: string | null; handle: string | null; display_name: string | null;
  authorization_type: string | null; shop_content_type: string | null; status: string | null;
  products: { spu: string; name: string | null; image: string | null }[];
  today: DetailMetric; d7: DetailMetric; thumb: string | null; last_seen: string | null;
  pending: { op: "REMOVE" | "ADD"; at: string; mode: string } | null;
};
export type DetailProduct = {
  spu: string; name: string | null; image: string | null; status: string | null; d7: DetailMetric; today: DetailMetric;
};
export type DetailRoom = {
  room_id: string; live_name: string | null; handle: string | null; status: string | null; launched_at: string | null;
  /** TikTok's text, e.g. "2h 1m". */
  duration: string | null; views: number | null; spend: number; gmv: number; orders: number; roas: number | null;
};
export type GmvDetail = {
  campaign_id: string; advertiser_id: string; type: "LIVE" | "PRODUCT"; demo: boolean;
  handle: string | null; creatives: DetailCreative[]; products: DetailProduct[]; rooms: DetailRoom[];
  synced_at: string | null;
};

const mytToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const zero = (): DetailMetric => ({ spend: 0, gmv: 0, orders: 0, roas: null, impressions: 0, clicks: 0, ctr: null });
const add = (m: DetailMetric, r: { cost: number; gmv: number; orders: number; imp?: number; clk?: number }) => {
  m.spend += Number(r.cost) || 0;
  m.gmv += Number(r.gmv) || 0;
  m.orders += Number(r.orders) || 0;
  m.impressions += Number(r.imp) || 0;
  m.clicks += Number(r.clk) || 0;
};
const finish = (m: DetailMetric): DetailMetric => ({
  ...m, spend: Math.round(m.spend * 100) / 100, gmv: Math.round(m.gmv * 100) / 100,
  roas: m.spend > 0 ? m.gmv / m.spend : null, ctr: m.impressions > 0 ? m.clicks / m.impressions : null,
});

/** The campaign must sit in one of the brand's ticked ad accounts (demo: its own demo rows). */
async function owns(bid: number, adv: string, cid: string): Promise<{ demo: boolean; type: "LIVE" | "PRODUCT"; handle: string | null } | null> {
  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  if (!conn) return null;
  if (!conn.demo) {
    const linked = await db
      .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected")
      .get(bid, adv);
    if (!linked) return null;
  }
  const row = await db
    .prepare(
      `SELECT promotion_type, tt_account_name FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? ORDER BY stat_date DESC LIMIT 1`
    )
    .get<{ promotion_type: string | null; tt_account_name: string | null }>(bid, adv, cid);
  if (!row && conn.demo) return null;
  return { demo: !!conn.demo, type: row?.promotion_type === "PRODUCT" ? "PRODUCT" : "LIVE", handle: row?.tt_account_name ?? null };
}

export async function loadGmvDetail(bid: number, adv: string, cid: string): Promise<GmvDetail | null> {
  const own = await owns(bid, adv, cid);
  if (!own) return null;
  const today = mytToday();
  const from7 = addDays(today, -6);

  // Product names / images: latest row per SPU.
  const pn = new Map<string, { name: string | null; image: string | null; status: string | null }>();
  for (const r of await db
    .prepare(
      `SELECT DISTINCT ON (item_group_id) item_group_id, product_name, product_image_url, product_status
         FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND product_name IS NOT NULL
        ORDER BY item_group_id, stat_date DESC`
    )
    .all<{ item_group_id: string; product_name: string | null; product_image_url: string | null; product_status: string | null }>(bid))
    pn.set(r.item_group_id, { name: r.product_name, image: r.product_image_url, status: r.product_status });

  // Creatives of this campaign (one row per video; a video can carry several products).
  const meta = await db
    .prepare(
      `SELECT a.item_id, a.item_group_id, a.title, a.tt_account_name, a.authorization_type, a.shop_content_type,
              a.delivery_status, to_char(a.last_seen_date, 'YYYY-MM-DD') AS last_seen,
              p.user_name, p.display_name
         FROM tiktok_gmv_creatives a
         LEFT JOIN tiktok_gmv_posts p ON p.brand_user_id = a.brand_user_id AND p.advertiser_id = a.advertiser_id AND p.item_id = a.item_id
        WHERE a.brand_user_id = ? AND a.advertiser_id = ? AND a.campaign_id = ? AND a.item_id NOT IN ('', '-1')
        ORDER BY a.last_seen_date DESC`
    )
    .all<any>(bid, adv, cid);
  const days = await db
    .prepare(
      `SELECT item_id, item_group_id, to_char(stat_date, 'YYYY-MM-DD') AS d, cost::float8 AS cost,
              gross_revenue::float8 AS gmv, orders::int AS orders,
              product_impressions::float8 AS imp, product_clicks::float8 AS clk
         FROM tiktok_gmv_creative_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND stat_date >= ?::date AND item_id NOT IN ('', '-1')`
    )
    .all<any>(bid, adv, cid, from7);

  const byItem = new Map<string, DetailCreative>();
  const ensure = (id: string): DetailCreative => {
    let c = byItem.get(id);
    if (!c) {
      c = {
        item_id: id, title: null, handle: null, display_name: null, authorization_type: null, shop_content_type: null,
        status: null, products: [], today: zero(), d7: zero(), thumb: null, last_seen: null, pending: null,
      };
      byItem.set(id, c);
    }
    return c;
  };
  const addProduct = (c: DetailCreative, spu: string | null) => {
    if (!spu || spu === "-1" || c.products.some((p) => p.spu === spu)) return;
    const p = pn.get(spu);
    c.products.push({ spu, name: p?.name ?? null, image: p?.image ?? null });
  };
  for (const m of meta) {
    const c = ensure(String(m.item_id));
    c.title ??= m.title; c.handle ??= m.user_name || m.tt_account_name || null; c.display_name ??= m.display_name;
    c.authorization_type ??= m.authorization_type; c.shop_content_type ??= m.shop_content_type;
    c.status ??= m.delivery_status; c.last_seen ??= m.last_seen;
    addProduct(c, m.item_group_id);
  }
  for (const r of days) {
    const c = ensure(String(r.item_id));
    addProduct(c, r.item_group_id);
    add(c.d7, r);
    if (r.d === today) add(c.today, r);
  }

  // Creative changes sent in the last 30 minutes (TikTok shows the new status after ~20 min).
  const pend = await db
    .prepare(
      `SELECT after->>'item_id' AS item_id, after->>'creative_op' AS op, mode,
              to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS at
         FROM ads_write_audit
        WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'creative' AND object_id = ?
          AND status IN ('ok', 'dry_run') AND at > now() - interval '30 minutes'
        ORDER BY at`
    )
    .all<{ item_id: string; op: string; mode: string; at: string }>(bid, cid);
  for (const p of pend) {
    const c = byItem.get(String(p.item_id));
    if (c && (p.op === "REMOVE" || p.op === "ADD")) c.pending = { op: p.op, at: p.at, mode: p.mode };
  }

  const covers = await coversFor([...byItem.keys()]);
  const creatives = [...byItem.values()].map((c) => ({
    ...c, today: finish(c.today), d7: finish(c.d7), thumb: covers.get(c.item_id) ?? null,
  }));
  creatives.sort((a, b) => b.d7.spend - a.d7.spend || b.d7.gmv - a.d7.gmv || (b.last_seen ?? "").localeCompare(a.last_seen ?? ""));

  // Products (Product GMV Max): 7-day results per SPU.
  const products: DetailProduct[] = [];
  if (own.type === "PRODUCT") {
    const pm = new Map<string, { d7: DetailMetric; today: DetailMetric }>();
    for (const r of await db
      .prepare(
        `SELECT item_group_id, to_char(stat_date, 'YYYY-MM-DD') AS d, cost::float8 AS cost, gross_revenue::float8 AS gmv, orders::int AS orders
           FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND stat_date >= ?::date`
      )
      .all<any>(bid, adv, cid, from7)) {
      let p = pm.get(r.item_group_id);
      if (!p) { p = { d7: zero(), today: zero() }; pm.set(r.item_group_id, p); }
      add(p.d7, r);
      if (r.d === today) add(p.today, r);
    }
    for (const [spu, m] of pm) {
      const n = pn.get(spu);
      products.push({ spu, name: n?.name ?? null, image: n?.image ?? null, status: n?.status ?? null, d7: finish(m.d7), today: finish(m.today) });
    }
    products.sort((a, b) => b.d7.spend - a.d7.spend || b.d7.gmv - a.d7.gmv);
  }

  // LIVE rooms (LIVE GMV Max): the last 7 days.
  const rooms: DetailRoom[] = own.type === "LIVE"
    ? (await db
        .prepare(
          `SELECT room_id, live_name, tt_account_name, live_status,
                  to_char(launched_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS launched_at,
                  duration, live_views, cost::float8 AS cost, gross_revenue::float8 AS gmv, orders::int AS orders
             FROM tiktok_live_rooms
            WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ?
              AND launched_at >= (?::date - 1)::timestamp
            ORDER BY launched_at DESC NULLS LAST LIMIT 30`
        )
        .all<any>(bid, adv, cid, from7)).map((r) => {
          const spend = Number(r.cost) || 0, gmv = Number(r.gmv) || 0;
          return {
            room_id: String(r.room_id), live_name: r.live_name, handle: r.tt_account_name, status: r.live_status,
            launched_at: r.launched_at, duration: r.duration ? String(r.duration) : null,
            views: r.live_views == null ? null : Number(r.live_views), spend, gmv, orders: Number(r.orders) || 0,
            roas: spend > 0 ? gmv / spend : null,
          };
        })
    : [];

  const synced = await db
    .prepare(
      `SELECT to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS at
         FROM tiktok_gmv_creatives WHERE brand_user_id = ? AND campaign_id = ?`
    )
    .get<{ at: string | null }>(bid, cid);

  return {
    campaign_id: cid, advertiser_id: adv, type: own.type, demo: own.demo,
    handle: own.handle ?? rooms.find((r) => r.handle)?.handle ?? null,
    creatives, products, rooms, synced_at: synced?.at ?? null,
  };
}
