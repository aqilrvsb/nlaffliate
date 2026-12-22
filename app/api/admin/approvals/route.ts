import { NextResponse } from "next/server";
import { approvalQueue, pendingCount, realAdmin } from "@/lib/approvalQueue";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin → Menunggu kelulusan. ?count=1: only the sidebar badge (pending self-registrations).
 * Otherwise the pending queue (oldest first), the last 30 decisions (newest first) with who
 * decided, and the live brand count against the tested capacity. Admin only.
 */
export async function GET(req: Request) {
  if (!(await realAdmin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  if (new URL(req.url).searchParams.get("count") === "1")
    return NextResponse.json({ count: await pendingCount() });
  return NextResponse.json(await approvalQueue());
}
