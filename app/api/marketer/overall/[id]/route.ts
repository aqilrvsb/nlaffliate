import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const num = (v: any) => {
  if (v === "" || v == null) return null;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const intOrNull = (v: any) => {
  const n = num(v);
  return n == null ? null : Math.round(n);
};

async function mine(id: number) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader") return null;
  const row = await db.prepare("SELECT id FROM overall_reports WHERE id = ? AND marketer_id = ?")
    .get(id, user.id);
  return row ? user : null;
}

/** Edit one Overall report. Cost/Order and ROI re-derive from Cost/Orders/Gross. */
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const user = await mine(id);
  if (!user) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const b = await req.json().catch(() => ({}));
  const cost = num(b.cost);
  const gross = num(b.gross_revenue);
  const orders = intOrNull(b.sku_orders);
  const cpo = cost && cost > 0 && orders && orders > 0
    ? Math.round((cost / orders) * 100) / 100 : null;
  const roi = cost && cost > 0 && gross != null
    ? Math.round((gross / cost) * 100) / 100 : null;

  await db.prepare(
      `UPDATE overall_reports SET
         cost = ?, sku_orders = ?, cost_per_order = ?, gross_revenue = ?, roi = ?,
         gmv = ?, visitors = ?, product_impressions = ?, product_clicks = ?,
         gmv_live = ?, gmv_live_creator = ?, gmv_live_seller = ?,
         gmv_video = ?, gmv_video_creator = ?, gmv_video_seller = ?, gmv_product_cards = ?
       WHERE id = ?`
    ).run(
      cost, orders, cpo, gross, roi,
      num(b.gmv), intOrNull(b.visitors), intOrNull(b.product_impressions), intOrNull(b.product_clicks),
      num(b.gmv_live), num(b.gmv_live_creator), num(b.gmv_live_seller),
      num(b.gmv_video), num(b.gmv_video_creator), num(b.gmv_video_seller), num(b.gmv_product_cards),
      id
    );
  return NextResponse.json({ ok: true, roi });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!(await mine(id))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  await db.prepare("DELETE FROM overall_reports WHERE id = ?").run(id);
  return NextResponse.json({ ok: true });
}
