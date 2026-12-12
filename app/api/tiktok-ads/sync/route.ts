import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { syncBrand } from "@/lib/tiktokSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** "Segerak sekarang" — sync this brand's ticked ad accounts now. */
export async function POST() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const r = await syncBrand(ctx.brandUserId);
  if (r.skipped)
    return NextResponse.json({ ok: true, note: "Segerak sedang berjalan atau belum bersambung." });
  if (!r.ok) return NextResponse.json({ error: r.error || "Segerak gagal." }, { status: 502 });
  return NextResponse.json({ ok: true, rooms: r.rooms });
}
