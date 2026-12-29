import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { autoAdsView, setAccounts } from "@/lib/autoAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Auto Ads per account: GET = every account's switch and rule, log. POST { accounts: [name], on?, profile? }. Brand / admin only. */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const v = await autoAdsView(ctx.brandUserId);
  return NextResponse.json({ ...v, gate: { ...v.gate, reason: v.gate.reason ? serverText(v.gate.reason) : null } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (!Array.isArray(b?.accounts) || b.accounts.some((x: unknown) => typeof x !== "string") || (b.on != null && typeof b.on !== "boolean"))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  try {
    await setAccounts(ctx.brandUserId, b.accounts, { on: b.on, profile: b.profile }, { id: me.id, name: me.name });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
