import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runDueBalances } from "@/lib/adsBalance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Amaran baki rendah (lib/adsBalance.ts): pg_cron calls this on odd minutes, only while an alert is on and its
 * last reading is over 55 minutes old — so each account is read about once an hour. Read only (TikTok balances);
 * alerts go to the bell and the brand's webhook. Auth: `Authorization: Bearer <secret>` (env CRON_SECRET or the
 * `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const results = await runDueBalances(48_000);
  return NextResponse.json({ ok: true, results });
}

export const GET = handle;
export const POST = handle;
