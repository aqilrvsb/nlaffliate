import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { decryptToken, tiktokConfigured } from "@/lib/tiktokAds";
import { refreshAdAccounts } from "@/lib/adsAccounts";
import { restartHistory } from "@/lib/tiktokSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * "Semak semula akaun iklan": re-list the ad accounts + GMV Max stores the
 * stored token can see (no new OAuth), keeping existing ticks, and return
 * TikTok's actual answer.
 */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(ctx.brandUserId);
  if (!conn) return NextResponse.json({ error: "Akaun iklan TikTok belum disambung." }, { status: 409 });
  if (conn.demo) return NextResponse.json({ error: "Akaun DEMO — tiada akaun iklan sebenar untuk disemak." }, { status: 409 });
  if (!tiktokConfigured()) return NextResponse.json({ error: "App TikTok belum dikonfigurasi di server." }, { status: 503 });
  if (!conn.access_token_enc) return NextResponse.json({ error: "Tiada token — sila sambung semula." }, { status: 409 });

  const r = await refreshAdAccounts(ctx.brandUserId, decryptToken(conn.access_token_enc));
  if (r.autoSelected) await restartHistory(ctx.brandUserId);
  if (r.error && r.advertisers === 0) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({
    ok: true, ...r,
    note: r.advertisers === 0
      ? "TikTok: tiada akaun iklan untuk akaun ini."
      : `${r.advertisers} akaun iklan · ${r.stores} kedai GMV Max`,
  });
}
