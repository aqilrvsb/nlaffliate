import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runSpendRecon, reconWindow } from "@/lib/spendRecon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Spend check for one brand on demand (backfill / re-check): POST ?brand=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD.
 * Same secret as the sync cron. The daily run itself is in /api/cron/tiktok-sync?history=1.
 * At most 31 days per call (one TikTok report per ad account × campaign type per 30 days).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const url = new URL(req.url);
  const bid = Number(url.searchParams.get("brand"));
  const def = reconWindow();
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = day.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : def.from;
  const to = day.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : def.to;
  if (!Number.isInteger(bid) || bid <= 0) return NextResponse.json({ error: "brand?" }, { status: 400 });
  if (from > to || Date.parse(to) - Date.parse(from) > 31 * 86_400_000)
    return NextResponse.json({ error: "from..to: 1–31 hari" }, { status: 400 });
  const t0 = Date.now();
  const r = await runSpendRecon(bid, from, to, 52_000);
  return NextResponse.json({ ok: !r.error, ...r, from, to, ms: Date.now() - t0 });
}

export const POST = handle;
