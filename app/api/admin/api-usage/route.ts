import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { fuseStatus, limitAlerts, usageReport, USAGE_GROUPS } from "@/lib/apiUsage";
import { QPD_FUSE, TT_LIMITS, reportLimits, resetFuse, setRateTier } from "@/lib/ttLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/** Admin → Semakan Data → Penggunaan API: 14-day usage vs TikTok's limits, owner alerts, fuses. */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const [report, alerts, fuses, rl] = await Promise.all([usageReport(), limitAlerts(), fuseStatus(), reportLimits()]);
  const dayRow = await db
    .prepare("SELECT COALESCE(SUM(n), 0)::int AS n FROM tiktok_api_calls_day WHERE day = (now() AT TIME ZONE 'UTC')::date AND api = 'ads:report'")
    .get<{ n: number }>()
    .catch(() => null);
  return NextResponse.json({ ...report, alerts, fuses, groups: USAGE_GROUPS, limits: { ...TT_LIMITS, report: { perMin: rl.perMin, perSec: rl.perSec, perDay: rl.perDay } },
    qpd_fuse: QPD_FUSE, tier: rl.tier, report_day: { calls: Number(dayRow?.n) || 0, fuse: rl.dayFuse, cap: rl.perDay } },
    { headers: { "Cache-Control": "no-store" } });
}

/** { reset: "ads:report" } — back to the base fuse after an automatic 10% drop.
 *  { tier: "advanced" | "premium" } — TikTok's rate tier for the GMV Max report endpoint (also clears its drop). */
export async function POST(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (b?.tier !== undefined) {
    if (b.tier !== "advanced" && b.tier !== "premium") return NextResponse.json({ error: "Tahap tidak sah." }, { status: 400 });
    await setRateTier(b.tier);
    return NextResponse.json({ ok: true, tier: b.tier });
  }
  const grp = String(b?.reset ?? "");
  if (!["ads:report", "ads:other", "ads:write", "shop:analytics"].includes(grp)) return NextResponse.json({ error: "Kumpulan tidak sah." }, { status: 400 });
  await resetFuse(grp);
  return NextResponse.json({ ok: true });
}
