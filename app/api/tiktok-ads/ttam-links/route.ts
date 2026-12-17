import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { setTtamLinks, ttamCandidates } from "@/lib/adsAccounts";
import { syncBrand } from "@/lib/tiktokSync";
import { flushApiCalls } from "@/lib/ttLimit";
import { adsWriteModeFor } from "@/lib/adsWrite";
import { serverT, serverText } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Sambungan → "Akaun iklan tanpa kedai (TTAM sahaja)". Brand logins and admins only.
 *   GET  → the ad accounts that match no TikTok Shop, with which ones are ticked.
 *   POST { advertiser_ids: string[] } → the ticked set (the rest is unticked). Newly ticked
 *        accounts are synced at once (TTAM report, 90 days, read only); unticked ones lose their
 *        TTAM rows. Each change is written to the ads audit log. Nothing is sent to TikTok.
 */
async function realConn(bid: number) {
  return db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(bid);
}

export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const conn = await realConn(ctx.brandUserId);
  if (!conn || conn.demo) return NextResponse.json({ accounts: [] }, { headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ accounts: await ttamCandidates(ctx.brandUserId) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const conn = await realConn(bid);
  if (!conn) return NextResponse.json({ error: t("Akaun iklan TikTok belum disambung.") }, { status: 409 });
  if (conn.demo) return NextResponse.json({ error: t("Akaun DEMO — tiada akaun iklan sebenar untuk disemak.") }, { status: 409 });
  const b = await req.json().catch(() => null);
  const ids = Array.isArray(b?.advertiser_ids) ? b.advertiser_ids.map(String).filter((x: string) => /^\d{5,30}$/.test(x)) : null;
  if (!ids || ids.length > 30) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });

  const before = (await ttamCandidates(bid)).filter((c) => c.linked).map((c) => c.advertiser_id);
  const r = await setTtamLinks(bid, ids);
  if (r.linked.length || r.unlinked.length) {
    const after = (await ttamCandidates(bid)).filter((c) => c.linked).map((c) => c.advertiser_id);
    await db
      .prepare(
        `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, action, before, after, mode, status)
         VALUES (?, ?, ?, ?, 'smart_plus', 'ttam_link', ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
      )
      .run(bid, me.id, me.name, ctx.viaAdmin ? "admin" : me.role, JSON.stringify({ linked: before }), JSON.stringify({ linked: after }), adsWriteModeFor(bid));
  }

  // First sync for the newly ticked accounts now (read only), so the TTAM tabs fill at once.
  let sync: { ok: boolean; note?: string } | null = null;
  if (r.linked.length) {
    const s = await syncBrand(bid, 40_000, "full", { force: true }).catch((e: any) => ({ ok: false, error: String(e?.message || e), skipped: false }));
    await flushApiCalls().catch(() => null);
    sync = "skipped" in s && s.skipped
      ? { ok: true, note: t("Kemas kini sedang berjalan — data TTAM akan muncul dalam beberapa minit.") }
      : s.ok ? { ok: true } : { ok: false, note: serverText((s as { error?: string }).error ?? null) || t("Kemas kini gagal.") };
  }
  return NextResponse.json({ ok: true, ...r, sync, accounts: await ttamCandidates(bid) }, { headers: { "Cache-Control": "no-store" } });
}
