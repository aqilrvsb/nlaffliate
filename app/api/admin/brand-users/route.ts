import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { onboardingStatus } from "@/lib/onboarding";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/** Admin → List Brand: every BRD-### login with its catalogue brands + TikTok status. */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const brands = await db
    .prepare(
      `SELECT u.id, u.name, u.staff_id, u.phone, u.activated, u.signup_source, u.approval_status,
              COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name)
                          FROM brand_user_brands ub JOIN brands b ON b.id = ub.brand_id
                         WHERE ub.brand_user_id = u.id), '[]'::json) AS catalogue,
              c.demo AS tt_demo,
              to_char(c.last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS tt_last_sync,
              c.last_sync_ok AS tt_ok, c.last_error AS tt_error,
              (c.brand_user_id IS NOT NULL) AS tt_connected,
              (SELECT COUNT(*)::int FROM tiktok_ads_links l WHERE l.brand_user_id = u.id AND l.selected) AS tt_accounts,
              (SELECT COUNT(*)::int FROM tiktok_live_rooms r WHERE r.brand_user_id = u.id) AS tt_rooms
         FROM users u
         LEFT JOIN tiktok_ads_connections c ON c.brand_user_id = u.id
        WHERE u.role = 'brand'
        ORDER BY u.staff_id`
    )
    .all();

  const catalogue = await db
    .prepare("SELECT id, name FROM brands WHERE marketer_id IS NULL ORDER BY name")
    .all();
  // Onboarding status line (same steps as the brand's "Mula di sini" checklist).
  const ob = await onboardingStatus().catch(() => null);

  return NextResponse.json({
    brands: (brands as { id: number }[]).map((b) => ({ ...b, onboarding: ob?.get(Number(b.id)) ?? null })),
    catalogue,
  });
}

/** Replace a brand login's catalogue brands. Body: { id, catalogue_ids: number[] } */
export async function PATCH(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const id = Number(body.id);
  const ids: number[] = Array.isArray(body.catalogue_ids)
    ? [...new Set<number>(body.catalogue_ids.map(Number).filter((n: number) => Number.isFinite(n)))]
    : [];
  if (!Number.isFinite(id)) return NextResponse.json({ error: "Bad id." }, { status: 400 });
  if (ids.length === 0)
    return NextResponse.json({ error: "Pilih sekurang-kurangnya satu brand katalog." }, { status: 400 });

  const target = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'brand'")
    .get(id);
  if (!target) return NextResponse.json({ error: "Brand tidak dijumpai." }, { status: 404 });

  const valid = await db
    .prepare(`SELECT id FROM brands WHERE marketer_id IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
    .all<{ id: number }>(...ids);
  if (valid.length !== ids.length)
    return NextResponse.json({ error: "Brand katalog tidak sah." }, { status: 400 });

  await db
    .prepare(`DELETE FROM brand_user_brands WHERE brand_user_id = ? AND brand_id NOT IN (${ids.map(() => "?").join(",")})`)
    .run(id, ...ids);
  for (const bid of ids) {
    await db
      .prepare("INSERT INTO brand_user_brands (brand_user_id, brand_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(id, bid);
  }
  return NextResponse.json({ ok: true });
}
