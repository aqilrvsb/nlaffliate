import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { loadGmvAccounts, loadGmvControl } from "@/lib/adsControl";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Run Iklan GMV: accounts (balance, exclusive authorisation) + GMV Max campaigns with metrics + write gate.
 * ?accounts=1 → accounts only (the balance chip on LIVE Sekarang).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    const onlyAccounts = new URL(req.url).searchParams.get("accounts") === "1";
    const data = onlyAccounts ? await loadGmvAccounts(ctx.brandUserId) : await loadGmvControl(ctx.brandUserId);
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca kempen GMV Max.") }, { status: 500 });
  }
}
