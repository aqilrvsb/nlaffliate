import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { loadGmvAccounts, loadGmvControl } from "@/lib/adsControl";
import { serverT } from "@/lib/i18nServer";
import { getMargin } from "@/lib/marginStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Run Iklan GMV: accounts (balance, exclusive authorisation) + GMV Max campaigns with metrics + write gate.
 * ?accounts=1 → accounts only (the balance chip on LIVE Sekarang).
 * ?quick=1    → database + last cached TikTok reads only (no TikTok call) — the page paints from it while the full load runs.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    const sp = new URL(req.url).searchParams;
    const onlyAccounts = sp.get("accounts") === "1";
    // ?quick=1: no TikTok calls (instant first paint); the page loads the full one alongside.
    const data = onlyAccounts ? await loadGmvAccounts(ctx.brandUserId) : await loadGmvControl(ctx.brandUserId, { quick: sp.get("quick") === "1" });
    // The margin reveals product cost: the brand (or an admin acting as it) only, never a granted marketer.
    if (!onlyAccounts) (data as { margin?: unknown }).margin = ctx.viaMarketer ? null : await getMargin(ctx.brandUserId);
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca kempen GMV Max.") }, { status: 500 });
  }
}
