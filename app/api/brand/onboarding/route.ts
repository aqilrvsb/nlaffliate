import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { onboardingStatus } from "@/lib/onboarding";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** "Mula di sini" checklist of the signed-in brand — the same steps Admin → List Brand shows. */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    const o = (await onboardingStatus([ctx.brandUserId])).get(ctx.brandUserId) ?? null;
    return NextResponse.json({ onboarding: o }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // The card just hides on failure — it must never block the dashboard.
    return NextResponse.json({ onboarding: null, error: t("Tidak dapat membaca status sync.") }, { status: 200 });
  }
}
