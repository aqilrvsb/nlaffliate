import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { drainWaOutbox, outboxCronFailed } from "@/lib/waOutbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Account WhatsApp outbox drain (lib/waOutbox.ts), every minute from Vercel Cron (vercel.json,
 * GET with Bearer CRON_SECRET). Sends the queued account messages through PeningBot: at most ~5 a
 * run, at most one to a new number, spaced 20–60 s, held kinds only 08:00–22:00 MYT, the daily
 * new-number cap and the daily total fuse; recovers rows stuck in 'sending' as failed (never
 * re-sent). Its own route on purpose: the LIVE group reports (cron live-wa-report) never wait on it.
 * Keeps under ~50 s; when nothing is due or stuck it is ONE query (which also writes the heartbeat).
 *
 * Watched like the live-wa-report cron: every call upserts cron_heartbeat (src 'outbox:vercel' /
 * 'outbox:pg_cron'); the watchdog (lib/watchdog.ts → outboxStallCheck, minutes 6, 16, 26… via
 * tiktok-sync) raises a red 'heal_fail' incident when messages wait ≥ 15 min while that heartbeat
 * is ≥ 5 min old, and a drain that throws raises one here (at most hourly) and answers 500.
 * Auth: `Authorization: Bearer <secret>` (env CRON_SECRET or the `cron_secret` setting).
 * The response carries row ids, kinds and outcomes only — never a number.
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const heartbeat = /vercel-cron/i.test(req.headers.get("user-agent") || "") ? "outbox:vercel" : "outbox:pg_cron";
  try {
    const out = await drainWaOutbox({ heartbeat });
    return NextResponse.json({ ok: true, ...out });
  } catch (e: any) {
    console.error("[wa] outbox cron failed:", String(e?.message || e).slice(0, 200));
    await outboxCronFailed(e);
    return NextResponse.json({ ok: false, error: "outbox drain failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
