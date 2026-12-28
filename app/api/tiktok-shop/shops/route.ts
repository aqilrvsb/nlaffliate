import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { restartShopHistory, syncShop } from "@/lib/tiktokShopSync";
import { relinkAfterShop } from "@/lib/tiktokSync";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET: authorised shops for the picker. POST {shop_id}: use that shop (one at a time). */
export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: serverT()("Brand sahaja.") }, { status: 403 });
  const shops = await db
    .prepare(
      `SELECT shop_id, shop_name, region, seller_type, shop_code, selected
         FROM tiktok_shop_shops WHERE brand_user_id = ? ORDER BY selected DESC, shop_name`
    )
    .all(ctx.brandUserId);
  return NextResponse.json({ shops });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const shopId = String(body.shop_id ?? "");
  const hit = await db
    .prepare("SELECT selected FROM tiktok_shop_shops WHERE brand_user_id = ? AND shop_id = ?")
    .get<{ selected: boolean }>(ctx.brandUserId, shopId);
  if (!hit) return NextResponse.json({ error: t("Kedai tidak sah.") }, { status: 400 });
  if (hit.selected) return NextResponse.json({ ok: true });

  await db.prepare("UPDATE tiktok_shop_shops SET selected = (shop_id = ?) WHERE brand_user_id = ?").run(shopId, ctx.brandUserId);
  await restartShopHistory(ctx.brandUserId);
  // Another shop = other ad accounts match: re-match them at once.
  await relinkAfterShop(ctx.brandUserId, 10_000);
  await syncShop(ctx.brandUserId, 40_000).catch(() => null);
  return NextResponse.json({ ok: true });
}
