import { NextResponse } from "next/server";
import db from "@/lib/db";
import { createSession, getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Switch Brand — move between brand logins of the same group (users.brand_group) without
 * typing the other password.
 *
 *  GET  → the active brand logins in the caller's group ([] when the caller has no group).
 *  POST { id } → a new session as that brand.
 *
 * Only a brand logged in as itself may switch (not an admin managing a brand), and both
 * ends are re-checked here on every call: same group, role brand, activated. A brand with
 * no group can never switch, and nobody can switch into a brand outside their group.
 */
type Me = { id: number; brand_group: string | null };

async function me(): Promise<Me | null> {
  const real = await getRealSession();
  if (!real || real.role !== "brand") return null;
  return (
    (await db
      .prepare("SELECT id, brand_group FROM users WHERE id = ? AND role = 'brand' AND activated")
      .get<Me>(real.id)) ?? null
  );
}

export async function GET() {
  const t = serverT();
  const m = await me();
  if (!m) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  if (!m.brand_group) return NextResponse.json({ brands: [] });
  const rows = await db
    .prepare(
      `SELECT id, name, staff_id FROM users
        WHERE role = 'brand' AND activated AND brand_group = ?
        ORDER BY (id = ?) DESC, upper(name)`
    )
    .all<{ id: number; name: string; staff_id: string | null }>(m.brand_group, m.id);
  return NextResponse.json(
    { brands: rows.map((r) => ({ id: Number(r.id), name: r.name, staff_id: r.staff_id ?? "", current: Number(r.id) === Number(m.id) })) },
    { headers: { "cache-control": "private, no-store" } }
  );
}

export async function POST(req: Request) {
  const t = serverT();
  const m = await me();
  if (!m) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: t("Brand tidak sah.") }, { status: 400 });
  if (!m.brand_group) return NextResponse.json({ error: t("Brand ini tiada dalam kumpulan anda.") }, { status: 403 });
  const target = await db
    .prepare(
      `SELECT id, name, email, staff_id FROM users
        WHERE id = ? AND role = 'brand' AND activated AND brand_group = ?`
    )
    .get<{ id: number; name: string; email: string | null; staff_id: string | null }>(id, m.brand_group);
  if (!target) return NextResponse.json({ error: t("Brand ini tiada dalam kumpulan anda.") }, { status: 403 });
  if (Number(target.id) !== Number(m.id)) {
    await createSession({
      id: Number(target.id), name: target.name, email: target.email ?? "", staff_id: target.staff_id ?? "", role: "brand",
    });
  }
  return NextResponse.json({ ok: true, name: target.name });
}
