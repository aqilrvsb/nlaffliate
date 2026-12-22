import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { decryptToken, revokeToken, tiktokConfigured } from "@/lib/tiktokAds";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin edits an account: rename, reset password, and/or activate-deactivate.
 *
 * Staff ID stays immutable (it's the login identity). Each field is optional —
 * a blank password means "leave it as is", so a rename or a toggle can be saved
 * on its own. `activated = false` blocks that user from logging in (enforced in
 * the login route).
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const user = await getSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const id = Number(params.id);
  if (!Number.isFinite(id))
    return NextResponse.json({ error: "Bad id." }, { status: 400 });

  const target = await db
    .prepare("SELECT id, staff_id, role FROM users WHERE id = ?")
    .get<{ id: number; staff_id: string | null; role: string }>(id);
  if (!target)
    return NextResponse.json({ error: "Account not found." }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const name = body.name === undefined ? undefined : String(body.name).trim();
  const password = body.password === undefined ? undefined : String(body.password);
  const activated = body.activated === undefined ? undefined : Boolean(body.activated);

  if (name !== undefined && !name)
    return NextResponse.json({ error: "Nama tidak boleh kosong." }, { status: 400 });
  if (password !== undefined && password && password.length < 4)
    return NextResponse.json({ error: "Password sekurang-kurangnya 4 aksara." }, { status: 400 });

  // Locking yourself out is never what you meant.
  if (activated === false && id === user.id)
    return NextResponse.json({ error: "You cannot deactivate your own account." }, { status: 409 });

  const sets: string[] = [];
  const args: any[] = [];
  if (name !== undefined) { sets.push("name = ?"); args.push(name); }
  if (password) { sets.push("password_hash = ?"); args.push(bcrypt.hashSync(password, 10)); }
  if (activated !== undefined) { sets.push("activated = ?"); args.push(activated); }
  // An admin switching ON a self-registration that waits for (or was refused)
  // approval IS the approval (lib/approval) — record who and when.
  if (activated === true) {
    sets.push(
      "approval_by = CASE WHEN approval_status IN ('pending','rejected') THEN ? ELSE approval_by END",
      "approval_at = CASE WHEN approval_status IN ('pending','rejected') THEN now() ELSE approval_at END",
      "approval_reason = CASE WHEN approval_status IN ('pending','rejected') THEN NULL ELSE approval_reason END",
      "approval_status = CASE WHEN approval_status IN ('pending','rejected') THEN 'approved' ELSE approval_status END",
    );
    args.push(user.id);
  }

  if (sets.length === 0)
    return NextResponse.json({ error: "Tiada perubahan." }, { status: 400 });

  args.push(id);
  await db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...args);

  return NextResponse.json({
    ok: true, name, password_changed: !!password,
    activated: activated === undefined ? undefined : activated,
  });
}

/**
 * Delete an affiliate or marketer account.
 *
 * Deletion cascades widely, and the two roles lose very different things, so
 * the first call always refuses and reports exactly what would go. The caller
 * repeats with ?force=1 once the operator has seen the list.
 *
 * Marketers are the dangerous case: their affiliates survive (marketer_id is
 * SET NULL, so the accounts simply become unassigned) but every brand,
 * Overall report, Pillar entry and Product GMV row they own is destroyed.
 */
