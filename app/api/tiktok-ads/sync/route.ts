import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { syncBrand } from "@/lib/tiktokSync";
import { flushApiCalls } from "@/lib/ttLimit";
import { serverT, serverText } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** "Segerak sekarang" — sync every ticked ad account of this brand now (idle ones too). */
export async function POST() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const r = await syncBrand(ctx.brandUserId, 45_000, "full", { force: true });
  await flushApiCalls();
  if (r.skipped)
    return NextResponse.json({ ok: true, note: t("Segerak sedang berjalan atau belum bersambung.") });
  if (!r.ok) return NextResponse.json({ error: serverText(r.error) || t("Segerak gagal.") }, { status: 502 });
  return NextResponse.json({ ok: true, rooms: r.rooms });
}
