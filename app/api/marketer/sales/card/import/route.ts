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

/**
 * Import a TikTok "creative data for product campaigns" xlsx, keeping ONLY the
 * rows where Creative type = "Product card". Each card is stored as its OWN row
 * (Campaign name / Campaign ID / Product ID + Cost / SKU orders / Gross revenue),
 * so the Product Card tab shows a line per creative rather than one daily lump.
 * Re-importing the same brand + date replaces that day's cards.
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

  const brand = await db.prepare("SELECT id FROM brands WHERE id = ? AND marketer_id = ?")
    .get(brandId, user.id);
  if (!brand) return NextResponse.json({ error: "That brand is not yours." }, { status: 403 });

  // IDR uploads are converted to MYR before storing; MYR is a no-op.
  const sc = moneyScalerFromForm(form.get("currency"), form.get("rate"));
  if (!sc.ok) return NextResponse.json({ error: sc.error }, { status: 400 });
  const money = (v: any) => sc.scaler.scale(num(v)) || 0;

  let rows: any[];
  try {
    const buf = Buffer.from(await file.arrayBuffer());
    const wb = XLSX.read(buf, { type: "buffer" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws);
  } catch {
    return NextResponse.json({ error: "Could not read that .xlsx file." }, { status: 400 });
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const cards: {
    campaign_id: string | null; campaign_name: string | null; product_id: string | null;
    cost: number; orders: number; gross: number;
  }[] = [];
  let skipped = 0;
  for (const r of rows) {
    const ctype = str(r["Creative type"]);
    if (!ctype || !/product\s*card/i.test(ctype)) { skipped++; continue; }
    const cost = money(r["Cost"]), gross = money(r["Gross revenue"]);
    if (cost === 0 && gross === 0) { skipped++; continue; } // dead creative
    cards.push({
      campaign_id: str(r["Campaign ID"]),
      campaign_name: str(r["Campaign name"]),
      product_id: str(r["Product ID"]),
      cost, orders: num(r["SKU orders"]) || 0, gross,
    });
  }
  if (cards.length === 0)
    return NextResponse.json(
      { error: "Tiada baris 'Product card' dalam fail ini." },
      { status: 400 }
    );

  // Re-import replaces the day for this brand.
  await db.prepare(
      "DELETE FROM sales_card WHERE marketer_id = ? AND brand_id = ? AND report_date = ?"
    ).run(user.id, brandId, reportDate);

  const insert = db.prepare(
    `INSERT INTO sales_card
       (marketer_id, brand_id, report_date, campaign_id, campaign_name, product_id,
        cost, sku_orders, cost_per_order, gross_revenue, roi)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const c of cards) {
    const cpo = c.orders > 0 ? round2(c.cost / c.orders) : null;
    const roi = c.cost > 0 ? round2(c.gross / c.cost) : null;
    await insert.run(
      user.id, brandId, reportDate, c.campaign_id, c.campaign_name, c.product_id,
      c.cost, c.orders, cpo, c.gross, roi
    );
  }

  return NextResponse.json({ ok: true, imported: cards.length, skipped, total: rows.length, report_date: reportDate });
}
