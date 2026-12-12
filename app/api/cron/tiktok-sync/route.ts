import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { syncBrand } from "@/lib/tiktokSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every ~10 minutes (Supabase pg_cron + pg_net → this URL): sync every
 * connected brand, oldest first, inside a time budget so one slow TikTok call
 * can never run past the function limit. Auth: `Authorization: Bearer <secret>`
 * where the secret is env CRON_SECRET or the `cron_secret` setting.
 */
async function handle(req: Request) {
  const auth = req.headers.get("authorization") || "";
  const given = auth.replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter(
    (s): s is string => !!s && s.length >= 16
  );
  if (!given || !expected.includes(given))
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const started = Date.now();
  const due = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_ads_connections
        WHERE last_sync_at IS NULL OR last_sync_at < now() - interval '8 minutes'
        ORDER BY last_sync_at NULLS FIRST LIMIT 25`
    )
    .all<{ brand_user_id: number }>();

  const results: { brand: number; ok: boolean; rooms: number; error?: string }[] = [];
  for (const d of due) {
    const remaining = 48_000 - (Date.now() - started);
    if (remaining < 12_000) break; // leave room for the next run
    const r = await syncBrand(Number(d.brand_user_id), Math.min(40_000, remaining - 4_000));
    if (!r.skipped) results.push({ brand: Number(d.brand_user_id), ok: r.ok, rooms: r.rooms, error: r.error });
  }
  return NextResponse.json({ ok: true, synced: results.length, results });
}

export const GET = handle;
export const POST = handle;
