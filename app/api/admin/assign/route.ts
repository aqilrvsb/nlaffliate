import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { affiliateAssignedMessage } from "@/lib/whatsapp";
import { waQueue, waReply } from "@/lib/waOutbox";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { affiliate_id, marketer_id } = await req.json();
  if (!affiliate_id)
    return NextResponse.json({ error: "affiliate_id required" }, { status: 400 });

  // affiliate must be an affiliate
  const aff = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'affiliate'")
    .get(affiliate_id);
  if (!aff) return NextResponse.json({ error: "Affiliate not found" }, { status: 404 });

  // marketer_id may be null (unassign) or must be a marketer
  let mid: number | null = null;
  if (marketer_id) {
    const mk = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'marketer'")
      .get(marketer_id);
    if (!mk) return NextResponse.json({ error: "Marketer not found" }, { status: 404 });
    mid = Number(marketer_id);
  }

  await db.prepare("UPDATE users SET marketer_id = ? WHERE id = ?").run(mid, affiliate_id);
  // An admin assigning a self-registered affiliate approves it (lib/approval).
  if (mid) {
    await db.prepare(
      "UPDATE users SET approval_status = 'approved', approval_by = ?, approval_at = now(), approval_reason = NULL WHERE id = ? AND approval_status IN ('pending','rejected')"
    ).run(user.id, affiliate_id);
  }

  // Keep membership (the source of truth for who manages an affiliate) in step
  // with the primary marketer_id. Assigning to a marketer adds them; clearing
  // the assignment (Unassigned) empties the roster so the affiliate returns to
  // the pending grab pool. Extra managers a marketer requested are left intact.
  if (mid) {
    await db.prepare("INSERT INTO affiliate_marketers (marketer_id, affiliate_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(mid, affiliate_id);
  } else {
    await db.prepare("DELETE FROM affiliate_marketers WHERE affiliate_id = ?").run(affiliate_id);
  }

  // The affiliate is told they can log in only when the marketer presses
  // Activate. But alert the MARKETER now, so they know a new affiliate landed
  // in their list and can go set it up. Best-effort; a held notice (the marketer did not just
  // act): queued in the outbox, sent 08:00–22:00 MYT (notified null = dalam giliran).
  let notified: boolean | null = null;
  let notify_note: string | null = null;
  let wa_status: string | null = null;
  if (mid) {
    const info = await db
      .prepare(
        `SELECT m.phone AS marketer_phone, a.name AS aff_name, a.staff_id AS aff_staff
           FROM users m JOIN users a ON a.id = ?
          WHERE m.id = ?`
      )
      .get<{ marketer_phone: string | null; aff_name: string; aff_staff: string | null }>(affiliate_id, mid);
    if (info) {
      const wa = await waQueue(
        "assigned",
        info.marketer_phone,
        affiliateAssignedMessage({ affiliateName: info.aff_name, affiliateStaffId: info.aff_staff }),
        { refUserId: mid }
      );
      ({ notified, notify_note, wa_status } = waReply(wa));
    }
  }

  return NextResponse.json({ ok: true, notified, notify_note, wa_status });
}
