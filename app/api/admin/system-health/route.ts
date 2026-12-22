import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { getSetting } from "@/lib/settings";
import { HEALTH } from "@/lib/dbHealth";
import { WATCHDOG, lateness } from "@/lib/watchdog";

export const maxDuration = 60;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/**
 * Admin → Semakan Data → Kesihatan sistem (lib/dbHealth.ts, lib/watchdog.ts): the database level now,
 * the last hour of readings, how late each connection's sync is ("Lewat dari jadual"), and the incident
 * history. POST { op: "clear" } clears the history (marks it read; the admin bell drops to 0).
 */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const state = await db
    .prepare(
      `SELECT level, reading, to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at,
              to_char(changed_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS changed_at
         FROM db_health_state WHERE id = 1`
    )
    .get();
  const readings = await db
    .prepare(
      `SELECT to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS t, level, raw, cpu, iowait, mem_free_mb, active, oldest_s, timeouts_5m, metrics_ok
         FROM db_health_readings WHERE at > now() - interval '60 minutes' ORDER BY at DESC`
    )
    .all();
  const incidents = await db
    .prepare(
      `SELECT id, kind, level, title, detail, cleared,
              to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
         FROM system_incidents WHERE NOT cleared ORDER BY at DESC, id DESC LIMIT 200`
    )
    .all();
  const onAir = Math.min(30, Math.max(5, Number(await getSetting("sync_onair_min").catch(() => null)) || 15));
  const late = (await lateness(onAir).catch(() => [])).filter((r) => !r.demo).slice(0, 40);
  return NextResponse.json({ state, readings, incidents, late, thresholds: HEALTH, watchdog: WATCHDOG }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b?.op !== "clear") return NextResponse.json({ error: "Unknown op." }, { status: 400 });
  const r = await db.prepare("UPDATE system_incidents SET cleared = true WHERE NOT cleared").run();
  return NextResponse.json({ ok: true, cleared: r.changes });
}
