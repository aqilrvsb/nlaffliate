import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runDueRules } from "@/lib/adsRuleEngine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Auto Rules scheduler (P2): pg_cron calls this on odd minutes, and only while an enabled rule is due
 * (ads_rules.next_run_at passed). Each due rule runs one check (lib/adsRuleEngine.ts) — Cadangan mode
 * makes proposals; Auto penuh writes only through lib/adsWrite.ts. Auth: `Authorization: Bearer <secret>`
 * (env CRON_SECRET or the `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const rules = await runDueRules(48_000);
  return NextResponse.json({ ok: true, rules });
}

export const GET = handle;
export const POST = handle;