export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const user = await getSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const id = Number(params.id);
  if (!Number.isFinite(id))
    return NextResponse.json({ error: "Bad id." }, { status: 400 });

  if (id === user.id)
    return NextResponse.json(
      { error: "You cannot delete your own account." },
      { status: 409 }
    );

  const target = await db
    .prepare("SELECT id, name, staff_id, role FROM users WHERE id = ?")
    .get<{ id: number; name: string; staff_id: string | null; role: string }>(id);
  if (!target)
    return NextResponse.json({ error: "Account not found." }, { status: 404 });

  // Losing every admin would lock everyone out of assignment and settings.
  if (target.role === "admin") {
    const others = await db
      .prepare("SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin' AND id <> ?")
      .get<{ n: number }>(id);
    if ((others?.n ?? 0) === 0)
      return NextResponse.json(
        { error: "This is the only admin account — create another before deleting it." },
        { status: 409 }
      );
  }

  const count = async (sql: string) =>
    (await db.prepare(sql).get<{ n: number }>(id))?.n ?? 0;

  let impact: Record<string, number>;
  if (target.role === "marketer") {
    impact = {
      affiliates_unassigned: await count(
        "SELECT COUNT(*)::int AS n FROM users WHERE marketer_id = ?"
      ),
      brands: await count("SELECT COUNT(*)::int AS n FROM brands WHERE marketer_id = ?"),
      overall_reports: await count(
        "SELECT COUNT(*)::int AS n FROM overall_reports WHERE marketer_id = ?"
      ),
      pillar_entries: await count(
        "SELECT COUNT(*)::int AS n FROM pillar_entries WHERE marketer_id = ?"
      ),
      unknown_rows: await count(
        "SELECT COUNT(*)::int AS n FROM unknown_lives WHERE marketer_id = ?"
      ),
    };
  } else if (target.role === "brand") {
    impact = {
      tiktok_ads_connection: await count(
        "SELECT COUNT(*)::int AS n FROM tiktok_ads_connections WHERE brand_user_id = ?"
      ),
      tiktok_ad_accounts: await count(
        "SELECT COUNT(*)::int AS n FROM tiktok_ads_links WHERE brand_user_id = ?"
      ),
      tiktok_live_rooms: await count(
        "SELECT COUNT(*)::int AS n FROM tiktok_live_rooms WHERE brand_user_id = ?"
      ),
      tiktok_gmv_report_rows: await count(
        `SELECT ((SELECT COUNT(*) FROM tiktok_gmv_campaign_daily WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_gmv_product_daily WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_gmv_creative_daily WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_ttam_daily WHERE brand_user_id = $1))::int AS n`
      ),
      tiktok_shop_connection: await count(
        "SELECT COUNT(*)::int AS n FROM tiktok_shop_connections WHERE brand_user_id = ?"
      ),
      tiktok_shop_rows: await count(
        `SELECT ((SELECT COUNT(*) FROM tiktok_shop_daily WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_shop_lives WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_shop_product_daily WHERE brand_user_id = $1)
               + (SELECT COUNT(*) FROM tiktok_shop_video_daily WHERE brand_user_id = $1))::int AS n`
      ),
    };
  } else {
    impact = {
      lives: await count("SELECT COUNT(*)::int AS n FROM bookings WHERE user_id = ?"),
      tiktok_links: await count(
        "SELECT COUNT(*)::int AS n FROM tiktok_profiles WHERE user_id = ?"
      ),
      posts: await count("SELECT COUNT(*)::int AS n FROM posts WHERE user_id = ?"),
      samples: await count(
        "SELECT COUNT(*)::int AS n FROM sample_requests WHERE user_id = ?"
      ),
    };
  }

  const url = new URL(req.url);
  if (url.searchParams.get("force") !== "1") {
    return NextResponse.json(
      {
        needsConfirm: true,
        name: target.name,
        staff_id: target.staff_id,
        role: target.role,
        impact,
        // Spelled out because the two roles differ in a way that matters:
        // an affiliate's history dies with them, a marketer's affiliates live on.
        note: target.role === "marketer"
          ? "Affiliate accounts are kept but become unassigned (they lose dashboard access until reassigned). Everything else listed is deleted."
          : target.role === "brand"
            ? "The brand login, its TikTok connection and all synced TikTok data are deleted permanently."
            : "All of this affiliate's history is deleted permanently.",
      },
      { status: 409 }
    );
  }

  if (target.role === "brand") {
    // Best effort: tell TikTok to revoke the ads token (as Putuskan does). The
    // Shop token has no revoke API — deleting the rows below wipes it from us.
    const conn = await db
      .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
      .get<{ demo: boolean; access_token_enc: string | null }>(id);
    if (conn && !conn.demo && conn.access_token_enc && tiktokConfigured()) {
      await revokeToken(decryptToken(conn.access_token_enc)).catch(() => null);
    }
    // Store-install claims this brand used (used_by is SET NULL, not cascade).
    await db.prepare("DELETE FROM tiktok_shop_claims WHERE used_by = ?").run(id);
  }
  // Every brand_user_id table (TikTok ads + shop connections, tokens, links,
  // reports, shop analytics, brand_user_brands, account map) cascades from users.
  await db.prepare("DELETE FROM users WHERE id = ?").run(id);
  return NextResponse.json({ ok: true, deleted: target.name, impact });
}
