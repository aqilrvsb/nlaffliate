import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { serverT, serverText } from "@/lib/i18nServer";
import { liveSheet, saveVboost, type VboostEdit } from "@/lib/liveSheet";
import { getRealSession } from "@/lib/session";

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

/** V.Boost typed by hand: { edits: [{ live, room, minute, budget | null }] }. Our own record only, nothing goes to TikTok. */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const id = (x: unknown): x is string => typeof x === "string" && /^[\w-]{1,60}$/.test(x);
  const ok = (e: any) =>
    id(e?.live) && (e.room === null || id(e.room)) && Number.isInteger(e.minute) && e.minute >= 0 && e.minute < 2880 && e.minute % 15 === 0
    && (e.budget === null || (typeof e.budget === "number" && e.budget >= 0 && e.budget <= 1_000_000));
  if (!Array.isArray(b?.edits) || !b.edits.length || b.edits.length > 500 || !b.edits.every(ok))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  // The same slot twice in one save would clash: the last one counts.
  const edits = new Map<string, VboostEdit>(b.edits.map((e: VboostEdit) => [`${e.room ?? e.live}|${e.minute}`, { live: e.live, room: e.room, minute: e.minute, budget: e.budget == null ? null : Math.round(e.budget * 100) / 100 }]));
  try {
    await saveVboost(ctx.brandUserId, [...edits.values()], me.id);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("[live-sheet vboost]", String(e?.message || e).slice(0, 160));
    return NextResponse.json({ error: /^LIVE tidak dijumpai/.test(String(e?.message)) ? serverText(e.message) : t("Tidak dapat menyimpan. Cuba lagi.") }, { status: 400 });
  }
}
