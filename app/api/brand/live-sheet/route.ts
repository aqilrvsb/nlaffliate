import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { serverT } from "@/lib/i18nServer";
import { liveSheet } from "@/lib/liveSheet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Reporting Sheet per LIVE: ?from&to[&date=] — one day's LIVEs with their minute / cost / boost curves (lib/liveSheet.ts). READ only. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const from = q.get("from"), to = q.get("to"), date = q.get("date");
  if (!isDate(from) || !isDate(to)) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  return NextResponse.json(await liveSheet(ctx.brandUserId, from!, to!, isDate(date) ? date : null));
}
