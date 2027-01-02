import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { brandCached, dropBrandCache } from "@/lib/brandCache";
import { dailySummary } from "@/lib/dailySummary";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Summary tab: GET ?from=&to= every area + issues (lib/dailySummary.ts); POST {live_hours, new_videos} the brand's daily targets. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const from = q.get("from"), to = q.get("to");
  if (!isDate(from) || !isDate(to) || from > to) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  return brandCached(ctx.brandUserId, req, async () => NextResponse.json(await dailySummary(ctx.brandUserId, from, to, t)));
}

/** "" / null / 0 = no target. */
const target = (v: unknown, max: number): number | null | undefined => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 && x <= max ? x || null : undefined;
};

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const hours = target(b.live_hours, 2000), videos = target(b.new_videos, 10000);
  if (hours === undefined || videos === undefined) return NextResponse.json({ error: t("Sasaran tidak sah.") }, { status: 400 });
  await db
    .prepare(
      `INSERT INTO brand_summary_targets (brand_user_id, live_hours, new_videos) VALUES (?, ?, ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET live_hours = EXCLUDED.live_hours, new_videos = EXCLUDED.new_videos, updated_at = now()`
    )
    .run(ctx.brandUserId, hours, videos === null ? null : Math.round(videos));
  dropBrandCache(ctx.brandUserId);
  return NextResponse.json({ ok: true });
}
