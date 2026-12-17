import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { accKey, pickableAffiliates } from "@/lib/affiliateLabels";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { dropBrandCache } from "@/lib/brandCache";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Tetapkan nama" — the brand's own name for a TikTok account its shop data shows
 * but no affiliate link matches (e.g. the shop's official account, a creator who
 * never registered). Brand-scoped, display only: an existing affiliate of the
 * brand, or a free label (no login). Many accounts may share one name. The brand
 * login and an admin acting as that brand can edit.
 *
 *   POST   { acc, affiliate_id }  or  { acc, label }   — set / change
 *   DELETE ?acc=                                       — remove
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const acc = accKey(body.acc);
  if (!acc || acc.length > 100) return NextResponse.json({ error: t("Akaun TikTok tidak sah.") }, { status: 400 });

  const affId = body.affiliate_id == null || body.affiliate_id === "" ? null : Number(body.affiliate_id);
  const label = affId ? null : String(body.label ?? "").replace(/\s+/g, " ").trim();
  if (affId) {
    // Only an affiliate of this brand / already in its data — never any user by id.
    const allowed = await pickableAffiliates(ctx.brandUserId);
    if (!allowed.some((a) => a.id === affId))
      return NextResponse.json({ error: t("Affiliate ini bukan affiliate brand anda.") }, { status: 400 });
  } else if (!label) {
    return NextResponse.json({ error: t("Pilih affiliate atau tulis nama.") }, { status: 400 });
  } else if (label.length > 80) {
    return NextResponse.json({ error: t("Nama terlalu panjang (maksimum 80 aksara).") }, { status: 400 });
  }

  const who = await getRealSession();
  await db
    .prepare(
      `INSERT INTO brand_account_names (brand_user_id, acc_key, affiliate_id, label, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, now())
       ON CONFLICT (brand_user_id, acc_key)
       DO UPDATE SET affiliate_id = EXCLUDED.affiliate_id, label = EXCLUDED.label,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`
    )
    .run(ctx.brandUserId, acc, affId, label, who?.id ?? null);
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true, acc });
}

export async function DELETE(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const acc = accKey(new URL(req.url).searchParams.get("acc"));
  if (!acc) return NextResponse.json({ error: t("Akaun TikTok tidak sah.") }, { status: 400 });
  await db.prepare("DELETE FROM brand_account_names WHERE brand_user_id = ? AND acc_key = ?").run(ctx.brandUserId, acc);
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true, acc });
}
