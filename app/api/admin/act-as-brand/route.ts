import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { ACT_AS_BRAND } from "@/lib/brand";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin "Urus" a brand: open /brand as that BRD-### account.
 * POST { brand_user_id } starts, DELETE stops. getBrandContext re-checks the
 * admin role on every request, so the cookie alone grants nothing.
 */
export async function POST(req: Request) {
  const real = await getRealSession();
  if (!real || real.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const id = Number(body.brand_user_id);
  const b = Number.isFinite(id)
    ? await db.prepare("SELECT id, name FROM users WHERE id = ? AND role = 'brand'").get<{ id: number; name: string }>(id)
    : undefined;
  if (!b) return NextResponse.json({ error: "Brand tidak dijumpai." }, { status: 404 });

  cookies().set(ACT_AS_BRAND, String(b.id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  return NextResponse.json({ ok: true, id: b.id, name: b.name });
}

export async function DELETE() {
  cookies().delete(ACT_AS_BRAND);
  return NextResponse.json({ ok: true });
}
