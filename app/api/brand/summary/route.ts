import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { isDate } from "@/lib/brandData";
import { brandCached, dropBrandCache } from "@/lib/brandCache";
import { dailySummary } from "@/lib/dailySummary";
import { serverT } from "@/lib/i18nServer";
import { AFF_TARGETS, KPI } from "@/lib/summaryKpis";
import { nowMYT, ymd } from "@/lib/tiktokAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Summary tab: GET ?from=&to= every area + issues (lib/dailySummary.ts); POST saves KPI targets and typed-in numbers. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const from = q.get("from"), to = q.get("to");
  if (!isDate(from) || !isDate(to) || from > to) return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
  return brandCached(ctx.brandUserId, req, async () => NextResponse.json(await dailySummary(ctx.brandUserId, from, to, t)));
}

/** POST {targets: {code: number|null}, manual: {code: number|null}}: null clears. Manual numbers are stored under today (MYT). */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => ({})), bid = ctx.brandUserId;
  const read = (o: unknown, allow: (code: string) => boolean): [string, number | null][] | null => {
    const out: [string, number | null][] = [];
    for (const [code, v] of Object.entries(o && typeof o === "object" ? o : {})) {
      const x = v === null || String(v).trim() === "" ? null : Number(v);
      if (!allow(code) || (x !== null && (!Number.isFinite(x) || x < 0 || x > 1e9 || (KPI.get(code)?.unit === "pct" && !KPI.get(code)?.lower && code !== "campaign_lift" && x > 100)))) return null;
      out.push([code, x]);
    }
    return out;
  };
  const targets = read(b.targets, (c) => KPI.has(c) || (AFF_TARGETS as readonly string[]).includes(c)), manual = read(b.manual, (c) => !!KPI.get(c)?.manual);
  if (!targets || !manual) return NextResponse.json({ error: t("Angka tidak sah. Peratus mesti 0 hingga 100.") }, { status: 400 });
  const today = ymd(nowMYT());
  for (const [code, v] of targets)
    if (v === null) await db.prepare("DELETE FROM brand_summary_kpis WHERE brand_user_id = ? AND code = ?").run(bid, code);
    else await db.prepare("INSERT INTO brand_summary_kpis (brand_user_id, code, target) VALUES (?, ?, ?) ON CONFLICT (brand_user_id, code) DO UPDATE SET target = EXCLUDED.target, updated_at = now()").run(bid, code, v);
  for (const [code, v] of manual)
    if (v === null) await db.prepare("DELETE FROM brand_summary_manual WHERE brand_user_id = ? AND code = ? AND day = ?::date").run(bid, code, today);
    else await db.prepare("INSERT INTO brand_summary_manual (brand_user_id, code, day, value) VALUES (?, ?, ?::date, ?) ON CONFLICT (brand_user_id, code, day) DO UPDATE SET value = EXCLUDED.value, updated_at = now()").run(bid, code, today, v);
  dropBrandCache(bid);
  return NextResponse.json({ ok: true });
}
