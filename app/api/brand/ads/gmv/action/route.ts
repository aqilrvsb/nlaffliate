import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate, writeKey } from "@/lib/adsWrite";
import { GMV_ACTIONS, bidRecommend, campaignEndLocal, campaignState, planGmvAction, roiCompensation, verifyCampaign, type GmvAction } from "@/lib/adsGmv";
import { accountTz } from "@/lib/adsSession";
import { dropCampaignCache } from "@/lib/adsControl";
import { protectionDays } from "@/lib/roiProtection";
import { NO_COUNTS } from "@/lib/roiProtectionRules";
import { createProposal, decideAccess } from "@/lib/adsAccess";
import { applyReadBack } from "@/lib/livePacing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One GMV Max campaign action, in two steps (a human click each):
 *   step "preview" — validate, read the campaign fresh, return before → after, warnings, the exact
 *                    request and (budget/ROI) TikTok's recommendation. Nothing is written.
 *   step "commit"  — the same plan, run through lib/adsWrite.ts (dry_run = audited only).
 * Body: { step, advertiser_id, campaign_id, action, value }.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = String(b?.advertiser_id ?? "");
  const cid = String(b?.campaign_id ?? "");
  const action = String(b?.action ?? "") as GmvAction;
  if (!adv || !cid || !GMV_ACTIONS.includes(action)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;

  // Opening the budget / ROI form: current values, TikTok's recommendation, ROI changes today. Read only.
  if (b?.step === "recommend") {
    const s = await campaignState(bid, adv, cid);
    if (!s) return NextResponse.json({ error: t("Kempen tidak dijumpai dalam akaun iklan brand ini.") }, { status: 400 });
    const [rec, prot, comp] = await Promise.all([
      action === "budget_roi" ? bidRecommend(bid, s, b?.identity_id ?? null) : Promise.resolve(null),
      protectionDays(bid, cid),
      action === "budget_roi" && s.bid_type !== "NO_BID" ? roiCompensation(bid, adv, cid) : Promise.resolve(null),
    ]);
    const counts = prot.days.get(cid)?.counts ?? NO_COUNTS;
    const tz = action === "end_time" ? await accountTz(bid, adv) : null;
    return NextResponse.json({
      state: { name: s.name, type: s.type, status: s.status, budget: s.budget, roas_bid: s.roas_bid, bid_type: s.bid_type,
        currency: s.currency, auto_budget: s.auto_budget, promotion_days: s.promotion_days, source: s.source, roi_protection: s.roi_protection, roi_compensation: comp,
        video_mode: s.video_mode ?? null, affiliate_posts: s.affiliate_posts ?? null, accelerate_testing: s.accelerate_testing ?? null,
        ...(tz ? { tz, end_local: campaignEndLocal(s, tz) } : {}) },
      recommend: rec, roi_changes_today: counts.changes, protection: { counts, rehearsal: prot.rehearsal },
      gate: await writeGate(bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action })),
    });
  }

  let plan;
  try {
    plan = await planGmvAction(bid, adv, cid, action, b?.value ?? {});
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action, path: plan.path, body: plan.body }));
  // A granted marketer: allowed now / sent to the brand as a proposal / not allowed (lib/adsAccess.ts).
  const marketerId = ctx.viaMarketer ? ctx.marketerId ?? null : null;
  const access = await decideAccess(bid, marketerId, {
    platform: "gmv_max", action, before: plan.before, after: plan.after, currency: plan.state.currency,
    budgetNow: plan.state.budget, losesProtection: plan.protection.loses && !plan.protection.already,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];

  if (b?.step !== "commit") {
    const rec = action === "budget_roi" ? await bidRecommend(bid, plan.state, b?.identity_id ?? null) : null;
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason },
      request: { path: plan.path, body: plan.body }, gate, recommend: rec,
      roi_changes_today: plan.roiChangesToday, source: plan.state.source, currency: plan.state.currency,
      protection: { ...plan.protection, reason: plan.protection.reason ? t(plan.protection.reason) : null },
      roi_protection: plan.state.roi_protection,
      campaign: { name: plan.state.name, type: plan.state.type, status: plan.state.status },
    });
  }

  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal") {
    const pid = await createProposal({
      bid, marketer: { id: me.id, name: me.name }, platform: "gmv_max", advertiserId: adv, objectType: "campaign", objectId: cid,
      objectName: plan.objectName, action, value: b?.value ?? {}, before: plan.before, after: plan.after, warnings: plan.warnings,
      reason: access.reason, currency: plan.state.currency,
    });
    return NextResponse.json({ result: { status: "proposed", proposal_id: pid, mode: gate.mode }, before: plan.before, after: plan.after, warnings });
  }

  const result = await runWrite({
    bid, platform: "gmv_max",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: "campaign", objectId: cid, objectName: plan.objectName,
    action, before: plan.before, after: plan.after, warnings: plan.warnings,
    path: plan.path, body: plan.body,
    verify: (token) => verifyCampaign(token, adv, cid, action),
  });
  if (result.status === "ok") {
    await dropCampaignCache(bid, adv);
    // The LIVE Sekarang card reads the synced rows: show TikTok's read-back there now, not after the next sync.
    await applyReadBack(bid, adv, cid, action, result.verified, plan.before as Record<string, unknown>, plan.after as Record<string, unknown>).catch(() => null);
  }
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings },
    { status: result.status === "error" ? 502 : 200 });
}
