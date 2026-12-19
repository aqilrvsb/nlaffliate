import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { BAL_LIMITS, checkBalances, listBalances, saveBalanceAlert, type BalMode } from "@/lib/adsBalance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;

/**
 * Sambungan → Amaran baki rendah (lib/adsBalance.ts). Brand (or admin viewing it) only.
 *   GET                                                     → every ad account: setting + last reading
 *   POST { op: "save", advertiser_id, enabled, mode, threshold } → the alert (DB only, nothing sent to TikTok)
 *   POST { op: "check" }                                    → read every balance now (read only; once a minute)
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    const r = await listBalances(ctx.brandUserId);
    return NextResponse.json({ ...r, rows: r.rows.map((x) => ({ ...x, last_error: serverText(x.last_error) })), limits: BAL_LIMITS },
      { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  try {
    if (b?.op === "save") {
      const adv = String(b?.advertiser_id ?? "");
      if (!ADV_RX.test(adv)) return NextResponse.json({ error: t("Pilih akaun iklan dahulu.") }, { status: 400 });
      await saveBalanceAlert(bid, me.id, adv, { enabled: !!b?.enabled, mode: (b?.mode === "days" ? "days" : "rm") as BalMode, threshold: Number(b?.threshold) });
      return NextResponse.json({ ok: true });
    }
    if (b?.op === "check") {
      const recent = await db
        .prepare("SELECT 1 AS x FROM ads_balance_alerts WHERE brand_user_id = ? AND checked_at > now() - interval '60 seconds' LIMIT 1")
        .get<{ x: number }>(bid);
      const r = recent ? null : await checkBalances(bid, { onlyEnabled: false, lane: "ui", budgetMs: 40_000 });
      return NextResponse.json({ ok: true, fresh: !!r, ...(r ?? {}) });
    }
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
