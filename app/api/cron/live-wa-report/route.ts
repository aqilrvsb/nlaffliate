import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { runLiveWaReports } from "@/lib/liveWaReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called every minute by TWO independent triggers: Supabase pg_cron + pg_net (both cron jobs, even
 * and odd minutes) and Vercel Cron (vercel.json, GET with Bearer CRON_SECRET), so neither a failed
 * pg_cron tick ("job startup timeout") nor a busy database decides alone. A report time is claimed in the DB,
 * so two calls never send twice, and a missed report still goes out up to 29 min late. It does nothing unless a config is on and a
 * listed account is LIVE; a report goes out every 30 min of the majority's LIVE (lib/liveWaReport).
 * Auth: `Authorization: Bearer <secret>` (env CRON_SECRET or the `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  // Which trigger is alive (admin / QA): one tiny upsert per call, never fails the run.
  const src = /vercel-cron/i.test(req.headers.get("user-agent") || "") ? "wa:vercel" : "wa:pg_cron";
  await db
    .prepare("INSERT INTO cron_heartbeat (src, at, n) VALUES (?, now(), 1) ON CONFLICT (src) DO UPDATE SET at = now(), n = cron_heartbeat.n + 1")
    .run(src)
    .catch(() => null);
  const results = await runLiveWaReports();
  return NextResponse.json({ ok: true, results });
}

export const GET = handle;
export const POST = handle;
