import { NextResponse } from "next/server";
import { approveRegistration, cleanReason, realAdmin, rejectRegistration } from "@/lib/approvalQueue";

// lib/db can retry a stalled query (2 × 18 s): keep the budget above that. The approval WhatsApp is
// only queued here (lib/waOutbox); the cron wa-outbox sends it.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Decide one pending self-registration. Body: { action: 'approve' | 'reject', reason? }.
 * approve → { ok, status: 'approved', notified, notify_note, wa_status }; reject (reason 3–300 chars) →
 * { ok, status: 'rejected' }. 409 when another admin already decided it.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const admin = await realAdmin();
  if (!admin) return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Bad id." }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const action = body?.action;

  let out;
  if (action === "approve") {
    out = await approveRegistration(id, Number(admin.id));
  } else if (action === "reject") {
    const r = cleanReason(body?.reason);
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 400 });
    out = await rejectRegistration(id, Number(admin.id), r.reason);
  } else {
    return NextResponse.json({ error: "Tindakan tidak sah." }, { status: 400 });
  }

  if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.httpStatus });
  return NextResponse.json(out);
}
