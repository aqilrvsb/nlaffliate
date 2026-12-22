import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getMargin, liveAov } from "@/lib/marginStore";
import { MY_FEES } from "@/lib/margin";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Profile → "Margin kasar anggaran (%)": the brand's own estimate, optional (empty by default).
 * Brand logins (and an admin acting as the brand) only — never a granted marketer, since the
 * margin reveals product cost. Read by Run Iklan GMV for "ROI pulang modal" / "untung anggaran".
 */
const reply = async (bid: number) =>
  NextResponse.json({ ok: true, margin: await getMargin(bid), fees: MY_FEES, live_aov: await liveAov(bid) });


export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  return reply(ctx.brandUserId);
}

export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const m = Number(String(body.margin_pct ?? "").replace(",", "."));
  const rawAff = String(body.affiliate_pct ?? "").trim();
  const a = rawAff === "" ? 0 : Number(rawAff.replace(",", "."));
  if (!Number.isFinite(m) || m <= 0 || m > 100)
    return NextResponse.json({ error: "Margin mesti nombor antara 0 dan 100." }, { status: 400 });
  if (!Number.isFinite(a) || a < 0 || a >= 100)
    return NextResponse.json({ error: "Komisen affiliate mesti nombor antara 0 dan 99." }, { status: 400 });
  await db
    .prepare(
      `INSERT INTO brand_margin (brand_user_id, margin_pct, affiliate_pct, updated_at) VALUES (?, ?, ?, now())
       ON CONFLICT (brand_user_id) DO UPDATE SET margin_pct = EXCLUDED.margin_pct, affiliate_pct = EXCLUDED.affiliate_pct, updated_at = now()`
    )
    .run(ctx.brandUserId, Math.round(m * 100) / 100, Math.round(a * 100) / 100);
  return reply(ctx.brandUserId);
}

export async function DELETE() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  await db.prepare("DELETE FROM brand_margin WHERE brand_user_id = ?").run(ctx.brandUserId);
  return reply(ctx.brandUserId);
}
