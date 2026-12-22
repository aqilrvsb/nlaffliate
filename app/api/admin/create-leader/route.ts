import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { nextStaffId } from "@/lib/staff";
import { normalisePhone } from "@/lib/whatsapp";
import { phoneClash, phoneClashError } from "@/lib/accounts";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin provisions a Leader Marketer (LMNL-###). Leaders aren't self-service,
 * so this is admin-only — unlike /api/auth/register which is public and only
 * mints marketers/affiliates. Staff ID + first password (the Staff ID itself)
 * are generated and shown to the admin (no WhatsApp: login details are never sent — owner
 * decision 22 Dec 2026); the leader is usable at once.
 */
export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "Admin only." }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  const phone = normalisePhone(body.phone);
  const address = String(body.address ?? "").trim();
  if (!name || !phone) {
    return NextResponse.json({ error: "Nama dan No WhatsApp diperlukan." }, { status: 400 });
  }

  // One phone = one account (see lib/accounts).
  const clash = await phoneClash(phone);
  if (clash)
    return NextResponse.json({ error: phoneClashError(clash) }, { status: 409 });

  const staffId = await nextStaffId("leader");
  const hash = bcrypt.hashSync(staffId, 10);

  const info = await db
    .prepare(
      `INSERT INTO users (name, phone, address, password_hash, role, staff_id, activated)
       VALUES (?, ?, ?, ?, 'leader', ?, true) RETURNING id`
    )
    .run(name, phone, address || null, hash, staffId);

  // No WhatsApp (owner decision 22 Dec 2026: login details are never sent): the admin hands the
  // ID Staff (= first password) over in person; the screen says so.
  return NextResponse.json({
    ok: true,
    id: Number(info.lastInsertRowid),
    staff_id: staffId,
    whatsapp: false,
  });
}
