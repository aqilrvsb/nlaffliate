import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { UPDATE_SOURCES, UPDATE_STATUSES, runPlatformUpdates } from "@/lib/platformUpdates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Admin → Update TikTok (lib/platformUpdates.ts). Admins only.
 *   GET ?count=1                       → { fresh } for the sidebar badge
 *   GET ?source=&show=open|all         → sources, upcoming breaking changes, entries (≤300)
 *   POST { action: "run" }             → read the official pages now
 *   POST { action: "set", id, status, note } → our decision on one entry
 */
const admin = async () => (await getRealSession())?.role === "admin";
const denied = () => NextResponse.json({ error: "Admin sahaja." }, { status: 403 });

export async function GET(req: Request) {
  if (!(await admin())) return denied();
  const q = new URL(req.url).searchParams;
  const c = await db.prepare("SELECT COUNT(*)::int AS n FROM platform_updates WHERE status = 'new'").get<{ n: number }>();
  if (q.get("count")) return NextResponse.json({ fresh: c?.n ?? 0 });
  const source = UPDATE_SOURCES.find((s) => s === q.get("source")) ?? null;
  const open = q.get("show") !== "all";
  const cols = `id, source, entry_date::text AS date, deadline::text AS deadline, category, title, body, action, url, relevant, status, note, first_seen_at::text AS seen_at`;
  const sources = await db.prepare(
    `SELECT source, last_try_at::text AS last_try_at, last_ok_at::text AS last_ok_at, entries, added, error FROM platform_update_sources`).all();
  const upcoming = await db.prepare(
    `SELECT ${cols}, (deadline - (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)::int AS days FROM platform_updates
      WHERE deadline >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AND (source = 'breaking' OR relevant) ORDER BY deadline, id`).all();
  const items = await db.prepare(
    `SELECT ${cols} FROM platform_updates WHERE (?::text IS NULL OR source = ?) ${open ? "AND status IN ('new', 'todo')" : ""}
      ORDER BY (status = 'new') DESC, relevant DESC, entry_date DESC NULLS LAST, id DESC LIMIT 300`).all(source, source);
  return NextResponse.json({ fresh: c?.n ?? 0, sources, upcoming, items });
}

export async function POST(req: Request) {
  if (!(await admin())) return denied();
  const b = await req.json().catch(() => null);
  if (b?.action === "run") return NextResponse.json({ ok: true, results: await runPlatformUpdates() });
  if (b?.action === "set") {
    const id = Number(b.id), status = UPDATE_STATUSES.find((s) => s === b.status);
    if (!Number.isSafeInteger(id) || id <= 0 || !status) return NextResponse.json({ error: "Permintaan tidak sah." }, { status: 400 });
    const note = typeof b.note === "string" ? b.note.trim().slice(0, 1000) || null : null;
    await db.prepare("UPDATE platform_updates SET status = ?, note = ?, updated_at = now() WHERE id = ?").run(status, note, id);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "Permintaan tidak sah." }, { status: 400 });
}
