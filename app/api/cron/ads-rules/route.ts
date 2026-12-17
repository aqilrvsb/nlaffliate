import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runDueRules } from "@/lib/adsRuleEngine";
import { hasDueTtRules, runDueTtRules } from "@/lib/ttRuleEngine";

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
  // GMV Max rules, then Iklan TTAM rules (lib/ttRuleEngine.ts) in the time left.
  const t0 = Date.now();
  const tt = await hasDueTtRules().catch(() => false);
  const rules = await runDueRules(tt ? 30_000 : 48_000);
  const ads = tt ? await runDueTtRules(Math.max(15_000, 48_000 - (Date.now() - t0))) : [];
  return NextResponse.json({ ok: true, rules, ads });
}

export const GET = handle;
export const POST = handle;
