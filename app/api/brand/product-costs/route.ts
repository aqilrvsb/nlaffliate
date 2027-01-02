import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { dropBrandCache } from "@/lib/brandCache";
import { serverT } from "@/lib/i18nServer";
import { getFeeSetup } from "@/lib/marginStore";
import { shopHealth } from "@/lib/shopHealth";
import { costRows, costSetup, orderScale } from "@/lib/productCosts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Profile → "Modal produk": real cost per product and per order. Brand logins (and admin as the brand) only: it reveals product cost. */
const DAYS = 90;
const SETUP = ["packaging_rm", "shipping_rm", "other_rm", "extra_pct", "paylater_pct"] as const;

async function reply(bid: number) {
  const day = (back: number) => new Date(Date.now() + 8 * 3600_000 - back * 86400_000).toISOString().slice(0, 10);
  const [rows, setup] = await Promise.all([costRows(bid, day(DAYS), day(0)), costSetup(bid)]);
  const [fee, ads, shop] = await Promise.all([
    getFeeSetup(bid),
    db.prepare("SELECT SUM(cost)::float8 AS spend FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date").get<{ spend: number | null }>(bid, day(DAYS), day(0)),
    db.prepare("SELECT SUM(orders)::float8 AS orders FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = (SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1) AND stat_date BETWEEN ?::date AND ?::date").get<{ orders: number | null }>(bid, bid, day(DAYS), day(0)),
  ]);
  const gmv = rows.reduce((a, r) => a + r.gmv, 0);
  return NextResponse.json({ days: DAYS, rows, order_scale: orderScale(rows, Number(shop?.orders) || 0), setup, fee, ads_pct: gmv > 0 ? ((Number(ads?.spend) || 0) / gmv) * 100 : 0 }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  // Brings the real charge rate in for a shop that has just reconnected (TikTok is asked at most every 3 h).
  await shopHealth(ctx.brandUserId).catch(() => null);
  return reply(ctx.brandUserId);
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId, body = await req.json().catch(() => ({}));
  const numOf = (v: unknown) => { const s = String(v ?? "").trim().replace(",", "."); return s === "" ? null : Number(s); };
  const bad = (m: string) => NextResponse.json({ error: m }, { status: 400 });

  const set: [string, number][] = [], del: string[] = [];
  const costs = Object.entries(body?.costs ?? {}).slice(0, 2000);
  for (const [id, v] of costs) {
    const n = numOf(v);
    if (!/^\d{5,25}$/.test(id)) return bad(t("Produk tidak sah."));
    if (n == null) del.push(id);
    else if (!Number.isFinite(n) || n < 0 || n > 100_000) return bad(t("Modal mesti nombor antara 0 dan 100,000."));
    else set.push([id, Math.round(n * 100) / 100]);
  }
  let cur: Awaited<ReturnType<typeof costSetup>> | null = null;
  let setup: number[] | null = null, target: number | null = null;
  if (body?.setup) {
    // A field left out keeps what is saved (an AI proposal may carry only one of them); an emptied one becomes 0.
    cur = await costSetup(bid);
    setup = SETUP.map((k) => (body.setup[k] === undefined ? cur![k] : numOf(body.setup[k]) ?? 0));
    if (setup.some((n, i) => !Number.isFinite(n) || n < 0 || n > (i < 3 ? 10_000 : 100))) return bad(t("Kos mesti nombor positif, dan peratus antara 0 dan 100."));
    target = body.setup.target_pct === undefined ? cur.target_pct : numOf(body.setup.target_pct);
    if (target != null && (!Number.isFinite(target) || target < 0 || target >= 100)) return bad(t("Margin sasaran mesti antara 0 dan 99."));
  }

  if (set.length)
    // Only this brand's own products can be stored.
    await db.prepare(
      `INSERT INTO brand_product_costs (brand_user_id, product_id, cost_rm)
       SELECT ?::int, x.id, x.cost FROM unnest(?::text[], ?::numeric[]) AS x(id, cost)
        WHERE EXISTS (SELECT 1 FROM tiktok_shop_product_daily d WHERE d.brand_user_id = ?::int AND d.product_id = x.id)
       ON CONFLICT (brand_user_id, product_id) DO UPDATE SET cost_rm = EXCLUDED.cost_rm, updated_at = now()`
    ).run(bid, set.map((x) => x[0]), set.map((x) => x[1]), bid);
  if (del.length) await db.prepare("DELETE FROM brand_product_costs WHERE brand_user_id = ? AND product_id = ANY(?::text[])").run(bid, del);
  if (setup)
    await db.prepare(
      `INSERT INTO brand_cost_settings (brand_user_id, packaging_rm, shipping_rm, other_rm, extra_pct, paylater_pct, ads_sst, target_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET packaging_rm = EXCLUDED.packaging_rm, shipping_rm = EXCLUDED.shipping_rm, other_rm = EXCLUDED.other_rm,
         extra_pct = EXCLUDED.extra_pct, paylater_pct = EXCLUDED.paylater_pct, ads_sst = EXCLUDED.ads_sst, target_pct = EXCLUDED.target_pct, updated_at = now()`
    ).run(bid, ...setup.map((n) => Math.round(n * 100) / 100), body.setup.ads_sst === undefined ? cur!.ads_sst : body.setup.ads_sst === true, target);
  dropBrandCache(bid);
  return reply(bid);
}
