import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { syncProgress } from "@/lib/syncProgress";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/** First-sync progress of the signed-in brand (Sambungan bars + the "sedang tarik sejarah" banner). */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    return NextResponse.json(await syncProgress(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ running: false, sources: [], error: t("Tidak dapat membaca status sync.") }, { status: 200 });
  }
}
