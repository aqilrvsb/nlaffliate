import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { nextStaffId } from "@/lib/staff";
import { normalisePhone } from "@/lib/whatsapp";
import { phoneClash, phoneClashError } from "@/lib/accounts";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin provisions a Brand login (BRD-###) linked to one or more admin
 * catalogue brands. Not self-service (there is no public brand register).
 * First password = the Staff ID, shown to the admin on screen; no WhatsApp is
 * sent from here.
 */
export async function POST(req: Request) {
  const user = await getRealSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  const phone = body.phone ? normalisePhone(body.phone) : "";
  const ids: number[] = Array.isArray(body.catalogue_ids)
    ? [...new Set<number>(body.catalogue_ids.map(Number).filter((n: number) => Number.isFinite(n)))]
    : [];
  if (!name) return NextResponse.json({ error: "Nama brand diperlukan." }, { status: 400 });
  if (ids.length === 0)
    return NextResponse.json({ error: "Pilih sekurang-kurangnya satu brand katalog." }, { status: 400 });

  const valid = await db
    .prepare(
      `SELECT id FROM brands WHERE marketer_id IS NULL AND id IN (${ids.map(() => "?").join(",")})`
    )
    .all<{ id: number }>(...ids);
  if (valid.length !== ids.length)
    return NextResponse.json({ error: "Brand katalog tidak sah." }, { status: 400 });

  if (phone) {
    const clash = await phoneClash(phone);
    if (clash) return NextResponse.json({ error: phoneClashError(clash) }, { status: 409 });
  }

  const staffId = await nextStaffId("brand");
  const info = await db
    .prepare(
      `INSERT INTO users (name, phone, password_hash, role, staff_id, activated)
       VALUES (?, ?, ?, 'brand', ?, true) RETURNING id`
    )
    .run(name, phone || null, bcrypt.hashSync(staffId, 10), staffId);
  const id = Number(info.lastInsertRowid);

  for (const bid of ids) {
    await db
      .prepare("INSERT INTO brand_user_brands (brand_user_id, brand_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(id, bid);
  }

  return NextResponse.json({ ok: true, id, staff_id: staffId, password: staffId });
}
