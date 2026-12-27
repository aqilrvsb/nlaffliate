import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { createBatchWizardJob, runJob } from "@/lib/adsBatch";
import { startRequest, wizStepRequest, type WizChain } from "@/lib/adsWizard";
import { assetRequests, matchAccounts, planBatch, type BatchAccountIn } from "@/lib/adsBatchCreate";
import { smartQuotaWarnings } from "@/lib/adsSmartQuota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const NO_CHAIN: WizChain = { campaign_id: null, adgroup_id: null, ad_id: null, cta_id: null, covers: {}, assets: {}, rehearsal: true };

/**
 * IKLAN → Batch Cipta (key ads-batch): the Create Ad wizard copied into one or more ad accounts (lib/adsBatchCreate.ts).
 *   POST { step: "match",   value, accounts: [{ advertiser_id }] }                → per account: what matched, what needs "Pilih"
 *   POST { step: "preview", value, accounts: [{ advertiser_id, copies, ov }], distribute } → every copy's exact requests. Nothing is written.
 *   POST { step: "commit",  … same, cleanup }                                    → one task run now through lib/adsBatch.ts → lib/adsWrite.ts
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const accounts: BatchAccountIn[] = Array.isArray(b?.accounts) ? b.accounts.slice(0, 20) : [];
  const distribute = b?.distribute === "all" ? "all" as const : b?.distribute === true;

  if (b?.step === "match") {
    try {
      return NextResponse.json(await matchAccounts(bid, b?.value ?? {}, accounts.map((a) => String(a?.advertiser_id ?? ""))), { headers: { "Cache-Control": "no-store" } });
    } catch (e: any) {
      return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
    }
  }
  if (b?.step !== "preview" && b?.step !== "commit") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const commit = b.step === "commit";
  const value = { ...(b?.value ?? {}), cleanup: b?.cleanup !== false };

  // Same confirmed batch twice (double click / two tabs) → the task that already exists.
  const rid = String(value?.rid?.campaign ?? "");
  const dup = commit && /^\d{10,19}$/.test(rid)
    ? await db
        .prepare(
          `SELECT id FROM ads_batch_jobs WHERE brand_user_id = ? AND kind = 'create' AND platform = 'smart_plus'
              AND config->>'batch_create' = 'true' AND config->>'base_rid' = ? ORDER BY id DESC LIMIT 1`
        )
        .get<{ id: number }>(bid, rid)
    : null;
  if (dup) return NextResponse.json(await finish(bid, Number(dup.id), actor, true));

  let batch;
  try {
    batch = await planBatch(bid, value, accounts, distribute, { check: true });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const first = batch.plans[0].plan;
  // Access rules see the biggest budget of the batch (copies can have their own budgets).
  const top = batch.plans.reduce((x, p) => ((p.plan.access.budget ?? 0) > (x.access.budget ?? 0) ? p.plan : x), first);
  const gate = await writeGate(bid, "smart_plus", ["ttam:campaign:create", "ttam:adgroup:create", "ttam:ad:create"]);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: "create", before: first.before, after: { ...first.after, budget: top.access.budget },
    currency: first.currency, lifetime: top.access.lifetime,
  }, t);
  const n = batch.plans.length;
  // Smart+ active-campaign quota per account (read only — a warning, never a block).
  const quota = await smartQuotaWarnings(bid, batch.plans.filter((p) => p.plan.value.ad_type === "SMART_PLUS")
    .map((p) => ({ adv: p.copy.adv, name: p.copy.adv_name, on: p.plan.value.campaign.enable })));
  const media = batch.assets.filter((a) => a.kind === "video" || a.kind === "image").length;
  const setup = batch.assets.length - media;
  const kinds = new Set(batch.assets.map((a) => a.kind));
  const what = [
    kinds.has("pixel") ? t("pautan Pixel melalui Business Center") : null,
    kinds.has("audience") ? t("perkongsian audiens") : null,
    kinds.has("identity") ? t("identiti baharu") : null,
  ].filter(Boolean).join(", ");
  const warnings = [
    t("Batch Cipta membuat {n} kempen dalam {a} akaun iklan, satu demi satu. Salinan yang gagal tidak menghentikan salinan lain.", { n, a: new Set(batch.copies.map((c) => c.adv)).size }),
    ...(media ? [t("{n} video/imej disalin dahulu ke akaun lain (muat naik melalui URL) sebelum salinan yang menggunakannya.", { n: media })] : []),
    ...(setup ? [t("{n} langkah persediaan ({what}) dijalankan dahulu dalam akaun lain sebelum salinannya.", { n: setup, what })] : []),
    t("Batch yang sudah dihantar tidak boleh dibatalkan."),
    ...first.warnings.map((w) => serverText(w) ?? w),
    ...quota.map((w) => serverText(w) ?? w),
    ...access.notes,
  ];

  if (!commit) {
    const copies = [];
    for (const { copy: c, plan } of batch.plans) {
      const requests = [];
      for (const s of plan.steps) {
        const r = await wizStepRequest(bid, plan, s.step, NO_CHAIN, false);
        requests.push({ step: s.step, name: r.name, path: r.path, body: r.body, note: s.note ? t(s.note) : null });
      }
      if (plan.value.campaign.enable) {
        const r = startRequest(plan);
        requests.push({ step: r.step, name: t(r.name), path: r.path, body: r.body, note: t("Dihantar selepas semua langkah di atas berjaya.") });
      }
      const k = plan.value.creative;
      copies.push({
        copy: c.copy, advertiser_id: c.adv, advertiser_name: c.adv_name, name: plan.value.campaign.name, adgroup: plan.value.adgroup.name,
        identity: k.identity_name || k.identity_id, posts: k.posts.length + k.auth_items.length, videos: k.videos.length, carousels: k.carousels.length,
        locations: plan.value.adgroup.locations, budget: plan.access.budget, requests,
      });
    }
    const assets = [];
    for (const a of batch.assets)
      assets.push({
        advertiser_id: a.adv, advertiser_name: a.adv_name, kind: a.kind, name: a.name, library: a.lib != null, bc: a.bc_name ?? null,
        reqs: await assetRequests(bid, a),
      });
    return NextResponse.json({
      gate, access: { decision: access.decision, reason: access.reason }, warnings, currency: first.currency, source: first.source,
      copies, assets, items: batch.items, base_rid: value?.rid?.campaign ?? null,
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal")
    return NextResponse.json({ error: t("Cipta iklan perlu dibuat oleh brand sendiri buat masa ini.") }, { status: 403 });
  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Dikunci") }, { status: 403 });

  const jobId = await createBatchWizardJob(bid, actor, {
    title: `${batch.base.campaign.name} · ${t("{n} salinan", { n })}`, base_rid: batch.base.rid.campaign, cleanup: value.cleanup, distribute,
    primary: batch.primary, copies: batch.plans, assets: batch.assets, ovs: batch.ovs, base: batch.base,
  });
  return NextResponse.json({ ...(await finish(bid, jobId, actor, false)), mode: gate.mode, demo: gate.demo, warnings });
}

/** Run the task now (the page keeps it running if this call ends first) and answer with its items. */
async function finish(bid: number, jobId: number, actor: { id: number; name: string; role: string }, reused: boolean) {
  await runJob(bid, jobId, actor, 45_000);
  const items = await db
    .prepare(
      `SELECT i.seq, i.advertiser_id, i.object_type, i.object_id, i.object_name, i.status, i.error, i.result, i.payload->>'copy' AS copy
         FROM ads_batch_items i WHERE i.job_id = ? AND i.brand_user_id = ? ORDER BY i.seq`
    )
    .all<{ seq: number; advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; result: unknown; copy: string | null }>(jobId, bid);
  return { job_id: jobId, reused, items: items.map((i) => ({ ...i, copy: i.copy == null ? null : Number(i.copy), error: i.error ? serverText(i.error) : null })) };
}
