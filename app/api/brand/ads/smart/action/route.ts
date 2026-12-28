import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate, writeKey } from "@/lib/adsWrite";
import { createProposal, decideAccess } from "@/lib/adsAccess";
import { SP_ACTIONS, SP_LEVELS, dropSmartCache, planSmartAction, verifySmart, type SpAction, type SpLevel } from "@/lib/adsSmart";
import { ADS_ACTIONS, planAdsAction, verifyAdsCampaign, type AdsAction, type AdsCtype } from "@/lib/adsCampaigns";
import { MANUAL_ACTIONS, planManualAction, verifyManual, type ManualAction, type ManualLevel } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One Smart+ action, in two steps (a human click each):
 *   step "preview" — read the object fresh, validate, return before → after, warnings and the exact
 *                    TikTok request. Nothing is written.
 *   step "commit"  — the same plan through lib/adsWrite.ts (dry_run = audited only).
 * Body: { step, advertiser_id, level: campaign|adgroup|ad, object_id, action, value, ctype? }.
 * ctype (Ads → Campaigns): MANUAL = a regular campaign (/campaign/…), SMART = Smart+ (campaign level).
 * MANUAL at adgroup / ad level = a regular ad group / ad (lib/adsManual.ts: status, ad group budget, name,
 * ad text / CTA / landing URL, appeal).
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = String(b?.advertiser_id ?? "");
  const id = String(b?.object_id ?? "");
  const level = String(b?.level ?? "") as SpLevel;
  const action = String(b?.action ?? "") as SpAction;
  const ctype: AdsCtype | null = b?.ctype === "MANUAL" ? "MANUAL" : b?.ctype === "SMART" ? "SMART" : null;
  if (!adv || !id || !SP_LEVELS.includes(level) || !SP_ACTIONS.includes(action))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  // MANUAL below campaign level → a regular ad group / ad; otherwise ctype is campaign level only.
  const manualSub = ctype === "MANUAL" && level !== "campaign";
  if (manualSub ? !MANUAL_ACTIONS.includes(action as ManualAction)
    : ctype && (level !== "campaign" || !ADS_ACTIONS.includes(action as AdsAction)))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;

  let plan;
  try {
    plan = manualSub ? await planManualAction(bid, adv, level as ManualLevel, id, action as ManualAction, b?.value ?? {})
      : ctype ? await planAdsAction(bid, adv, ctype, id, action as AdsAction, b?.value ?? {})
      : await planSmartAction(bid, adv, level, id, action, b?.value ?? {});
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }

  const st = plan.state;
  const budgetNow = st.level === "campaign" ? st.c.budget : st.level === "adgroup" ? st.g.budget : null;
  const bmode = st.level === "campaign" ? st.c.budget_mode : st.level === "adgroup" ? st.g.budget_mode : null;
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action, before: plan.before, after: plan.after, currency: plan.state.currency,
    budgetNow, lifetime: /TOTAL/i.test(bmode ?? ""),
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];

  if (b?.step !== "commit") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason },
      request: { path: plan.path, body: plan.body }, gate: await writeGate(bid, "smart_plus", writeKey({ platform: "smart_plus", objectType: plan.objectType, action, path: plan.path, body: plan.body })),
      source: plan.state.source, currency: plan.state.currency, object: { name: plan.objectName, level },
    });
  }

  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal") {
    const pid = await createProposal({
      bid, marketer: { id: me.id, name: me.name }, platform: "smart_plus", advertiserId: adv, objectType: plan.objectType, objectId: id,
      objectName: plan.objectName, level: manualSub ? `manual_${level}` : ctype === "MANUAL" ? "manual" : level, action, value: b?.value ?? {}, before: plan.before, after: plan.after, warnings: plan.warnings,
      reason: access.reason, currency: plan.state.currency,
    });
    return NextResponse.json({ result: { status: "proposed", proposal_id: pid }, before: plan.before, after: plan.after, warnings });
  }

  const result = await runWrite({
    bid, platform: "smart_plus",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: plan.objectType, objectId: id, objectName: plan.objectName,
    action, before: plan.before, after: plan.after, warnings: plan.warnings,
    path: plan.path, body: plan.body,
    verify: (token) => (manualSub ? verifyManual(token, adv, level as ManualLevel, id, plan.expect)
      : ctype ? verifyAdsCampaign(token, adv, ctype, id, action as AdsAction) : verifySmart(token, adv, level, id, action, plan.expect)),
  });
  if (result.status === "ok") await dropSmartCache(bid, adv);
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings },
    { status: result.status === "error" ? 502 : 200 });
}
