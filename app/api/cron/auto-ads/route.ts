import { NextResponse } from "next/server";
import { getSetting } from "@/lib/settings";
import { runAutoAds } from "@/lib/autoAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Auto Ads bot, every minute (vercel.json). Nothing to do = one small query. Auth: `Authorization: Bearer <cron secret>`. */
export async function GET(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter((s): s is string => !!s && s.length >= 16);
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  return NextResponse.json({ ok: true, ...(await runAutoAds(42_000)) });
}
