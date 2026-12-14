import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { HOME_CURRENCY, getRates, isCurrency } from "@/lib/fx";
import { applyRate } from "@/lib/tiktokSync";
import { serverT } from "@/lib/i18nServer";
import { dropBrandCache } from "@/lib/brandCache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Profile → Currency Convert: the brand's FIXED rates ("1 MYR = 3,700 IDR"),
 * one per currency, used for ad accounts that bill in that currency. The
 * brand edits them; an admin does too while acting as the brand. Saving
 * re-derives every converted RM figure from the stored raw values at once.
 */
async function payload(bid: number) {
  const rates = await getRates(bid);
  const used = await db
    .prepare(
      `SELECT currency, COUNT(DISTINCT advertiser_id)::int AS accounts,
              bool_or(link_status = 'linked') AS linked, bool_or(link_status = 'no_rate') AS waiting
         FROM tiktok_ads_links
        WHERE brand_user_id = ? AND currency IS NOT NULL AND currency <> ? AND link_status IN ('linked', 'no_rate')
        GROUP BY currency ORDER BY currency`
    )
    .all<{ currency: string; accounts: number; linked: boolean; waiting: boolean }>(bid, HOME_CURRENCY);
  return { home: HOME_CURRENCY, rates, used };
}

export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json({ ok: true, brand: ctx.name, staff_id: ctx.staff_id, ...(await payload(ctx.brandUserId)) });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const currency = String(body.currency ?? "").trim().toUpperCase();
  const perMyr = Number(body.per_myr);
  if (!isCurrency(currency) || currency === HOME_CURRENCY)
    return NextResponse.json({ error: t("Kod mata wang tidak sah (3 huruf, cth. IDR).") }, { status: 400 });
  if (!Number.isFinite(perMyr) || perMyr <= 0 || perMyr > 1e9)
    return NextResponse.json({ error: t("Kadar mesti nombor lebih daripada 0.") }, { status: 400 });
  await db
    .prepare(
      `INSERT INTO brand_fx_rates (brand_user_id, currency, per_myr, updated_at) VALUES (?, ?, ?, now())
       ON CONFLICT (brand_user_id, currency) DO UPDATE SET per_myr = EXCLUDED.per_myr, updated_at = now()`
    )
    .run(ctx.brandUserId, currency, perMyr);
  await applyRate(ctx.brandUserId, currency, perMyr);
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true, ...(await payload(ctx.brandUserId)) });
}

export async function DELETE(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const currency = String(new URL(req.url).searchParams.get("currency") ?? "").toUpperCase();
  if (!isCurrency(currency)) return NextResponse.json({ error: t("Kod mata wang tidak sah (3 huruf, cth. IDR).") }, { status: 400 });
  // Kept as NULL (not deleted) so a default rate never re-appears by itself.
  await db
    .prepare("UPDATE brand_fx_rates SET per_myr = NULL, updated_at = now() WHERE brand_user_id = ? AND currency = ?")
    .run(ctx.brandUserId, currency);
  await applyRate(ctx.brandUserId, currency, null);
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true, ...(await payload(ctx.brandUserId)) });
}
