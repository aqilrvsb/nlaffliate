import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { createSession } from "@/lib/session";
import { approvalBlock } from "@/lib/approval";
import { normaliseStaffId } from "@/lib/staff";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

/**
 * Login by Staff ID (MNL-/AFL-/HQNL). Every account has one, so this is the
 * only way in — there is no email fallback.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const staffId = normaliseStaffId(body.login ?? body.staff_id ?? "");
  const password = String(body.password ?? "");
  if (!staffId || !password) {
    return NextResponse.json({ error: "ID Staff dan password diperlukan." }, { status: 400 });
  }

  const row = await db
    .prepare("SELECT id, name, email, staff_id, password_hash, role, activated, approval_status FROM users WHERE staff_id = ?")
    .get<any>(staffId);

  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    return NextResponse.json({ error: "ID Staff atau password salah." }, { status: 401 });
  }

  // A self-registration waiting for (or refused by) an admin never gets a
  // session (lib/approval). Checked after the password, so only the owner of
  // the account learns its state.
  const held = approvalBlock(row.approval_status);
  if (held) return NextResponse.json({ error: held.error, code: held.code }, { status: 403 });

  // A deactivated account cannot log in. Affiliates wait for their marketer to
  // activate them; everyone else has been switched off by an admin.
  if (!row.activated) {
    return NextResponse.json(
      {
        error: row.role === "affiliate"
          ? "Akaun anda belum diaktifkan. Sila tunggu marketer mengaktifkan akaun anda."
          : "Akaun anda telah dinyahaktifkan. Sila hubungi admin.",
      },
      { status: 403 }
    );
  }

  await createSession({
    id: row.id,
    name: row.name,
    email: row.email ?? "",
    staff_id: row.staff_id ?? "",
    role: row.role,
  });
  return NextResponse.json({ ok: true, role: row.role });
}
