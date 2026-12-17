import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { loadSmartCreatives, smartAdPreview } from "@/lib/adsSmartCreative";
import { loadManualCreatives, manualAdPreview } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Run Iklan TTAM creatives (read only).
 * GET  ?advertiser_id=…&campaign_id=…  → playable videos, images, identity names, form names, per-creative metrics.
 * POST { advertiser_id, ad_id }        → TikTok's official preview link of one ad (asked for on click).
 * ctype=MANUAL (query / body) → a regular (Manual) campaign / ad.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const adv = url.searchParams.get("advertiser_id") ?? "";
  const cid = url.searchParams.get("campaign_id") ?? "";
  if (!adv || !cid) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    const d = url.searchParams.get("ctype") === "MANUAL" ? await loadManualCreatives(ctx.brandUserId, adv, cid)
      : await loadSmartCreatives(ctx.brandUserId, adv, cid);
    if (!d) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
    return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca kreatif iklan TTAM.") }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = typeof b?.advertiser_id === "string" ? b.advertiser_id : "";
  const ad = typeof b?.ad_id === "string" ? b.ad_id : "";
  if (!/^[\w-]{1,40}$/.test(adv) || !/^[\w-]{1,60}$/.test(ad)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    const d = b?.ctype === "MANUAL" ? await manualAdPreview(ctx.brandUserId, adv, ad) : await smartAdPreview(ctx.brandUserId, adv, ad);
    if (!d) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 404 });
    return NextResponse.json({ link: d.link, note: d.note ? t(d.note) : null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("TikTok tidak dapat menyediakan pratonton sekarang. Cuba lagi sebentar.") }, { status: 502 });
  }
}
