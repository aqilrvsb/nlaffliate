import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runOpenJobs } from "@/lib/adsBatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Background worker for IKLAN tasks (Batch Create, bulk edits, Copy & Rebuild, undo): Supabase pg_cron + pg_net
 * call this every minute, but only while a task is open. It continues tasks a person confirmed — one item at a
 * time, each through lib/adsWrite.ts (gate, kill switch, limiter, audit) — so closing the page doesn't stop them.
 * It never starts anything new. Auth: `Authorization: Bearer <secret>` (env CRON_SECRET or the `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const jobs = await runOpenJobs(40_000);
  return NextResponse.json({ ok: true, jobs });
}

export const GET = handle;
export const POST = handle;
