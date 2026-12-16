import { NextResponse } from "next/server";
import { getRealSession } from "@/lib/session";
import { fuseStatus, limitAlerts, usageReport, USAGE_GROUPS } from "@/lib/apiUsage";
import { QPD_FUSE, TT_LIMITS, resetFuse } from "@/lib/ttLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/** Admin → Semakan Data → Penggunaan API: 14-day usage vs TikTok's limits, owner alerts, fuses. */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const [report, alerts, fuses] = await Promise.all([usageReport(), limitAlerts(), fuseStatus()]);
  return NextResponse.json({ ...report, alerts, fuses, groups: USAGE_GROUPS, limits: TT_LIMITS, qpd_fuse: QPD_FUSE },
    { headers: { "Cache-Control": "no-store" } });
}

/** { reset: "ads:report" } — back to the base fuse after an automatic 10% drop. */
export async function POST(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const b = await req.json().catch(() => null);
  const grp = String(b?.reset ?? "");
  if (!["ads:report", "ads:other", "ads:write", "shop:analytics"].includes(grp)) return NextResponse.json({ error: "Kumpulan tidak sah." }, { status: 400 });
  await resetFuse(grp);
  return NextResponse.json({ ok: true });
}
