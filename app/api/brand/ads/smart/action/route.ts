import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { runWrite, writeGate } from "@/lib/adsWrite";
import { SP_ACTIONS, SP_LEVELS, dropSmartCache, planSmartAction, verifySmart, type SpAction, type SpLevel } from "@/lib/adsSmart";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One Smart+ action, in two steps (a human click each):
 *   step "preview" — read the object fresh, validate, return before → after, warnings and the exact
 *                    TikTok request. Nothing is written.
 *   step "commit"  — the same plan through lib/adsWrite.ts (dry_run = audited only).
 * Body: { step, advertiser_id, level: campaign|adgroup|ad, object_id, action, value }.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = String(b?.advertiser_id ?? "");
  const id = String(b?.object_id ?? "");
  const level = String(b?.level ?? "") as SpLevel;
  const action = String(b?.action ?? "") as SpAction;
  if (!adv || !id || !SP_LEVELS.includes(level) || !SP_ACTIONS.includes(action))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;

  let plan;
  try {
    plan = await planSmartAction(bid, adv, level, id, action, b?.value ?? {});
  } catch (e: any) {
    return NextResponse.json({ error: t(String(e?.message || e)) }, { status: 400 });
  }

  if (b?.step !== "commit") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings: plan.warnings.map((w) => t(w)),
      request: { path: plan.path, body: plan.body }, gate: await writeGate(bid, "smart_plus"),
      source: plan.state.source, currency: plan.state.currency, object: { name: plan.objectName, level },
    });
  }

  const result = await runWrite({
    bid, platform: "smart_plus",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: plan.objectType, objectId: id, objectName: plan.objectName,
    action, before: plan.before, after: plan.after, warnings: plan.warnings,
    path: plan.path, body: plan.body,
    verify: (token) => verifySmart(token, adv, level, id, action),
  });
  if (result.status === "ok") await dropSmartCache(bid, adv);
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings: plan.warnings.map((w) => t(w)) },
    { status: result.status === "error" ? 502 : 200 });
}
