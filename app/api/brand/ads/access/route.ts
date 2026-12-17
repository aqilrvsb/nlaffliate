import { NextResponse } from "next/server";
import db from "@/lib/db";
import { MARKETER_ADS_ACCESS, getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { adsWriteModeFor, brandAdsControl } from "@/lib/adsWrite";
import { grantByStaffId, listGrants, revokeGrant, saveGuardrails } from "@/lib/adsAccess";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Profile → "Akses Iklan Marketer" (brand, or admin managing the brand — never a marketer).
 *   GET                                   → granted marketers + the brand's guardrails
 *   POST { op: "grant", staff_id }        → give a marketer / leader access to the ads tabs
 *   POST { op: "revoke", user_id }        → take it away (their pending proposals are cancelled)
 *   POST { op: "guardrails", value }      → caps that bind marketers' ad actions
 * Every change is written to the ads audit log.
 */
async function state(bid: number) {
  const c = await brandAdsControl(bid);
  return {
    grants: await listGrants(bid),
    guardrails: { max_daily_budget: c.max_daily_budget, max_raise_pct: c.max_raise_pct, max_cut_pct: c.max_cut_pct,
      roi_floor: c.roi_floor, max_actions_day: c.max_actions_day },
    gmv_enabled: c.gmv_enabled, smart_enabled: c.smart_enabled,
  };
}

export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json(await state(ctx.brandUserId));
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  const op = String(b?.op ?? "");
  const role = ctx.viaAdmin ? "admin" : me.role;
  const log = (action: string, before: unknown, after: unknown) =>
    db
      .prepare(
        `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, object_type, object_id, object_name,
            action, before, after, mode, status)
         VALUES (?, ?, ?, ?, 'gmv_max', 'access', ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
      )
      .run(bid, me.id, me.name, role, (after as any)?.user_id ?? (before as any)?.user_id ?? null,
        (after as any)?.name ?? (before as any)?.name ?? null, action, JSON.stringify(before ?? null), JSON.stringify(after ?? null), adsWriteModeFor(bid));

  if (op === "grant") {
    if (!MARKETER_ADS_ACCESS) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 403 });
    const r = await grantByStaffId(bid, String(b?.staff_id ?? ""), { id: me.id, name: me.name });
    if ("error" in r) return NextResponse.json({ error: t(r.error) }, { status: 400 });
    await log("marketer_grant", null, { user_id: String(r.user.id), name: `${r.user.name} (${r.user.staff_id})` });
    return NextResponse.json(await state(bid));
  }
  if (op === "revoke") {
    const uid = Number(b?.user_id);
    const g = (await listGrants(bid)).find((x) => x.marketer_user_id === uid);
    if (!g || !(await revokeGrant(bid, uid))) return NextResponse.json({ error: t("Marketer ini tiada akses.") }, { status: 404 });
    await log("marketer_revoke", { user_id: String(uid), name: `${g.name} (${g.staff_id ?? "—"})` }, null);
    return NextResponse.json(await state(bid));
  }
  if (op === "guardrails") {
    const before = (await state(bid)).guardrails;
    const r = await saveGuardrails(bid, b?.value ?? {}, me.id);
    if ("error" in r) return NextResponse.json({ error: t(r.error) }, { status: 400 });
    await log("guardrails", before, r.saved);
    return NextResponse.json(await state(bid));
  }
  return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
}
