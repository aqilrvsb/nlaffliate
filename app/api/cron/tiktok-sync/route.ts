import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { syncBrand } from "@/lib/tiktokSync";
import { syncShop } from "@/lib/tiktokShopSync";
import { brandsOnAir, pullLiveNow } from "@/lib/livePull";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every ~10 minutes (Supabase pg_cron + pg_net → this URL): sync every
 * connected brand, oldest first, inside a time budget so one slow TikTok call
 * can never run past the function limit. TikTok Shop (Phase 2) connections
 * share the run, also every ~10 min each (today's real-time LIVE total every
 * run; the T+1 daily lists every 3 h; one 7-day history chunk per run while
 * back-filling), with ~16 s kept aside so ad syncs can't starve the shop sync.
 * Revoked shops (seller deauthorised) are skipped. Auth: `Authorization: Bearer <secret>`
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

  // ?live=1 (pg_cron every 2 min): only brands with a LIVE on air → today's LIVEs (throttled per brand).
  if (new URL(req.url).searchParams.get("live") === "1") {
    const t0 = Date.now();
    const out: { brand: number; pulled: boolean; changed: boolean }[] = [];
    for (const bid of await brandsOnAir()) {
      if (48_000 - (Date.now() - t0) < 14_000) break;
      const r = await pullLiveNow(bid, 20_000).catch(() => null);
      if (r) out.push({ brand: bid, pulled: r.pulled, changed: r.changed });
    }
    return NextResponse.json({ ok: true, live: out });
  }

  // ?history=1 (pg_cron every 10 min, at :X4): creative status not yet checked today, then the
  // 90-day GMV Max backfill with the rest of the budget. Every real connection (backfill first).
  if (new URL(req.url).searchParams.get("history") === "1") {
    const t0 = Date.now();
    const todo = await db
      .prepare(
        `SELECT brand_user_id FROM tiktok_ads_connections
          WHERE NOT demo AND access_token_enc IS NOT NULL
          ORDER BY history_status IN ('pending', 'running') DESC, brand_user_id`
      )
      .all<{ brand_user_id: number }>();
    const out: { brand: number; ok: boolean; skipped?: boolean; error?: string }[] = [];
    for (const d of todo) {
      const remaining = 50_000 - (Date.now() - t0);
      if (remaining < 15_000) break;
      const r = await syncBrand(Number(d.brand_user_id), Math.min(44_000, remaining - 4_000), "history");
      out.push({ brand: Number(d.brand_user_id), ok: r.ok, skipped: r.skipped, error: r.error });
    }
    return NextResponse.json({ ok: true, history: out });
  }

  const started = Date.now();
  const shopDue = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_shop_connections
        WHERE (sync_lock_until IS NULL OR sync_lock_until < now())
          AND (demo OR access_token_enc IS NOT NULL)
          AND (last_sync_at IS NULL OR last_sync_at < now() - interval '8 minutes')
        ORDER BY last_sync_at NULLS FIRST LIMIT 10`
    )
    .all<{ brand_user_id: number }>();
  const reserve = shopDue.length ? 16_000 : 0;
  const due = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_ads_connections
        WHERE last_sync_at IS NULL OR last_sync_at < now() - interval '8 minutes'
        ORDER BY demo, last_sync_at NULLS FIRST LIMIT 25`
    )
    .all<{ brand_user_id: number }>();

  const results: { brand: number; ok: boolean; rooms: number; error?: string }[] = [];
  const busy: number[] = [];
  for (const d of due) {
    const remaining = 48_000 - reserve - (Date.now() - started);
    if (remaining < 12_000) break; // leave room for the next run
    const r = await syncBrand(Number(d.brand_user_id), Math.min(40_000, remaining - 4_000));
    if (!r.skipped) results.push({ brand: Number(d.brand_user_id), ok: r.ok, rooms: r.rooms, error: r.error });
    else busy.push(Number(d.brand_user_id));
  }
  // Locked = usually a LIVE pull (a few seconds): wait for it once rather than skip the full sync for 10 min.
  for (const bid of busy) {
    while (48_000 - reserve - (Date.now() - started) >= 16_000) {
      await new Promise((r) => setTimeout(r, 2_000));
      const remaining = 48_000 - reserve - (Date.now() - started);
      const r = await syncBrand(bid, Math.min(40_000, remaining - 4_000));
      if (!r.skipped) { results.push({ brand: bid, ok: r.ok, rooms: r.rooms, error: r.error }); break; }
    }
  }
  const shops: { brand: number; ok: boolean; error?: string }[] = [];
  for (const d of shopDue) {
    const remaining = 48_000 - (Date.now() - started);
    if (remaining < 10_000) break;
    const r = await syncShop(Number(d.brand_user_id), Math.min(30_000, remaining - 4_000));
    if (!r.skipped) shops.push({ brand: Number(d.brand_user_id), ok: r.ok, error: r.error });
  }
  return NextResponse.json({ ok: true, synced: results.length, results, shops });
}

export const GET = handle;
export const POST = handle;
