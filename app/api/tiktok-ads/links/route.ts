import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { purgePair, restartHistory, syncBrand } from "@/lib/tiktokSync";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The Sambungan picker: tick / untick one authorised (ad account, GMV Max
 * store) pair. Sync loops over every ticked pair. Unticking also removes the
 * rows already synced from that pair, so totals never include it.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const advertiserId = String(body.advertiser_id ?? "");
  const storeId = String(body.store_id ?? "");
  const selected = Boolean(body.selected);
  if (!advertiserId) return NextResponse.json({ error: t("Akaun iklan tidak sah.") }, { status: 400 });

  const link = await db
    .prepare(
      `SELECT gmv_max_available FROM tiktok_ads_links
        WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?`
    )
    .get<{ gmv_max_available: boolean }>(ctx.brandUserId, advertiserId, storeId);
  if (!link) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai.") }, { status: 404 });
  if (selected && (!storeId || !link.gmv_max_available))
    return NextResponse.json({ error: t("Kedai ini tiada GMV Max — tidak boleh dipilih.") }, { status: 400 });

  await db
    .prepare(
      `UPDATE tiktok_ads_links SET selected = ?
        WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?`
    )
    .run(selected, ctx.brandUserId, advertiserId, storeId);
  if (!selected) await purgePair(ctx.brandUserId, advertiserId, storeId);
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(ctx.brandUserId);
  if (conn?.demo) {
    // Demo: rebuild every demo table for the new selection right away.
    await db.prepare("UPDATE tiktok_ads_connections SET last_week_sync_at = NULL WHERE brand_user_id = ?").run(ctx.brandUserId);
    await syncBrand(ctx.brandUserId).catch(() => null);
  } else if (selected) {
    // A newly ticked pair needs its own 90-day history.
    await restartHistory(ctx.brandUserId);
  }
  return NextResponse.json({ ok: true });
}
