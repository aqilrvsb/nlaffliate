import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";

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

  // No WhatsApp to the marketer (owner decision 22 Dec 2026: the assignment alert was removed).
  return NextResponse.json({ ok: true });
}
