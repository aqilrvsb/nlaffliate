import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runPlatformUpdates } from "@/lib/platformUpdates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Daily watchlog of TikTok's official API changes (lib/platformUpdates.ts), 08:15 MYT from vercel.json.
 * Public pages only: no brand token, no TikTok API quota. Auth: `Authorization: Bearer <secret>`
 * (env CRON_SECRET or the `cron_secret` setting).
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter((s): s is string => !!s && s.length >= 16);
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  return NextResponse.json({ ok: true, results: await runPlatformUpdates() });
}

export const GET = handle;
export const POST = handle;
