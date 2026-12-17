import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { adsWriteModeFor, brandAdsControl, killSwitchOn, scopeOk, type Platform } from "@/lib/adsWrite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Sambungan → "Kawalan iklan": the brand's own switches for ads writes, one per platform
 * (GMV Max → Run Iklan GMV, TTAM → Run Iklan TTAM). Both default OFF. Brand logins and admins
 * only — a marketer never sees or changes them. Each flip is written to the ads audit log.
 */
async function state(bid: number) {
  const c = await brandAdsControl(bid);
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(bid);
  // Same scope answer the write gate uses (cached 30 min). No connection → nothing to check.
  const gmv = conn ? await scopeOk(bid, "gmv_max") : null;
  const smart = conn ? await scopeOk(bid, "smart_plus") : null;
  return {
    gmv_enabled: c.gmv_enabled, smart_enabled: c.smart_enabled,
    mode: adsWriteModeFor(bid), kill: await killSwitchOn(),
    connected: !!conn, demo: !!conn?.demo,
    scope: { gmv_max: gmv?.ok ?? false, smart_plus: smart?.ok ?? false },
    // Why a switch is locked: nothing linked yet (no_account) vs the token's scope (scope).
    lock: {
      gmv_max: gmv?.ok ? null : gmv?.noAccount ? "no_account" : "scope",
      smart_plus: smart?.ok ? null : smart?.noAccount ? "no_account" : "scope",
    },
  };
}

export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json(await state(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
}

/** Body: { platform: "gmv_max" | "smart_plus", enabled: boolean }. */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const platform = b?.platform as Platform;
  if ((platform !== "gmv_max" && platform !== "smart_plus") || typeof b?.enabled !== "boolean")
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;
  const before = await brandAdsControl(bid);
  const was = platform === "gmv_max" ? before.gmv_enabled : before.smart_enabled;
  const col = platform === "gmv_max" ? "gmv_enabled" : "smart_enabled";
  await db
    .prepare(
      `INSERT INTO brand_ads_control (brand_user_id, ${col}, updated_at, updated_by) VALUES (?, ?, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET ${col} = EXCLUDED.${col}, updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(bid, b.enabled, me.id);
  // The switch itself is part of the audit trail (per platform).
  await db
    .prepare(
      `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, action, before, after, mode, status)
       VALUES (?, ?, ?, ?, ?, 'control_toggle', ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
    )
    .run(bid, me.id, me.name, ctx.viaAdmin ? "admin" : me.role, platform,
      JSON.stringify({ enabled: was }), JSON.stringify({ enabled: b.enabled }), adsWriteModeFor(bid));
  return NextResponse.json(await state(bid), { headers: { "Cache-Control": "no-store" } });
}
