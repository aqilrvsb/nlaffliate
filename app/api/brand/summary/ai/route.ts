import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { serverLang, serverT } from "@/lib/i18nServer";
import { SummaryAiError, lastSummaryAi, runSummaryAi } from "@/lib/summaryAi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const range = (from: unknown, to: unknown) => (isDate(from as string) && isDate(to as string) && String(from) <= String(to) ? { from: String(from), to: String(to) } : null);

/** GET ?from=&to= the saved AI analysis for the range (or null); POST {from, to} thinks again (lib/summaryAi.ts). */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams, r = range(q.get("from"), q.get("to"));
  if (!r) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  return NextResponse.json({ ai: (await lastSummaryAi(ctx.brandUserId, r.from, r.to, serverLang())) ?? null }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => ({})), r = range(b.from, b.to);
  if (!r) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  try {
    return NextResponse.json({ ai: await runSummaryAi(ctx.brandUserId, String(b.brand ?? "").slice(0, 80), r.from, r.to, serverLang(), t) });
  } catch (e: any) {
    if (e instanceof SummaryAiError) return NextResponse.json({ error: t(e.message) }, { status: 409 });
    throw e;
  }
}
