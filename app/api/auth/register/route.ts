import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { nextStaffId } from "@/lib/staff";
import { normalisePhone, newRegistrationMessage } from "@/lib/whatsapp";
import { sendAccountWa } from "@/lib/waAccount";
import { notifyAdmins, waReply } from "@/lib/waOutbox";
import { phoneClash, phoneClashError } from "@/lib/accounts";
import { registeredPendingWa } from "@/lib/approval";
import { passwordProblem, SIGNUP_PASSWORD_MIN } from "@/lib/passwordRule";
import { clientIp, overLimit, recordHits, signupRules, SIGNUP_LIMIT_MSG } from "@/lib/authHits";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Self-registration of a marketer or an affiliate from the website.
 *
 * Owner rule (22 Dec 2026): every self-registration waits for an admin. The
 * account is created PENDING (activated = false, approval_status 'pending',
 * lib/approval) — login is refused until an admin approves it in
 * Admin → Menunggu kelulusan. An approved affiliate still waits for a marketer
 * to claim it, as before.
 *
 * The Staff ID (MNL-/AFL-###) is generated; the password is the registrant's
 * own (min 10), so the WhatsApp never carries a password.
 *
 * Admin is never creatable here — this route used to trust `role` from the
 * body, so anyone could mint themselves an admin. There is one HQNL account,
 * provisioned out of band.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  const phone = normalisePhone(body.phone);
  const address = String(body.address ?? "").trim();
  const role = String(body.role ?? "");
  const password = String(body.password ?? "");

  if (role !== "marketer" && role !== "affiliate") {
    return NextResponse.json(
      { error: "Peranan mesti marketer atau affiliate." },
      { status: 400 }
    );
  }
  if (!name || !phone) {
    return NextResponse.json({ error: "Nama dan No WhatsApp diperlukan." }, { status: 400 });
  }
  // The Staff ID is generated below, so only the length can be wrong here (an
  // ID like AFL-123 is shorter than the minimum, so it can never be equal).
  const weak = passwordProblem(password, "", SIGNUP_PASSWORD_MIN);
  if (weak) return NextResponse.json({ error: weak }, { status: 400 });

  // One person, one account (see lib/accounts). Blocks signing up as a marketer
  // when this phone already has an affiliate account, and vice versa.
  const clash = await phoneClash(phone);
  if (clash)
    return NextResponse.json({ error: phoneClashError(clash) }, { status: 409 });

  const rules = signupRules(clientIp(req), phone);
  if (await overLimit(rules))
    return NextResponse.json({ error: SIGNUP_LIMIT_MSG }, { status: 429 });

  // Staff ID is generated, never chosen. The per-role sequence keeps the ID
  // collision-free even under concurrent creation.
  const staffId = await nextStaffId(role);
  const hash = bcrypt.hashSync(password, 10);

  const info = await db.prepare(
      `INSERT INTO users (name, phone, address, password_hash, role, staff_id, activated, signup_source, approval_status)
       VALUES (?, ?, ?, ?, ?, ?, false, 'self', 'pending') RETURNING id`
    )
    .run(name, phone, address || null, hash, role, staffId);
  await recordHits(rules);

  const newId = Number(info.lastInsertRowid);
  // Tell the registrant their ID and that an admin must approve first (immediate: they just
  // acted), and alert HQ that a registration is waiting — side by side, so two 30 s gateway
  // timeouts can never stack past the route budget. Best-effort: a failed message must not undo
  // a created account (the page shows the ID too).
  const [wa] = await Promise.all([
    sendAccountWa(phone, registeredPendingWa({ name, loginId: staffId }), { kind: "signup", refUserId: newId }),
    notifyAdmins(newRegistrationMessage({
      role: role as "marketer" | "affiliate",
      name, staffId, phone, via: "daftar sendiri di website — menunggu kelulusan admin",
    })),
  ]);

  return NextResponse.json({
    ok: true,
    id: newId,
    staff_id: staffId,
    activated: false,
    pending: true,
    ...waReply(wa),
  });
}
