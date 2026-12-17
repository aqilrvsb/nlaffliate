import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { loadSubs } from "@/lib/adsReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;

/**
 * GMV Max → Laporan → Tetapan Langganan (lib/adsReport.ts).
 * GET: brand, admin and granted marketers (read only). POST: brand and admin only.
 *   { op: "auto", on }                 auto-subscribe ad accounts that GMV Max Auto Rules bind (P2)
 *   { op: "add", advertiser_id }       subscribe one of the brand's own ad accounts by hand
 *   { op: "enable", advertiser_id, on } switch a subscription on/off (only this report changes)
 *   { op: "clean" }                    remove subscriptions whose ad account is not linked/synced
 * Settings of this page only — nothing is sent to TikTok, sync is unchanged.
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const s = await loadSubs(ctx.brandUserId);
  return NextResponse.json({ ...s, can_edit: !ctx.viaMarketer }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => ({} as any));
  const op = String(b?.op ?? "");
  const adv = String(b?.advertiser_id ?? "");

  if (op === "auto") {
    if (typeof b.on !== "boolean") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    await db
      .prepare(
        `INSERT INTO ads_report_prefs (brand_user_id, auto_subscribe, updated_at) VALUES (?, ?, now())
         ON CONFLICT (brand_user_id) DO UPDATE SET auto_subscribe = EXCLUDED.auto_subscribe, updated_at = now()`
      )
      .run(bid, b.on);
  } else if (op === "add" || op === "enable") {
    if (!ADV_RX.test(adv)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    // Only the brand's own ad accounts (those its TikTok login authorised).
    const own = await db.prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? LIMIT 1").get(bid, adv);
    const cur = await loadSubs(bid);
    const item = cur.items.find((i) => i.advertiser_id === adv);
    if (op === "add") {
      if (!own) return NextResponse.json({ error: t("Akaun iklan ini bukan milik brand ini.") }, { status: 403 });
      if (item) return NextResponse.json({ error: t("Akaun iklan ini sudah dilanggan.") }, { status: 400 });
      await db
        .prepare(
          `INSERT INTO ads_report_subs (brand_user_id, advertiser_id, source, enabled) VALUES (?, ?, 'manual', true)
           ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET enabled = true, updated_at = now()`
        )
        .run(bid, adv);
    } else {
      if (typeof b.on !== "boolean") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
      if (!item) return NextResponse.json({ error: t("Langganan tidak dijumpai.") }, { status: 404 });
      await db
        .prepare(
          `INSERT INTO ads_report_subs (brand_user_id, advertiser_id, source, enabled) VALUES (?, ?, ?, ?)
           ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`
        )
        .run(bid, adv, item.source, b.on);
    }
  } else if (op === "clean") {
    const cur = await loadSubs(bid);
    const bad = cur.items.filter((i) => !i.valid).map((i) => i.advertiser_id);
    if (bad.length)
      await db
        .prepare("DELETE FROM ads_report_subs WHERE brand_user_id = ? AND advertiser_id = ANY(string_to_array(?, ','))")
        .run(bid, bad.join(","));
    const s = await loadSubs(bid);
    return NextResponse.json({ ...s, can_edit: true, removed: bad.length });
  } else {
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  }
  const s = await loadSubs(bid);
  return NextResponse.json({ ...s, can_edit: true });
}
