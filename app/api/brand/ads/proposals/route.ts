import { NextResponse } from "next/server";
import db from "@/lib/db";
import { MARKETER_ADS_ACCESS, getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate, writeKey, type Actor } from "@/lib/adsWrite";
import { planGmvAction, verifyCampaign, type GmvAction } from "@/lib/adsGmv";
import { dropCampaignCache } from "@/lib/adsControl";
import { planCreate, verifyCreate } from "@/lib/adsCreate";
import { dropSmartCache, planSmartAction, verifySmart, type SpAction, type SpLevel } from "@/lib/adsSmart";
import { planAdsAction, verifyAdsCampaign, type AdsAction } from "@/lib/adsCampaigns";
import { planManualAction, verifyManual, type ManualAction, type ManualLevel } from "@/lib/adsManual";
import { applyReadBack } from "@/lib/livePacing";
import { runJob } from "@/lib/adsBatch";
import { isFlow, planFlow, type Flow } from "@/lib/mcpFlows";
import { POST as gmvCreate } from "@/app/api/brand/ads/gmv/create/route";
import { POST as gmvCopy } from "@/app/api/brand/ads/gmv/copy/route";
import { POST as ttamCreate } from "@/app/api/brand/ads/wizard/route";
import { POST as ttamCopy } from "@/app/api/brand/ads/copy/route";
import { POST as audiences } from "@/app/api/brand/ads/audiences/route";
import { POST as comments } from "@/app/api/brand/ads/comments/route";
import { POST as videos } from "@/app/api/brand/ads/videos/route";
import { POST as material } from "@/app/api/brand/ads/material/route";
import { POST as customPosts } from "@/app/api/brand/ads/gmv/custom-posts/route";
import { POST as autoAds } from "@/app/api/brand/auto-ads/route";
import { POST as kpiNumbers } from "@/app/api/brand/summary/route";
import { POST as productCosts } from "@/app/api/brand/product-costs/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// An approved AI proposal can create a campaign step by step (its form's route runs the task for up to 45 s).
export const maxDuration = 180;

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
      verify: (token: string) => verifyCampaign(token, p.advertiser_id, cid, p.action as GmvAction),
      drop: async (verified?: unknown) => {
        await dropCampaignCache(bid, p.advertiser_id);
        await applyReadBack(bid, p.advertiser_id, cid, p.action, verified, plan.before as Record<string, unknown>, plan.after as Record<string, unknown>).catch(() => null);
      },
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
    verify: (token: string) => verifySmart(token, p.advertiser_id, level, id, p.action as SpAction, plan.expect), drop: () => dropSmartCache(bid, p.advertiser_id),
  };
}

/* ── AI flows (lib/mcpFlows.ts): approved through the dashboard form's own route ── */

/** A route that saves our own setting (nothing goes to TikTok) answers without a write result. */
const own = (run: (r: Request) => Promise<Response>) => async (r: Request): Promise<Response> => {
  const res = await run(r);
  return res.ok ? NextResponse.json({ result: { status: "ok", code: null, message: null, requestId: null } satisfies FlowRes }) : res;
};

type FlowRes = { status: "ok" | "dry_run" | "pending" | "error" | "blocked"; code: number | null; message: string | null; requestId: string | null };
const ROUTES: Record<Flow, { run: (r: Request) => Promise<Response>; body: (v: any) => unknown }> = {
  gmv_create: { run: gmvCreate, body: (v) => ({ step: "commit", value: v }) },
  gmv_copy: { run: gmvCopy, body: (v) => ({ ...v, step: "commit" }) },
  ttam_create: { run: ttamCreate, body: (v) => ({ step: "commit", value: v }) },
  ttam_copy: { run: ttamCopy, body: (v) => ({ ...v, step: "commit" }) },
  audience: { run: audiences, body: (v) => ({ ...v, step: "commit" }) },
  comment: { run: comments, body: (v) => ({ ...v, step: "commit" }) },
  video_push: { run: videos, body: (v) => ({ ...v, op: "push" }) },
  material_copy: { run: material, body: (v) => ({ ...v, op: "start" }) },
  custom_post: { run: customPosts, body: (v) => ({ ...v, step: "commit" }) },
  auto_ads: { run: own(autoAds), body: (v) => v },
  kpi_numbers: { run: own(kpiNumbers), body: (v) => v },
  product_costs: { run: own(productCosts), body: (v) => v },
};

