import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { nextStaffId } from "@/lib/staff";
import { normalisePhone, accountCreatedMessage, newRegistrationMessage } from "@/lib/whatsapp";
import { notifyAdmins, waQueue, waReply } from "@/lib/waOutbox";
import { phoneClash, phoneClashError } from "@/lib/accounts";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A marketer registers an affiliate directly under themselves.
 *
 * The account is provisioned, not self-served: the Staff ID (AFL-###) and the
 * first password (the Staff ID itself) are generated and handed over by
 * WhatsApp. marketer_id is set on creation, so the affiliate can log in and
 * work straight away, then change the password.
 */
export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Marketers only." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  const phone = normalisePhone(body.phone);
  const address = String(body.address ?? "").trim();

  if (!name || !phone) {
    return NextResponse.json({ error: "Nama dan No WhatsApp diperlukan." }, { status: 400 });
  }

  // One phone = one account: don't register an affiliate on a number that
  // already belongs to someone (see lib/accounts).
  const clash = await phoneClash(phone);
  if (clash)
    return NextResponse.json({ error: phoneClashError(clash) }, { status: 409 });

  // Staff ID and first password are generated, never chosen. The sequence
  // keeps the ID collision-free even under concurrent creation.
  const staffId = await nextStaffId("affiliate");
  const hash = bcrypt.hashSync(staffId, 10);

  // Created inactive but notified at once: the affiliate gets their login
  // details (WhatsApp #1) immediately, so they can sign in — they just land on
  // a frozen page until this marketer presses Activate, which opens the
  // dashboard and sends the "system ready" WhatsApp #2.
  const info = await db.prepare(
      `INSERT INTO users (name, phone, address, password_hash, role, marketer_id, staff_id, activated)
       VALUES (?, ?, ?, ?, 'affiliate', ?, ?, false) RETURNING id`
    ).run(name, phone, address || null, hash, user.id, staffId);
  const newId = Number(info.lastInsertRowid);
  // Membership is the source of truth for who manages an affiliate; keep it in
  // step with the marketer_id set above.
  await db.prepare("INSERT INTO affiliate_marketers (marketer_id, affiliate_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
    .run(user.id, newId);

  // Best-effort: a failed message must not undo a created account. The first
  // password is the Staff ID itself, so nobody is locked out either way.
  // The affiliate did not just act (their marketer did): a held notice, queued
  // in the outbox and sent 08:00–22:00 MYT.
  const wa = await waQueue("account_created", phone, accountCreatedMessage({ name, staffId, password: staffId }), { refUserId: newId });

  // Alert HQ that this marketer just registered a new affiliate (immediate).
  await notifyAdmins(newRegistrationMessage({
    role: "affiliate", name, staffId, phone, via: `didaftar oleh ${user.name}`,
  }));

  return NextResponse.json({
    ok: true,
    id: newId,
    staff_id: staffId,
    ...waReply(wa),
  });
}
