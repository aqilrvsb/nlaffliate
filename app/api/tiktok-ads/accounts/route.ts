import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { decryptToken, tiktokConfigured } from "@/lib/tiktokAds";
import { relinkAdAccounts } from "@/lib/tiktokSync";
import { serverT, serverText } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * "Semak semula akaun iklan": re-list the ad accounts + GMV Max stores the
 * stored token can see (no new OAuth), keeping existing ticks, and return
 * TikTok's actual answer.
 */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(ctx.brandUserId);
  if (!conn) return NextResponse.json({ error: t("Akaun iklan TikTok belum disambung.") }, { status: 409 });
  if (conn.demo) return NextResponse.json({ error: t("Akaun DEMO — tiada akaun iklan sebenar untuk disemak.") }, { status: 409 });
  if (!tiktokConfigured()) return NextResponse.json({ error: t("App TikTok belum dikonfigurasi di server.") }, { status: 503 });
  if (!conn.access_token_enc) return NextResponse.json({ error: t("Tiada token — sila sambung semula.") }, { status: 409 });

  const r = await relinkAdAccounts(ctx.brandUserId, decryptToken(conn.access_token_enc));
  if (r.error && r.advertisers === 0) return NextResponse.json({ error: serverText(r.error) }, { status: 502 });
  return NextResponse.json({
    ok: true, ...r,
    note: r.advertisers === 0
      ? t("TikTok: tiada akaun iklan untuk akaun ini.")
      : `${t(r.advertisers === 1 ? "1 akaun iklan" : "{n} akaun iklan", { n: r.advertisers })} · ${t(r.stores === 1 ? "1 kedai GMV Max" : "{n} kedai GMV Max", { n: r.stores })} · ${
          r.shops ? t("{n} dipadankan dengan kedai anda", { n: r.linked }) : t("Sambung TikTok Shop dahulu supaya kami boleh cari akaun iklan anda.")}`,
  });
}
