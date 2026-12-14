import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runLiveWaReports } from "@/lib/liveWaReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Supabase pg_cron + pg_net call this every 2 minutes (even minutes; the LIVE pull runs on odd
 * minutes, so the numbers are at most ~2 min old). It does nothing unless a config is on and a
 * listed account is LIVE; a report goes out every 30 min of the majority's LIVE (lib/liveWaReport).
 * Auth: `Authorization: Bearer <secret>` (env CRON_SECRET or the `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const results = await runLiveWaReports();
  return NextResponse.json({ ok: true, results });
}

export const GET = handle;
export const POST = handle;
