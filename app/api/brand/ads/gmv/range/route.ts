import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { NET_SQL } from "@/lib/adsReport";
import { creativeCte, creativePlan, planNote } from "@/lib/creativeSource";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const ID_RX = /^[\w-]{1,40}$/;
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

type Sum = { spend: number; net: number; orders: number; gmv: number };
const sum = (r: { cost?: unknown; net?: unknown; orders?: unknown; gmv?: unknown }): Sum => ({
  spend: r2(r.cost), net: r2(r.net), orders: Math.round(Number(r.orders) || 0), gmv: r2(r.gmv),
});

/**
 * GMV Max → Kempen, for the date range picked in the scope bar. Read from what the sync already stores
 * (tiktok_gmv_*_daily, money in RM) — no TikTok call.
 *   ?advertiser_id&from&to[&store_id]       per-campaign Spend / net spend / SKU orders / gross revenue
 *   ?advertiser_id&from&to&campaign_id      one campaign: daily series, products (with their daily rows)
 *                                           and creatives grouped by type (video / product card / other)
 * Brand, admin and granted marketers (the Campaigns page is a marketer tab too).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url).searchParams;
  const adv = u.get("advertiser_id") ?? "";
  const store = u.get("store_id") || null;
  const cid = u.get("campaign_id") || null;
  const from = u.get("from") ?? "";
  const to = u.get("to") ?? "";
  if (!ADV_RX.test(adv) || !DATE_RX.test(from) || !DATE_RX.test(to) || from > to
    || (store && !ID_RX.test(store)) || (cid && !ID_RX.test(cid)))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 92) return NextResponse.json({ error: t("Julat tarikh maksimum 93 hari.") }, { status: 400 });

  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  if (!conn) return NextResponse.json({ campaigns: {}, total: sum({}) });
  const demo = !!conn.demo;
  if (!demo) {
    const linked = await db
      .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected")
      .get(bid, adv);
    if (!linked) return NextResponse.json({ error: t("Akaun iklan ini tidak dipilih untuk brand ini.") }, { status: 403 });
  }
  const headers = { "Cache-Control": "no-store" };

  if (!cid) {
    const rows = await db
      .prepare(
        `SELECT campaign_id, SUM(cost)::float8 AS cost, SUM(${NET_SQL})::float8 AS net,
                SUM(COALESCE(orders, 0))::float8 AS orders, SUM(gross_revenue)::float8 AS gmv
           FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND demo = ? AND advertiser_id = ? AND (?::text IS NULL OR store_id = ?::text)
            AND stat_date BETWEEN ?::date AND ?::date
          GROUP BY campaign_id`
      )
      .all<any>(bid, demo, adv, store, store, from, to);
    const campaigns: Record<string, Sum> = {};
    const total: Sum = { spend: 0, net: 0, orders: 0, gmv: 0 };
    for (const r of rows) {
      const s = sum(r);
      campaigns[r.campaign_id] = s;
      total.spend += s.spend; total.net += s.net; total.orders += s.orders; total.gmv += s.gmv;
    }
    return NextResponse.json({ campaigns, total: sum({ cost: total.spend, net: total.net, orders: total.orders, gmv: total.gmv }) }, { headers });
  }

  const base = [bid, demo, adv, cid, from, to] as const;
  const where = "brand_user_id = ? AND demo = ? AND advertiser_id = ? AND campaign_id = ? AND stat_date BETWEEN ?::date AND ?::date";
  const daily = await db
    .prepare(
      `SELECT to_char(stat_date, 'YYYY-MM-DD') AS d, SUM(cost)::float8 AS cost, SUM(${NET_SQL})::float8 AS net,
              SUM(COALESCE(orders, 0))::float8 AS orders, SUM(gross_revenue)::float8 AS gmv
         FROM tiktok_gmv_campaign_daily WHERE ${where} GROUP BY 1 ORDER BY 1`
    )
    .all<any>(...base);
  const prodRows = await db
    .prepare(
      `SELECT item_group_id AS spu, to_char(stat_date, 'YYYY-MM-DD') AS d, MAX(product_name) AS name, MAX(product_image_url) AS image,
              MAX(product_status) AS status, SUM(cost)::float8 AS cost, SUM(COALESCE(orders, 0))::float8 AS orders,
              SUM(gross_revenue)::float8 AS gmv
         FROM tiktok_gmv_product_daily WHERE ${where} AND item_group_id NOT IN ('', '-1', '0')
        GROUP BY 1, 2 ORDER BY 1, 2`
    )
    .all<any>(...base);
  // Creative rows: daily, or whole months + daily (data diet step 4, lib/creativeSource.ts). Same days as asked.
  const plan = await creativePlan(bid, demo, from, to);
  const cx = creativeCte("cx", plan, bid, "demo = ? AND advertiser_id = ? AND campaign_id = ?", [demo, adv, cid]);
  const crRows = await db
    .prepare(
      `WITH ${cx.sql}
       SELECT CASE WHEN d.item_id IS NULL OR d.item_id IN ('', '-1') THEN 'OTHER'
                   ELSE COALESCE(NULLIF(c.shop_content_type, ''), 'OTHER') END AS kind,
              COUNT(DISTINCT NULLIF(NULLIF(d.item_id, ''), '-1'))::int AS items,
              SUM(d.cost)::float8 AS cost, SUM(COALESCE(d.orders, 0))::float8 AS orders, SUM(d.gross_revenue)::float8 AS gmv
         FROM cx d
         LEFT JOIN LATERAL (SELECT shop_content_type FROM tiktok_gmv_creatives c
                             WHERE c.brand_user_id = d.brand_user_id AND c.item_id = d.item_id AND c.demo = d.demo
                             ORDER BY c.last_seen_date DESC NULLS LAST LIMIT 1) c ON true
        GROUP BY 1`
    )
    .all<any>(...cx.params);

  const products = new Map<string, { spu: string; name: string | null; image: string | null; status: string | null; total: Sum; daily: (Sum & { d: string })[] }>();
  for (const r of prodRows) {
    let p = products.get(r.spu);
    if (!p) {
      p = { spu: r.spu, name: null, image: null, status: null, total: { spend: 0, net: 0, orders: 0, gmv: 0 }, daily: [] };
      products.set(r.spu, p);
    }
    p.name = r.name ?? p.name; p.image = r.image ?? p.image; p.status = r.status ?? p.status;
    const s = sum(r);
    p.daily.push({ d: r.d, ...s });
    p.total.spend += s.spend; p.total.orders += s.orders; p.total.gmv += s.gmv;
  }
  const kinds = ["VIDEO", "PRODUCT_CARD", "OTHER"];
  const creatives = kinds.map((k) => {
    const rows = crRows.filter((r) => (kinds.includes(r.kind) ? r.kind : "OTHER") === k);
    return {
      kind: k, items: rows.reduce((a, r) => a + (Number(r.items) || 0), 0),
      ...sum({ cost: rows.reduce((a, r) => a + (Number(r.cost) || 0), 0), orders: rows.reduce((a, r) => a + (Number(r.orders) || 0), 0), gmv: rows.reduce((a, r) => a + (Number(r.gmv) || 0), 0) }),
    };
  });

  const series = daily.map((r) => ({ d: r.d, ...sum(r) }));
  const total = sum({
    cost: series.reduce((a, r) => a + r.spend, 0), net: series.reduce((a, r) => a + r.net, 0),
    orders: series.reduce((a, r) => a + r.orders, 0), gmv: series.reduce((a, r) => a + r.gmv, 0),
  });
  return NextResponse.json({
    total, daily: series,
    products: [...products.values()].map((p) => ({ ...p, total: sum({ cost: p.total.spend, orders: p.total.orders, gmv: p.total.gmv }) }))
      .sort((a, b) => b.total.spend - a.total.spend),
    creatives, creative_range: planNote(plan),
  }, { headers });
}
