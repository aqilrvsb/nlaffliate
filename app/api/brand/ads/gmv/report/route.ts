import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { reportAdvertisers } from "@/lib/adsReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * GMV Max → Laporan: daily report by store for the subscribed ad accounts (lib/adsReport.ts), from what
 * the sync already stores (tiktok_gmv_campaign_daily, money in RM). No TikTok call.
 *   ?from&to   → stores (id + name), daily rows per store, and per-campaign totals per store.
 * The page filters stores, builds the KPIs, the trend and the store → campaign drill-down from these.
 * Brand, admin and granted marketers (read only).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url).searchParams;
  const from = u.get("from") ?? "";
  const to = u.get("to") ?? "";
  if (!DATE_RX.test(from) || !DATE_RX.test(to) || from > to)
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 92) return NextResponse.json({ error: t("Julat tarikh maksimum 93 hari.") }, { status: 400 });
  const headers = { "Cache-Control": "no-store" };

  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  if (!conn) return NextResponse.json({ connected: false, stores: [], daily: [], campaigns: [], accounts: 0 }, { headers });
  const demo = !!conn.demo;
  const advs = await reportAdvertisers(bid);
  if (!advs.length) return NextResponse.json({ connected: true, stores: [], daily: [], campaigns: [], accounts: 0 }, { headers });
  const advList = advs.join(",");

  const names = await db
    .prepare("SELECT store_id, MAX(store_name) AS name FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND store_id <> '' GROUP BY store_id")
    .all<{ store_id: string; name: string | null }>(bid);
  const advNames = await db
    .prepare("SELECT advertiser_id, MAX(advertiser_name) AS name FROM tiktok_ads_links WHERE brand_user_id = ? GROUP BY advertiser_id")
    .all<{ advertiser_id: string; name: string | null }>(bid);

  const where = `brand_user_id = ? AND demo = ? AND advertiser_id = ANY(string_to_array(?, ','))
                 AND stat_date BETWEEN ?::date AND ?::date`;
  const daily = await db
    .prepare(
      `SELECT store_id AS s, stat_date::text AS d, SUM(cost)::float8 AS cost, SUM(COALESCE(net_cost, cost))::float8 AS net,
              SUM(COALESCE(orders, 0))::float8 AS orders, SUM(gross_revenue)::float8 AS gmv
         FROM tiktok_gmv_campaign_daily WHERE ${where}
        GROUP BY store_id, stat_date ORDER BY stat_date`
    )
    .all<any>(bid, demo, advList, from, to);
  const camps = await db
    .prepare(
      `SELECT store_id AS s, campaign_id AS id, advertiser_id AS adv,
              (ARRAY_AGG(campaign_name ORDER BY stat_date DESC))[1] AS name,
              (ARRAY_AGG(promotion_type ORDER BY stat_date DESC))[1] AS type,
              SUM(cost)::float8 AS cost, SUM(COALESCE(net_cost, cost))::float8 AS net,
              SUM(COALESCE(orders, 0))::float8 AS orders, SUM(gross_revenue)::float8 AS gmv
         FROM tiktok_gmv_campaign_daily WHERE ${where}
        GROUP BY store_id, campaign_id, advertiser_id`
    )
    .all<any>(bid, demo, advList, from, to);

  const nameOf = new Map(names.map((n) => [n.store_id, n.name]));
  const advName = new Map(advNames.map((n) => [n.advertiser_id, n.name]));
  const storeIds = new Set<string>([...names.map((n) => n.store_id), ...daily.map((r) => r.s as string)]);
  const stores = Array.from(storeIds).map((id) => ({ store_id: id, store_name: nameOf.get(id) ?? null }))
    .sort((a, b) => (a.store_name ?? a.store_id).localeCompare(b.store_name ?? b.store_id));
  const m = (r: any) => ({ spend: r2(r.cost), net: r2(r.net), orders: Math.round(Number(r.orders) || 0), gmv: r2(r.gmv) });

  return NextResponse.json({
    connected: true,
    accounts: advs.length,
    stores,
    daily: daily.map((r) => ({ s: r.s, d: r.d, ...m(r) })),
    campaigns: camps.map((r) => ({
      s: r.s, id: r.id, name: r.name, type: r.type, adv: r.adv, adv_name: advName.get(r.adv) ?? null, ...m(r),
    })),
  }, { headers });
}
