import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { moneyScalerFromForm } from "@/lib/currency";

export const runtime = "nodejs";
export const maxDuration = 60;

const num = (v: any) => {
  if (v === "" || v == null) return null;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const str = (v: any) => (v != null && String(v).trim() !== "" ? String(v).trim() : null);
const isCard = (v: any) => /product\s*card/i.test(String(v ?? ""));

/**
 * Import a TikTok "creative data for product campaigns" xlsx. ONE file feeds two
 * tabs:
 *   • Non-card rows (Video, etc.) → the day's Product total (sales_product) and
 *     the per-campaign detail (sales_product_campaign), summed by Campaign ID.
 *   • "Product card" rows           → the Product Card tab (sales_card), stored
 *     PER ROW with its Campaign name / Campaign ID / Product ID.
 *
 * Product totals EXCLUDE card rows on purpose — the cards are reported on their
 * own tab, so counting them here too would double-count. Re-importing the same
 * brand + date replaces that whole day (product, campaigns and cards).
 *
 *   form: file (xlsx) + report_date (YYYY-MM-DD) + brand_id + currency [+ rate]
 */
export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const form = await req.formData();
  const file = form.get("file") as File | null;
  const reportDate = String(form.get("report_date") || "").trim();
  const brandRaw = String(form.get("brand_id") ?? "").trim();
  const brandId = Number(brandRaw);

  if (!file) return NextResponse.json({ error: "Attach an .xlsx file." }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportDate))
    return NextResponse.json({ error: "Pick a valid report date." }, { status: 400 });
  if (!brandRaw || !Number.isFinite(brandId))
    return NextResponse.json({ error: "Pick a brand." }, { status: 400 });

  const brand = await db
    .prepare("SELECT id FROM brands WHERE id = ? AND marketer_id = ?")
    .get(brandId, user.id);
  if (!brand)
    return NextResponse.json({ error: "That brand is not yours." }, { status: 403 });

  // IDR uploads are converted to MYR before storing; MYR is a no-op.
  const sc = moneyScalerFromForm(form.get("currency"), form.get("rate"));
  if (!sc.ok) return NextResponse.json({ error: sc.error }, { status: 400 });
  const money = (v: any) => sc.scaler.scale(num(v));

  let rows: any[];
  try {
    const buf = Buffer.from(await file.arrayBuffer());
    const wb = XLSX.read(buf, { type: "buffer" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws);
  } catch {
    return NextResponse.json({ error: "Could not read that .xlsx file." }, { status: 400 });
  }

  // Split the sheet: cards go to the Product Card tab, everything else rolls up
  // into the product/campaign totals. A row with no cost AND no revenue is a
  // dead creative and is dropped from both.
  const round2 = (n: number) => Math.round(n * 100) / 100;
  type Camp = { name: string; cost: number; orders: number; gross: number };
  const camps = new Map<string, Camp>(); // keyed by Campaign ID (falls back to name)
  const cards: {
    campaign_id: string | null; campaign_name: string | null; product_id: string | null;
    cost: number; orders: number; gross: number;
  }[] = [];
  let dayCost = 0, dayOrders = 0, dayGross = 0;
  let counted = 0, cardCount = 0, skipped = 0;

  for (const r of rows) {
    const rCost = money(r["Cost"]) || 0;
    const rGross = money(r["Gross revenue"]) || 0;
    const rOrders = num(r["SKU orders"]) || 0;
    if (rCost === 0 && rGross === 0) { skipped++; continue; }

    if (isCard(r["Creative type"])) {
      cards.push({
        campaign_id: str(r["Campaign ID"]),
        campaign_name: str(r["Campaign name"]),
        product_id: str(r["Product ID"]),
        cost: rCost, orders: rOrders, gross: rGross,
      });
      cardCount++;
      continue;
    }

    const name = str(r["Campaign name"]);
    if (!name || name === "-") { skipped++; continue; } // total/spacer row

    // Product totals (card-free).
    dayCost += rCost; dayOrders += rOrders; dayGross += rGross;
    counted++;

    // Per-campaign detail: sum every creative under the same campaign.
    const key = str(r["Campaign ID"]) || name;
    const e = camps.get(key) || { name, cost: 0, orders: 0, gross: 0 };
    e.cost += rCost; e.orders += rOrders; e.gross += rGross;
    camps.set(key, e);
  }

  // A re-import replaces the entire day for this brand.
  await db.prepare("DELETE FROM sales_product WHERE marketer_id = ? AND brand_id = ? AND report_date = ?")
    .run(user.id, brandId, reportDate);
  await db.prepare("DELETE FROM sales_product_campaign WHERE marketer_id = ? AND brand_id = ? AND report_date = ?")
    .run(user.id, brandId, reportDate);
  await db.prepare("DELETE FROM sales_card WHERE marketer_id = ? AND brand_id = ? AND report_date = ?")
    .run(user.id, brandId, reportDate);

  // Per-campaign rows.
  const insertCampaign = db.prepare(
    `INSERT INTO sales_product_campaign
       (marketer_id, brand_id, report_date, campaign_id, campaign_name, cost, net_cost,
        current_budget, sku_orders, cost_per_order, gross_revenue, roi)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const [key, c] of camps) {
    const cid = /^\d/.test(key) && key !== c.name ? key : null;
    const cpo = c.orders > 0 ? round2(c.cost / c.orders) : null;
    const roi = c.cost > 0 ? round2(c.gross / c.cost) : null;
    await insertCampaign.run(
      user.id, brandId, reportDate, cid, c.name,
      c.cost, null, null, c.orders, cpo, c.gross, roi
    );
  }

  // Per-card rows for the Product Card tab.
  const insertCard = db.prepare(
    `INSERT INTO sales_card
       (marketer_id, brand_id, report_date, campaign_id, campaign_name, product_id,
        cost, sku_orders, cost_per_order, gross_revenue, roi)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const c of cards) {
    const cpo = c.orders > 0 ? round2(c.cost / c.orders) : null;
    const roi = c.cost > 0 ? round2(c.gross / c.cost) : null;
    await insertCard.run(
      user.id, brandId, reportDate, c.campaign_id, c.campaign_name, c.product_id,
      c.cost, c.orders, cpo, c.gross, roi
    );
  }

  // The day's product total (card-free).
  const cpo = dayOrders > 0 ? round2(dayCost / dayOrders) : null;
  const roi = dayCost > 0 ? round2(dayGross / dayCost) : null;
  await db.prepare(
    `INSERT INTO sales_product
       (marketer_id, brand_id, report_date, cost, net_cost, current_budget,
        sku_orders, cost_per_order, gross_revenue, roi)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(user.id, brandId, reportDate, dayCost, null, null, dayOrders, cpo, dayGross, roi);

  return NextResponse.json({
    ok: true, imported: counted, cards: cardCount, campaigns: camps.size,
    skipped, total: rows.length, report_date: reportDate,
  });
}