/** One answer for a whole task: what its steps and their audits say. */
async function jobResult(bid: number, jobId: number): Promise<FlowRes> {
  const rows = await db
    .prepare(
      `SELECT i.status, i.error, a.status AS a_status, a.response_code AS code, a.request_id
         FROM ads_batch_items i LEFT JOIN ads_write_audit a ON a.id = i.audit_id
        WHERE i.job_id = ? AND i.brand_user_id = ? ORDER BY i.seq`
    )
    .all<{ status: string; error: string | null; a_status: string | null; code: number | null; request_id: string | null }>(jobId, bid);
  const bad = rows.find((r) => r.status === "failed");
  if (bad) return { status: bad.a_status === "blocked" ? "blocked" : "error", code: bad.code, message: bad.error ? serverText(bad.error) ?? bad.error : null, requestId: bad.request_id };
  if (!rows.length || rows.some((r) => r.status === "pending" || r.status === "processing")) return { status: "pending", code: null, message: null, requestId: null };
  return { status: rows.some((r) => r.a_status === "dry_run") ? "dry_run" : "ok", code: null, message: null, requestId: null };
}

async function runFlow(bid: number, p: Row, flow: Flow, me: { id: number; name: string }, actor: Actor): Promise<{ result?: FlowRes; job_id?: number; error?: string }> {
  // Claimed first: two clicks (or two tabs) can never run one proposal twice.
  const mine = await db
    .prepare("UPDATE ads_proposals SET status = 'approved', decided_at = now(), decided_by = ?, decided_name = ? WHERE id = ? AND status = 'pending' RETURNING id")
    .get(me.id, me.name, p.id);
  if (!mine) return { error: "Cadangan ini sudah diputuskan." };
  const note = (s: string) => db.prepare("UPDATE ads_proposals SET decision_note = ? WHERE id = ?").run(s, p.id);
  const release = () => db.prepare("UPDATE ads_proposals SET status = 'pending', decided_at = NULL, decided_by = NULL, decided_name = NULL WHERE id = ?").run(p.id);
  const r = ROUTES[flow];
  const res = await r.run(new Request("http://internal/ai-proposal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r.body(p.value ?? {})) }));
  const j: any = await res.json().catch(() => ({}));
  const job = Number(j?.job_id ?? j?.job) || 0;
  if (!job) {
    const result = j?.result as FlowRes | undefined;
    // Nothing was made: the proposal waits again, so it can be retried or rejected.
    if (!result || result.status === "error" || result.status === "blocked") await release();
    return result ? { result } : { error: typeof j?.error === "string" ? j.error : "Gagal menghantar perubahan." };
  }
  // The copy / asset forms leave running the task to their page; a finished task returns at once.
  await runJob(bid, job, actor, 40_000);
  const result = await jobResult(bid, job);
  await note(`Tugasan #${job}${result.status === "error" ? ` · ${result.message ?? "gagal"}` : ""}`.slice(0, 300));
  return { result, job_id: job };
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

  if (p.object_type === "flow") {
    const flow = p.level;
    if (!p.ai || !isFlow(flow)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    if (op !== "preview" && op !== "approve") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    let f;
    try {
      f = await planFlow(bid, flow, p.value ?? {});
    } catch (e: any) {
      return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
    }
    const gate = await writeGate(bid, f.platform, f.keys);
    const warnings = f.warnings.map((w) => serverText(w) ?? w);
    if (op === "preview") return NextResponse.json({ before: f.before, after: f.after, warnings, gate, currency: f.currency, proposal: { ...p, value: undefined } });
    if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Dikunci") }, { status: 403 });
    const out = await runFlow(bid, p, flow, { id: me.id, name: me.name }, { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role });
    if (f.platform === "gmv_max") await dropCampaignCache(bid, f.adv);
    else await dropSmartCache(bid, f.adv);
    return NextResponse.json({ ...out, ...(out.error ? { error: t(out.error) } : {}), before: f.before, after: f.after, warnings }, { status: out.error ? 400 : 200 });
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
  if (result.status === "ok") await plan.drop(result.verified);
  if (result.status === "ok" || result.status === "dry_run") {
    await db
      .prepare("UPDATE ads_proposals SET status = 'approved', decided_at = now(), decided_by = ?, decided_name = ?, audit_id = ? WHERE id = ?")
      .run(me.id, me.name, result.auditId, p.id);
  }
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings }, { status: result.status === "error" ? 502 : 200 });
}
