import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { adsWriteMode, brandAdsControl, killSwitchOn } from "@/lib/adsWrite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Profile → "Benarkan kawalan iklan": the brand's own switch for ads writes (default OFF). */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json({ ...(await brandAdsControl(ctx.brandUserId)), mode: adsWriteMode(), kill: await killSwitchOn() });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (typeof b?.enabled !== "boolean") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  await db
    .prepare(
      `INSERT INTO brand_ads_control (brand_user_id, enabled, updated_at, updated_by) VALUES (?, ?, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(ctx.brandUserId, b.enabled, me.id);
  // The switch itself is part of the audit trail.
  await db
    .prepare(
      `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, action, before, after, mode, status)
       VALUES (?, ?, ?, ?, 'gmv_max', 'control_toggle', ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
    )
    .run(ctx.brandUserId, me.id, me.name, ctx.viaAdmin ? "admin" : me.role,
      JSON.stringify({ enabled: !b.enabled }), JSON.stringify({ enabled: b.enabled }), adsWriteMode());
  return NextResponse.json({ ...(await brandAdsControl(ctx.brandUserId)), mode: adsWriteMode(), kill: await killSwitchOn() });
}
