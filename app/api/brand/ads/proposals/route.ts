import { NextResponse } from "next/server";
import db from "@/lib/db";
import { MARKETER_ADS_ACCESS, getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate, writeKey } from "@/lib/adsWrite";
import { planGmvAction, verifyCampaign, type GmvAction } from "@/lib/adsGmv";
import { dropCampaignCache } from "@/lib/adsControl";
import { planCreate, verifyCreate } from "@/lib/adsCreate";
import { dropSmartCache, planSmartAction, verifySmart, type SpAction, type SpLevel } from "@/lib/adsSmart";
import { planAdsAction, verifyAdsCampaign, type AdsAction } from "@/lib/adsCampaigns";
import { planManualAction, verifyManual, type ManualAction, type ManualLevel } from "@/lib/adsManual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Marketer proposals ("Cadangan marketer"): changes a granted marketer may not make alone
 * (raise the ROI target, auto budget / promotion days ON, a new campaign).
 *   GET ?platform=gmv_max|smart_plus     brand: every proposal; marketer: only their own
 *   POST { id, op: "preview" }           brand: re-plan against the campaign as it is NOW
 *   POST { id, op: "approve" }           brand: run it through lib/adsWrite.ts as the brand (dry_run = audited only)
 *   POST { id, op: "reject", note? }     brand
 *   POST { id, op: "cancel" }            the marketer who sent it
 * Pending proposals expire after 7 days.
 */
type Row = {
  id: number; brand_user_id: number; marketer_user_id: number | null; marketer_name: string; platform: "gmv_max" | "smart_plus";
  advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; level: string | null;
  action: string; value: any; before: unknown; after: unknown; warnings: string[]; reason: string | null; status: string;
  created_at: string; decided_at: string | null; decided_name: string | null; decision_note: string | null; audit_id: number | null;
  currency: string | null; ai: boolean;
};
const COLS = `id, brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id, object_name, level,
  action, value, before, after, warnings, reason, status, created_at::text AS created_at, decided_at::text AS decided_at,
  decided_name, decision_note, audit_id, currency, (mcp_token_id IS NOT NULL) AS ai`;

async function expire(bid: number) {
  await db
    .prepare("UPDATE ads_proposals SET status = 'expired', decided_at = now() WHERE brand_user_id = ? AND rule_id IS NULL AND status = 'pending' AND created_at < now() - interval '7 days'")
    .run(bid);
}

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  // Marketer access off (lib/brand.ts): only proposals from the brand's own AI keys (Sambungan → Sambungan AI).
  const aiOnly = !MARKETER_ADS_ACCESS;
  const bid = ctx.brandUserId;
  const platform = new URL(req.url).searchParams.get("platform");
  await expire(bid);
  const mine = ctx.viaMarketer ? ctx.marketerId ?? -1 : null;
  const rows = await db
    .prepare(
      `SELECT ${COLS} FROM ads_proposals
        WHERE brand_user_id = ? AND rule_id IS NULL AND (?::text IS NULL OR platform = ?::text) AND (?::bigint IS NULL OR marketer_user_id = ?::bigint)
          AND (NOT ?::boolean OR mcp_token_id IS NOT NULL)
          AND (status = 'pending' OR created_at >= now() - interval '14 days')
        ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 40`
    )
    .all<Row>(bid, platform, platform, mine, mine, aiOnly);
  return NextResponse.json({
    role: ctx.viaMarketer ? "marketer" : "brand",
    proposals: rows.map((r) => ({ ...r, id: Number(r.id), warnings: (r.warnings ?? []).map((w) => t(w)), reason: r.reason ? t(r.reason) : null, value: undefined })),
  });
}

