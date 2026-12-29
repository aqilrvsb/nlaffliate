import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { autoAdsView, saveConfig, setEnabled } from "@/lib/autoAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Auto Ads of the brand: GET = switch, rules, log. POST { action: "save", config } | { action: "toggle", on }. Brand / admin only. */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const v = await autoAdsView(ctx.brandUserId);
  return NextResponse.json({ ...v, note: v.note ? serverText(v.note) : null, gate: { ...v.gate, reason: v.gate.reason ? serverText(v.gate.reason) : null } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (b?.action === "save") {
    try {
      return NextResponse.json({ config: await saveConfig(ctx.brandUserId, b.config) });
    } catch (e: any) {
      return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
    }
  }
  if (b?.action === "toggle" && typeof b.on === "boolean") {
    await setEnabled(ctx.brandUserId, b.on, { id: me.id, name: me.name });
    return NextResponse.json({ enabled: b.on });
  }
  return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
}
