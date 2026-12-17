import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { normalisePhone } from "@/lib/whatsapp";
import { LIVE_USER_TYPES } from "@/lib/live";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Live users are people who run live sessions (KOL, Affiliate Special, Founder,
 * HQ) but have NO login account — the marketer keeps them as plain records.
 * No auth, no notification: pure CRUD.
 */
export async function GET() {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const rows = await db
    .prepare("SELECT id, name, user_type, phone, tiktok_link FROM live_users WHERE marketer_id = ? ORDER BY name")
    .all(user.id);
  return NextResponse.json({ live_users: rows });
}

export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  const type = String(body.user_type ?? "").trim();
  const phone = body.phone ? normalisePhone(body.phone) : null;
  const tiktok = String(body.tiktok_link ?? "").trim() || null;

  if (!name) return NextResponse.json({ error: "Nama diperlukan." }, { status: 400 });
  if (!LIVE_USER_TYPES.includes(type as any))
    return NextResponse.json({ error: "Pilih jenis yang sah." }, { status: 400 });

  const info = await db.prepare(
      "INSERT INTO live_users (marketer_id, name, user_type, phone, tiktok_link) VALUES (?, ?, ?, ?, ?) RETURNING id"
    ).run(user.id, name, type, phone, tiktok);
  return NextResponse.json({ ok: true, id: Number(info.lastInsertRowid) });
}
