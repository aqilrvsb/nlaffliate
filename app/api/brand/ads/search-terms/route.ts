import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";
import { searchError, searchTerms } from "@/lib/adsSearchTerms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** TTAM → Kata Carian (lib/adsSearchTerms.ts). READ only. GET ?days=7|30&advertiser_id[&fresh=1] */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const u = new URL(req.url);
  try {
    const r = await searchTerms(ctx.brandUserId, u.searchParams.get("advertiser_id") ?? "", u.searchParams.get("days"), u.searchParams.get("fresh") === "1");
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    const tt = searchError(e);
    if (tt) {
      console.error("[search-terms]", e.code, String(e.message).slice(0, 200));
      return NextResponse.json({ error: serverText(tt) }, { status: 502 });
    }
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