async function replan(bid: number, p: Row) {
  if (p.platform === "gmv_max" && p.action === "create") {
    const plan = await planCreate(bid, p.value ?? {});
    const adv = String(plan.body.advertiser_id);
    return {
      before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body, objectName: plan.objectName,
      currency: plan.ctx.currency, adv, objectType: "campaign", objectId: "new",
      verify: (token: string, data: any) => verifyCreate(token, adv, data, Array.isArray(plan.body.item_group_ids) ? plan.body.item_group_ids.length : undefined), drop: () => dropCampaignCache(bid, adv),
    };
  }
  if (p.platform === "gmv_max") {
    const cid = String(p.object_id ?? "");
    const plan = await planGmvAction(bid, p.advertiser_id, cid, p.action as GmvAction, p.value ?? {});
    return {
      before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body, objectName: plan.objectName,
      currency: plan.state.currency, adv: p.advertiser_id, objectType: "campaign", objectId: cid,
      verify: (token: string) => verifyCampaign(token, p.advertiser_id, cid, p.action as GmvAction), drop: () => dropCampaignCache(bid, p.advertiser_id),
    };
  }
  const id = String(p.object_id ?? "");
  if (p.level === "manual") {
    // A regular (Manual) campaign from Ads → Campaigns.
    const plan = await planAdsAction(bid, p.advertiser_id, "MANUAL", id, p.action as AdsAction, p.value ?? {});
    return {
      before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body, objectName: plan.objectName,
      currency: plan.state.currency, adv: p.advertiser_id, objectType: "campaign", objectId: id,
      verify: (token: string) => verifyAdsCampaign(token, p.advertiser_id, "MANUAL", id, p.action as AdsAction), drop: () => dropSmartCache(bid, p.advertiser_id),
    };
  }
  if (p.level === "manual_adgroup" || p.level === "manual_ad") {
    // A regular (Manual) ad group / ad from the Ads → Campaigns drawer.
    const ml = p.level.slice(7) as ManualLevel;
    const plan = await planManualAction(bid, p.advertiser_id, ml, id, p.action as ManualAction, p.value ?? {});
    return {
      before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body, objectName: plan.objectName,
      currency: plan.state.currency, adv: p.advertiser_id, objectType: plan.objectType, objectId: id,
      verify: (token: string) => verifyManual(token, p.advertiser_id, ml, id, plan.expect), drop: () => dropSmartCache(bid, p.advertiser_id),
    };
  }
  const level = (p.level ?? "campaign") as SpLevel;
  const plan = await planSmartAction(bid, p.advertiser_id, level, id, p.action as SpAction, p.value ?? {});
  return {
    before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body, objectName: plan.objectName,
    currency: plan.state.currency, adv: p.advertiser_id, objectType: plan.objectType, objectId: id,
    verify: (token: string) => verifySmart(token, p.advertiser_id, level, id, p.action as SpAction), drop: () => dropSmartCache(bid, p.advertiser_id),
  };
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  const op = String(b?.op ?? "");
  await expire(bid);
  const p = await db.prepare(`SELECT ${COLS} FROM ads_proposals WHERE id = ? AND brand_user_id = ? AND rule_id IS NULL`).get<Row>(Number(b?.id), bid);
  if (!p) return NextResponse.json({ error: t("Cadangan tidak dijumpai.") }, { status: 404 });
  if (p.status !== "pending") return NextResponse.json({ error: t("Cadangan ini sudah diputuskan.") }, { status: 409 });

  if (op === "cancel") {
    if (!ctx.viaMarketer || Number(p.marketer_user_id) !== ctx.marketerId)
      return NextResponse.json({ error: t("Hanya marketer yang menghantar cadangan ini boleh membatalkannya.") }, { status: 403 });
    await db.prepare("UPDATE ads_proposals SET status = 'cancelled', decided_at = now(), decided_by = ?, decided_name = ? WHERE id = ?").run(me.id, me.name, p.id);
    return NextResponse.json({ ok: true });
  }
  // Everything below is the brand's decision.
  if (ctx.viaMarketer) return NextResponse.json({ error: t("Hanya brand boleh meluluskan atau menolak cadangan.") }, { status: 403 });

  if (op === "reject") {
    const note = typeof b?.note === "string" ? b.note.trim().slice(0, 300) : null;
    await db
      .prepare("UPDATE ads_proposals SET status = 'rejected', decided_at = now(), decided_by = ?, decided_name = ?, decision_note = ? WHERE id = ?")
      .run(me.id, me.name, note || null, p.id);
    return NextResponse.json({ ok: true });
  }

  let plan;
  try {
    plan = await replan(bid, p);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, p.platform, writeKey({ platform: p.platform, objectType: plan.objectType, action: p.action, path: plan.path, body: plan.body }));
  const warnings = plan.warnings.map((w) => t(w));
  if (op === "preview") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, request: { path: plan.path, body: plan.body }, gate, currency: plan.currency,
      proposal: { ...p, value: undefined },
    });
  }
  if (op !== "approve") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });

  const result = await runWrite({
    bid, platform: p.platform,
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: plan.adv, objectType: plan.objectType, objectId: plan.objectId, objectName: plan.objectName,
    action: p.action, before: plan.before, after: plan.after,
    warnings: [...plan.warnings, `${p.ai ? "Cadangan AI" : "Cadangan marketer"} #${p.id} (${p.marketer_name})`],
    path: plan.path, body: plan.body, verify: plan.verify,
  });
  if (result.status === "ok") await plan.drop();
  if (result.status === "ok" || result.status === "dry_run") {
    await db
      .prepare("UPDATE ads_proposals SET status = 'approved', decided_at = now(), decided_by = ?, decided_name = ?, audit_id = ? WHERE id = ?")
      .run(me.id, me.name, result.auditId, p.id);
  }
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings }, { status: result.status === "error" ? 502 : 200 });
}
