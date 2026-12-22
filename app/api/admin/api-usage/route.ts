import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { fuseStatus, limitAlerts, usageReport, USAGE_GROUPS } from "@/lib/apiUsage";
import { QPD_FUSE, TT_LIMITS, reportLimits, resetFuse, setRateTier } from "@/lib/ttLimit";
import { BACKFILL_CAP_SHARE, backfillMax, backfillQueue, nearWaSlot, reportDay, type BackfillHold } from "@/lib/backfill";
import { setSetting } from "@/lib/settings";
import { atLeast, currentLevel } from "@/lib/dbHealth";

/** Today's report-call capacity + the back-fill queue (lib/backfill), with each brand's reason to wait. */
async function capacity() {
  const [day, max] = await Promise.all([reportDay(), backfillMax()]);
  const wa = nearWaSlot();
  const dbBusy = atLeast(await currentLevel(), "amber");
  const [ads, shop] = [await backfillQueue("ads", max), await backfillQueue("shop", max)];
  const ids = [...new Set([...ads, ...shop].map((r) => r.bid))];
  const names = ids.length
    ? await db.prepare("SELECT id, name, staff_id FROM users WHERE id = ANY(?::bigint[])").all<{ id: number; name: string; staff_id: string }>(`{${ids.join(",")}}`)
    : [];
  const nm = new Map(names.map((n) => [Number(n.id), `${n.name} (${n.staff_id})`]));
  const hold = (src: "ads" | "shop", r: { admitted: boolean; status: string }): BackfillHold | null => {
    if (!r.admitted) return "queued";
    if (wa) return "wa";
    if (dbBusy) return "db";
    if (src === "ads" && day.share >= BACKFILL_CAP_SHARE) return "cap";
    if (src === "ads" && r.status === "pending" && day.projected_share >= BACKFILL_CAP_SHARE) return "cap_start";
    return null;
  };
  const rows = (src: "ads" | "shop", q: typeof ads) => q.map((r) => ({ ...r, brand: nm.get(r.bid) ?? String(r.bid), hold: hold(src, r) }));
  return { day, max, guard: BACKFILL_CAP_SHARE, wa_now: wa, queue: { ads: rows("ads", ads), shop: rows("shop", shop) } };
}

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
  const [report, alerts, fuses, rl, cap] = await Promise.all([usageReport(), limitAlerts(), fuseStatus(), reportLimits(), capacity().catch(() => null)]);
  const dayRow = await db
    .prepare("SELECT COALESCE(SUM(n), 0)::int AS n FROM tiktok_api_calls_day WHERE day = (now() AT TIME ZONE 'UTC')::date AND api = 'ads:report'")
    .get<{ n: number }>()
    .catch(() => null);
  return NextResponse.json({ ...report, alerts, fuses, groups: USAGE_GROUPS, limits: { ...TT_LIMITS, report: { perMin: rl.perMin, perSec: rl.perSec, perDay: rl.perDay } },
    qpd_fuse: QPD_FUSE, tier: rl.tier, report_day: { calls: Number(dayRow?.n) || 0, fuse: rl.dayFuse, cap: rl.perDay }, capacity: cap },
    { headers: { "Cache-Control": "no-store" } });
}

/** { reset: "ads:report" } — back to the base fuse after an automatic 10% drop.
 *  { tier: "advanced" | "premium" } — TikTok's rate tier for the GMV Max report endpoint (also clears its drop). */
export async function POST(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (b?.backfill_max !== undefined) {
    const n = Number(b.backfill_max);
    if (!Number.isInteger(n) || n < 1 || n > 20) return NextResponse.json({ error: "Bilangan back-fill serentak mesti 1–20." }, { status: 400 });
    await setSetting("backfill_max", String(n));
    return NextResponse.json({ ok: true, backfill_max: n });
  }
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
