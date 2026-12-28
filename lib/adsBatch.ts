import db from "@/lib/db";
import { writeError } from "@/lib/ttErrors";
import { runWrite, writeGate, type Actor, type WriteMode } from "@/lib/adsWrite";
import { campaignInfoRaw, campaignState, planGmvAction, verifyCampaign, type CampaignState, type GmvAction } from "@/lib/adsGmv";
import { dropCampaignCache } from "@/lib/adsControl";
import { newRequestId, planCreate, verifyCreate } from "@/lib/adsCreate";
import { adsCampaignState, planAdsAction, verifyAdsCampaign, type AdsAction, type AdsCtype } from "@/lib/adsCampaigns";
import { dropSmartCache, type SpState } from "@/lib/adsSmart";
import {
  existingObject, planTtamCreate, stepRequest, ttamStepAfter, ttamStepName, verifyTtamStep, type TtamPlan, type TtamStep,
} from "@/lib/adsTtamCreate";
import {
  cleanupRequest, dropWizardContext, existingWizObject, planWizard, verifyWizStep, wizStepAfter, wizStepObjectType, wizStepRequest,
  type WizChain, type WizPlan,
} from "@/lib/adsWizard";
import {
  ASSET_FAIL_MSGS, assetFailMsg, assetItem, assetNewId, assetPlaceholder, assetStep, assetStepRequest, isAssetStep, recordAssetCopy,
  type BatchAsset, type BatchCopy, type BatchDistribute, type BatchOv,
} from "@/lib/adsBatchCreate";
import {
  copyAssetPlaceholder, copyAssetStep, copyMadeId, ctaStepRequest, existingCopyObject, isCopyAssetStep, swapCopyIds,
  type AdsCopyConfig, type CopyChain, type CopyPlan as AdsCopyPlan,
} from "@/lib/adsCopy";
import { SUNSET_COPY_MSG, manualSunset } from "@/lib/adsSunset";
import { copyRoas, type CopyRoiMode } from "@/lib/adsRules";
import { MATERIAL_LIMITS, copyIdentity, materialItems, runMaterialItem, type MaterialConfig, type MaterialPayload, type MaterialPlan } from "@/lib/adsMaterial";
import { cancelPendingPushes, insertPendingPushes, pollFixing, runPushItem, type PushPlan } from "@/lib/adsVideos";

/**
 * Batch jobs (ads_batch_jobs + ads_batch_items): the bulk bar, Copy & Rebuild, Batch Create and
 * "Buat asal batch". A job is created only from a human-confirmed preview; its items then run ONE AT A
 * TIME, each re-planned fresh (planGmvAction / planCreate, every guard) and written through runWrite
 * (lib/adsWrite.ts) with the job's batch_id on the audit row. The open page drives the run (POST "run",
 * ~20 s per call) and the background worker (/api/cron/ads-batch, every minute while a job is open)
 * continues it when the page is closed. One runner holds a job at a time (runner_until), so items run
 * one at a time and in order, whoever runs them.
 */

export type BulkMode = "set" | "inc$" | "dec$" | "inc%" | "dec%";
export type BulkOp =
  | { kind: "status"; value: "ENABLE" | "DISABLE" }
  | { kind: "delete" }
  | { kind: "budget" | "roas"; mode: BulkMode; value: number };

/** One item's work. gmv_action = planGmvAction; gmv_create = planCreate (copyOf for Copy & Rebuild). */
type Payload =
  | { kind: "gmv_action"; action: GmvAction; value: any; step?: "pause_source" | "reenable_source" | "pause_new" }
  /** Bulk bar: the value is worked out from the campaign as it is when the item runs (as in the preview). */
  | { kind: "gmv_bulk"; op: BulkOp }
  /** batch_plan: one plan of Batch Create (fails alone; a start time that passed while earlier plans ran = start now). */
  | { kind: "gmv_create"; value: any; copyOf?: string; step?: "create_copy" | "batch_plan" }
  /** Ads → Campaigns bulk bar (Manual or Smart+ campaign; status / budget), planned when the item runs. */
  | { kind: "ads_bulk"; op: BulkOp; ctype: AdsCtype }
  /** One Ads campaign action with a fixed value (the undo of an Ads bulk edit; start_new = start the campaign a TTAM create made). */
  | { kind: "ads_action"; ctype: AdsCtype; action: AdsAction; value: any; step?: "start_new"; copy?: number }
  /** One step of a TTAM (Manual) create: campaign → ad group → ad, each with the IDs the steps before returned. */
  | { kind: "ttam_create"; step: TtamStep; value: any }
  /** One step of a Create Ad wizard task (campaign / adgroup / cta / cover:<video> / ad:<n> / aco / cleanup); the value is the job's config.value. */
  | { kind: "wiz_create"; step: string; copy?: number; asset?: number }
  /**
   * One step of a Salin Iklan task (lib/adsCopy.ts): vcopy:/icopy: (asset = config.assets index), ctacopy: (cta =
   * config.ctas index), or one copy's campaign / adgroup:<key> / ads:<key>:<n> / ad:<key>:<id> / finish with its
   * exact request (placeholders swapped for the IDs the steps before returned).
   */
  | { kind: "ads_copy"; step: string; copy?: number; asset?: number; cta?: number; path?: string; body?: Record<string, unknown>; ctype?: AdsCtype }
  /** One Salin Bahan copy (lib/adsMaterial.ts): vcopy:<video> or idcopy:<identity> into the item's account; each fails alone. */
  | MaterialPayload
  /** One Pustaka Video push (lib/adsVideos.ts): this library video into the item's ad account; each fails alone. */
  | { kind: "video_push"; video: number };

export const MAX_BULK = 50;
const MODES: BulkMode[] = ["set", "inc$", "dec$", "inc%", "dec%"];
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

export function parseBulkOp(raw: any): BulkOp | null {
  if (raw?.kind === "status" && (raw.value === "ENABLE" || raw.value === "DISABLE")) return { kind: "status", value: raw.value };
  if (raw?.kind === "delete") return { kind: "delete" };
  if ((raw?.kind === "budget" || raw?.kind === "roas") && MODES.includes(raw.mode)) {
    const v = Number(raw.value);
    if (!Number.isFinite(v) || v <= 0 || v > 1e9) return null;
    if ((raw.mode === "inc%" || raw.mode === "dec%") && v > 1000) return null;
    return { kind: raw.kind, mode: raw.mode, value: v };
  }
  return null;
}

/** The new value from the current one: set / ± fixed / ± %. */
function apply(mode: BulkMode, cur: number | null, v: number): number {
  if (mode === "set") return v;
  if (cur == null) throw new Error("Nilai semasa tidak diketahui — guna \"Tetapkan kepada\".");
  if (mode === "inc$") return cur + v;
  if (mode === "dec$") return cur - v;
  if (mode === "inc%") return cur * (1 + v / 100);
  return cur * (1 - v / 100);
}

/** The single-action planner's (action, value) for one campaign under a bulk op. */
export function bulkValue(op: BulkOp, s: CampaignState): { action: GmvAction; value: any } {
  if (op.kind === "status") return { action: "status", value: { operation_status: op.value } };
  // The bulk dialog's typed confirmation stands in for typing each campaign's name.
  if (op.kind === "delete") return { action: "delete", value: { confirm_name: s.name } };
  if (op.kind === "budget") {
    const b = round2(apply(op.mode, s.budget, op.value));
    if (!(b > 0)) throw new Error("Bajet baharu mesti lebih daripada 0.");
    return { action: "budget_roi", value: { budget: b } };
  }
  if (s.bid_type === "NO_BID") throw new Error("Kempen Max Delivery tiada ROI target.");
  const r = round1(apply(op.mode, s.roas_bid, op.value));
  if (!(r > 0)) throw new Error("ROI target baharu mesti lebih daripada 0.");
  return { action: "budget_roi", value: { roas_bid: r } };
}

export type PreviewRow = {
  campaign_id: string; name: string; action: GmvAction | null; value: any;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[]; error: string | null;
};

/** Plan every campaign (read fresh, all guards); nothing is written. Errors are per row. */
export async function previewBulk(bid: number, adv: string, cids: string[], op: BulkOp): Promise<PreviewRow[]> {
  const rows: PreviewRow[] = [];
  for (const cid of cids) {
    let name = cid;
    try {
      const s = await campaignState(bid, adv, cid);
      if (!s) throw new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
      name = s.name;
      const { action, value } = bulkValue(op, s);
      const plan = await planGmvAction(bid, adv, cid, action, value, s);
      rows.push({ campaign_id: cid, name, action, value, before: plan.before, after: plan.after, warnings: plan.warnings, error: null });
    } catch (e: any) {
      rows.push({ campaign_id: cid, name, action: null, value: null, before: null, after: null, warnings: [], error: String(e?.message || e) });
    }
  }
  return rows;
}

type NewItem = {
  advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; action: string;
  payload: Payload; before?: unknown; after?: unknown; warnings?: string[];
};

export async function createJob(bid: number, actor: Actor, j: {
  platform: "gmv_max" | "smart_plus"; kind: "create" | "bulk" | "copy" | "undo"; title: string | null;
  config?: unknown; undoOf?: number | null; items: NewItem[];
}): Promise<number> {
  const gate = await writeGate(bid, j.platform);
  const job = await db
    .prepare(
      `INSERT INTO ads_batch_jobs (brand_user_id, platform, kind, title, actor_user_id, actor_name, actor_role, status, mode, total, config, undo_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?::text::jsonb, ?) RETURNING id`
    )
    .get<{ id: number }>(bid, j.platform, j.kind, j.title, actor.id, actor.name, actor.role, gate.mode, j.items.length,
      JSON.stringify(j.config ?? null), j.undoOf ?? null);
  const id = Number(job!.id);
  let seq = 0;
  for (const it of j.items) {
    seq++;
    await db
      .prepare(
        `INSERT INTO ads_batch_items (job_id, brand_user_id, seq, advertiser_id, object_type, object_id, object_name, action, payload, before, after, warnings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb)`
      )
      .run(id, bid, seq, it.advertiser_id, it.object_type, it.object_id, it.object_name, it.action,
        JSON.stringify(it.payload), JSON.stringify(it.before ?? null), JSON.stringify(it.after ?? null), JSON.stringify(it.warnings ?? []));
  }
  return id;
}

type ItemRow = {
  id: number; seq: number; advertiser_id: string; object_id: string | null; object_name: string | null; action: string;
  payload: unknown; attempts: number;
};
type JobRow = { id: number; kind: string; status: string; platform: "gmv_max" | "smart_plus"; mode: WriteMode | null; config: unknown; undo_of: number | null; title: string | null };

const NO_COPY_CHAIN: CopyChain = { campaign_id: null, adgroups: {}, assets: {}, ctas: {}, ads: 0, rehearsal: false };
type ItemOut = { ok: boolean; result: unknown; error: string | null; auditId: number | null; action?: string; before?: unknown; after?: unknown; warnings?: string[] };
const NO_ID = "TikTok menerima permintaan tetapi tidak memulangkan ID — klik Cuba semula untuk menyemak semula.";

/** One Salin Iklan step: the exact request built at preview time, IDs from the steps before swapped in, through runWrite. */
/** The legacy (non-Smart+) create endpoints TikTok retires for Manual Sales / App / Lead. */
const LEGACY_CREATE_RX = /^\/(campaign|adgroup|ad|ad\/aco)\/create\/$/;

/** The source account's name for a copy step's log (its ID when the name isn't known). */
const srcAcc = (src: { advertiser_id: string; name: string } | undefined, adv: string) => (src && src.advertiser_id === adv && src.name ? src.name : adv);
/** What a copied ad group's request sets for bid / gender / age — logged so the brand can see the overrides that were applied. */
function copyAgAfter(b: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const bid = b.roas_bid ?? b.conversion_bid_price ?? b.bid_price;
  if (bid != null) out.bid = bid;
  const ts = (b.targeting_spec ?? {}) as Record<string, any>;
  const gender = b.gender ?? ts.gender;
  if (gender) out.gender = gender;
  const age = b.age_groups ?? ts.age_groups ?? ts.spc_audience_age;
  if (age && (!Array.isArray(age) || age.length)) out.age = age;
  return out;
}
async function runCopyItem(bid: number, job: JobRow, it: ItemRow, actor: Actor, p: Extract<Payload, { kind: "ads_copy" }>, ch0: CopyChain | null): Promise<ItemOut> {
  const cfg = obj<AdsCopyConfig | null>(job.config);
  if (!cfg?.ads_copy) throw new Error("Tugasan ini bukan Salin Iklan.");
  const g = await writeGate(bid, "smart_plus");
  const live = g.mode === "live" && !g.demo;
  // The whole task runs in one mode: a rehearsal's placeholder IDs never reach TikTok, and a live task isn't half-rehearsed.
  if (live !== !!cfg.live) throw new Error("Mod kawalan iklan berubah semasa tugasan ini — mulakan semula dari Salin Iklan.");
  // A task started before 1 Jan 2027: TikTok no longer accepts legacy Manual Sales / App / Lead creates after it.
  if (p.path && LEGACY_CREATE_RX.test(p.path) && (cfg.units ?? []).find((u) => u.copy === p.copy)?.sunset
    && (await manualSunset(bid, !!g.demo)).passed) throw new Error(SUNSET_COPY_MSG);
  const ch = ch0 ?? NO_COPY_CHAIN;
  const done = (r: Awaited<ReturnType<typeof runWrite>>, id: string | null, extra: Record<string, unknown>, action: string, before: unknown, after: unknown): ItemOut => {
    const noId = r.status === "ok" && !id;
    const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
    return { ok, result: { status: r.status, step: p.step, id, ...extra }, error: ok ? null : noId ? NO_ID : writeError(r), auditId: r.auditId, action, before, after, warnings: [] };
  };

  if (isCopyAssetStep(p.step)) {
    // Another account: the video / image is uploaded there first (its ads use the new ID).
    const a = (cfg.assets ?? [])[p.asset ?? -1];
    if (!a) throw new Error("Aset ini tiada lagi dalam tugasan — mulakan semula dari Salin Iklan.");
    if (a.kind === "identity") {
      // WP-19: the source's custom identity made in this account (same name there = reused); its ID replaces IDCOPY_<id>.
      const r = await copyIdentity(bid, actor, job.id, it.advertiser_id, { identity_id: a.src, name: a.name, avatar: a.avatar ?? null }, a.src_adv, cfg.source?.name ?? "", live, p.step);
      if (r.ok && live) await dropWizardContext(bid, it.advertiser_id);
      return r;
    }
    const s = await assetStepRequest(bid, a, live);
    const after = { asset: s.name, kind: a.kind, from_advertiser: srcAcc(cfg.source, a.src_adv) };
    const r = await runWrite({
      bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "asset", objectId: "new", objectName: s.name,
      action: "upload", before: {}, after, warnings: [], path: s.path, body: s.body,
      verify: async (_token, data) => ({ id: assetNewId(a.kind, data) }), batchId: job.id,
    });
    const id = ((r.verified ?? {}) as { id?: string | null }).id ?? null;
    if (r.status === "ok" && id) await recordAssetCopy(bid, actor, job.id, a, id, r.auditId || null);
    return done(r, id, { name: s.name }, "upload", {}, after);
  }
  if (p.step.startsWith("ctacopy:")) {
    // Another account: the dynamic CTA set is made again there (same content as the source's).
    const c = (cfg.ctas ?? [])[p.cta ?? -1];
    if (!c) throw new Error("CTA dinamik ini tiada lagi dalam tugasan — mulakan semula dari Salin Iklan.");
    const s = await ctaStepRequest(bid, c, live);
    const after = { cta_portfolio: c.src, from_advertiser: srcAcc(cfg.source, c.src_adv) };
    const r = await runWrite({
      bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "cta", objectId: "new", objectName: s.name,
      action: "create", before: {}, after, warnings: [], path: s.path, body: s.body,
      verify: async (_token, data) => copyMadeId(s.path, data), batchId: job.id,
    });
    return done(r, ((r.verified ?? {}) as { id?: string | null }).id ?? null, { name: s.name }, "create", {}, after);
  }

  const path = String(p.path ?? "");
  if (!path || !p.body) throw new Error("Langkah ini tiada permintaan — mulakan semula dari Salin Iklan.");
  if (p.step === "finish") {
    // runJobItems decided ENABLE or DELETE (and set it on the item) from how many ads this copy made.
    const op = String(p.body.operation_status);
    const cid = ch.campaign_id;
    if (!cid) throw new Error("Tiada kempen baharu untuk langkah ini.");
    const body = { ...p.body, campaign_ids: [cid] };
    const before = { operation_status: "DISABLE" }, after = { operation_status: op };
    const action = op === "DELETE" ? "delete" : "status";
    const r = await runWrite({
      bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "campaign", objectId: cid, objectName: it.object_name,
      action, before, after, warnings: op === "DELETE" ? ["Tiada iklan berjaya dicipta — kempen kosong ini dipadam (Padam jika tiada iklan)."] : [],
      path, body, batchId: job.id,
    });
    if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
    const ok = r.status === "ok" || r.status === "dry_run";
    return { ok, result: { status: r.status, step: p.step, id: cid }, error: ok ? null : writeError(r), auditId: r.auditId, action, before, after, warnings: [] };
  }

  const body = swapCopyIds(p.body, ch, live) as Record<string, unknown>;
  const objectType = p.step === "campaign" ? "campaign" : p.step.startsWith("adgroup:") ? "adgroup" : "ad";
  if (objectType === "adgroup" && typeof body.schedule_start_time === "string") {
    // The request was built at confirm time: a start that has passed since then = start now.
    const st = new Date(`${body.schedule_start_time.replace(" ", "T")}Z`).getTime();
    const soon = Date.now() + 60_000;
    if (!Number.isNaN(st) && st < soon) body.schedule_start_time = new Date(soon).toISOString().slice(0, 19).replace("T", " ");
  }
  const after = { step: p.step, name: it.object_name, path };
  // A retry after a lost answer: the object may already exist at TikTok — reuse it instead of making a second one.
  if (it.attempts > 1 && live) {
    const got = await existingCopyObject(bid, it.advertiser_id, path, body);
    if (got) return { ok: true, result: { status: "ok", step: p.step, id: got.id, ads: got.ads, name: it.object_name, reused: true }, error: null, auditId: null, action: "create", before: {} };
  }
  const r = await runWrite({
    bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType, objectId: "new", objectName: it.object_name,
    action: "create", before: {}, after, warnings: [], path, body,
    verify: async (_token, data) => copyMadeId(path, data), batchId: job.id,
  });
  if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
  const v = (r.verified ?? {}) as { id?: string | null; ads?: number };
  const out = done(r, v.id ?? null, { name: it.object_name, ads: v.ads ?? 0 }, "create", {}, undefined);
  delete out.after;
  return out;
}

/** Run one item: re-plan fresh, then write through runWrite. */
type Chain = WizChain;
const NO_CHAIN: Chain = { campaign_id: null, adgroup_id: null, ad_id: null, cta_id: null, covers: {}, rehearsal: false };
async function runItem(bid: number, job: JobRow, it: ItemRow, actor: Actor, chain: Chain | null = null, copyChain: CopyChain | null = null): Promise<{ ok: boolean; result: unknown; error: string | null; auditId: number | null; action?: string; before?: unknown; after?: unknown; warnings?: string[] }> {
  const p = obj<Payload>(it.payload);
  try {
    if (p.kind === "ads_copy") return await runCopyItem(bid, job, it, actor, p, copyChain);
    if (p.kind === "asset_copy") return await runMaterialItem(bid, job, it, actor, p);
    if (p.kind === "video_push") return await runPushItem(bid, job, it, actor, p);
    if (p.kind === "ttam_create") {
      const plan: TtamPlan = await planTtamCreate(bid, p.value);
      const ids = chain ?? NO_CHAIN;
      const g = await writeGate(bid, "smart_plus");
      const live = g.mode === "live" && !g.demo;
      // The whole chain runs in one mode: a rehearsal's placeholder IDs never reach TikTok, and a live chain isn't half-rehearsed.
      if (p.step !== "campaign" && (ids.rehearsal ? live : !live))
        throw new Error("Mod kawalan iklan berubah semasa tugasan ini — mulakan semula dari Cipta kempen.");
      if (!ids.rehearsal && p.step === "adgroup" && !ids.campaign_id) throw new Error("TikTok tidak memulangkan ID kempen baharu — rantai dihentikan.");
      if (!ids.rehearsal && p.step === "ad" && !ids.adgroup_id) throw new Error("TikTok tidak memulangkan ID ad group baharu — rantai dihentikan.");
      const name = ttamStepName(plan.value, p.step);
      const after = ttamStepAfter(plan.value, p.step);
      // A retry after a lost answer: the object may already exist at TikTok — reuse it instead of making a second one.
      if (it.attempts > 1 && live) {
        const got = await existingObject(bid, it.advertiser_id, p.step, { name, campaign_id: ids.campaign_id, adgroup_id: ids.adgroup_id });
        if (got) return { ok: true, result: { status: "ok", step: p.step, id: got, name, reused: true }, error: null, auditId: null, action: "create", before: {}, after };
      }
      const s = stepRequest(plan, p.step, ids);
      const r = await runWrite({
        bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: p.step, objectId: "new", objectName: name,
        action: "create", before: {}, after, warnings: p.step === "campaign" ? plan.warnings : [], path: s.path, body: s.body,
        verify: (token, data) => verifyTtamStep(token, it.advertiser_id, p.step, data), batchId: job.id,
      });
      if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
      const v = (r.verified ?? {}) as { id?: string };
      const noId = r.status === "ok" && !v.id;
      const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
      return {
        ok, result: { status: r.status, step: p.step, id: v.id ?? null, name },
        error: ok ? null : noId ? "TikTok menerima permintaan tetapi tidak memulangkan ID — klik Cuba semula untuk menyemak semula." : writeError(r),
        auditId: r.auditId, action: "create", before: {}, after, warnings: p.step === "campaign" ? plan.warnings : [],
      };
    }
    if (p.kind === "wiz_create" && isAssetStep(p.step)) {
      // Batch Create: copy one video / carousel image into this account (its copies use the new ID).
      const a = (obj<{ assets?: BatchAsset[] } | null>(job.config)?.assets ?? [])[p.asset ?? -1];
      if (!a) throw new Error("Aset ini tiada lagi dalam tugasan — mulakan semula.");
      const g = await writeGate(bid, "smart_plus");
      const live = g.mode === "live" && !g.demo;
      if (a.kind === "identity") {
        // WP-07: recreate the main account's custom identity here (same name there = reused); its ID replaces IDCOPY_<id>.
        const srcName = obj<{ accounts?: { advertiser_id: string; name: string }[] } | null>(job.config)?.accounts?.find((x) => x.advertiser_id === a.src_adv)?.name ?? "";
        const r = await copyIdentity(bid, actor, job.id, it.advertiser_id, { identity_id: a.src, name: a.name, avatar: a.avatar ?? null }, a.src_adv, srcName, live, p.step);
        if (r.ok && live) await dropWizardContext(bid, it.advertiser_id);
        return r;
      }
      if (a.kind === "pixel" || a.kind === "audience") {
        // WP-07: link the pixel through its Business Center / share the audiences (the operator is the main account).
        // Neither makes a new ID: the copies use the same pixel / audience IDs.
        const s = await assetStepRequest(bid, a, live);
        const m = assetItem(a);
        const r = await runWrite({
          bid, platform: "smart_plus", actor, advertiserId: a.kind === "audience" ? a.src_adv : it.advertiser_id, objectType: m.object_type,
          objectId: a.kind === "pixel" ? a.src : (a.ids ?? [a.src]).join(","), objectName: a.name, action: m.action, before: {}, after: m.after,
          warnings: [], path: s.path, body: s.body, batchId: job.id,
        });
        if (r.status === "ok") await dropWizardContext(bid, it.advertiser_id);
        const ok = r.status === "ok" || r.status === "dry_run";
        return {
          ok, result: { status: r.status, step: p.step, id: a.kind === "pixel" ? a.src : null, name: a.name },
          error: ok ? null : writeError(r), auditId: r.auditId, action: m.action, before: {}, after: m.after, warnings: [],
        };
      }
      const s = await assetStepRequest(bid, a, live);
      const after = { asset: s.name, kind: a.kind === "video" ? "video" : "image", from_advertiser: a.src_adv };
      const r = await runWrite({
        bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "asset", objectId: "new", objectName: s.name,
        action: "upload", before: {}, after, warnings: [], path: s.path, body: s.body,
        verify: async (_token, data) => ({ id: assetNewId(a.kind, data) }), batchId: job.id,
      });
      const v = (r.verified ?? {}) as { id?: string | null };
      if (r.status === "ok" && v.id) await recordAssetCopy(bid, actor, job.id, a, v.id, r.auditId || null);
      const noId = r.status === "ok" && !v.id;
      const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
      return {
        ok, result: { status: r.status, step: p.step, id: v.id ?? null, name: s.name },
        error: ok ? null : noId ? "TikTok menerima muat naik tetapi tidak memulangkan ID — klik Cuba semula." : writeError(r),
        auditId: r.auditId, action: "upload", before: {}, after, warnings: [],
      };
    }
    if (p.kind === "wiz_create") {
      const cfg = obj<{ value?: unknown; values?: unknown[] } | null>(job.config) ?? {};
      const plan: WizPlan = await planWizard(bid, p.copy != null ? cfg.values?.[p.copy] : cfg.value);
      const ids = chain ?? NO_CHAIN;
      const g = await writeGate(bid, "smart_plus");
      const live = g.mode === "live" && !g.demo;
      if (p.step !== "campaign" && (ids.rehearsal ? live : !live))
        throw new Error("Mod kawalan iklan berubah semasa tugasan ini — mulakan semula dari Cipta Iklan.");
      if (p.step === "cleanup") {
        if (!ids.campaign_id) throw new Error("Tiada kempen baharu untuk dipadam.");
        const c = cleanupRequest(plan, ids.campaign_id);
        const warnings = ["Kempen separuh siap ini dipadam kerana langkah sebelumnya gagal (pilihan pembersihan)."];
        const r = await runWrite({
          bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "campaign", objectId: ids.campaign_id, objectName: plan.objectName,
          action: "delete", before: { operation_status: "DISABLE" }, after: { operation_status: "DELETE" }, warnings, path: c.path, body: c.body, batchId: job.id,
        });
        if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
        const ok = r.status === "ok" || r.status === "dry_run";
        return { ok, result: { status: r.status, step: p.step, id: ids.campaign_id }, error: ok ? null : writeError(r), auditId: r.auditId,
          action: "delete", before: { operation_status: "DISABLE" }, after: { operation_status: "DELETE" }, warnings };
      }
      if (!ids.rehearsal && p.step === "adgroup" && !ids.campaign_id) throw new Error("TikTok tidak memulangkan ID kempen baharu — rantai dihentikan.");
      const isAd = p.step === "aco" || p.step.startsWith("ad:");
      if (!ids.rehearsal && isAd && !ids.adgroup_id) throw new Error("TikTok tidak memulangkan ID ad group baharu — rantai dihentikan.");
      const after = wizStepAfter(plan, p.step);
      const action = p.step.startsWith("cover:") ? "upload" : "create";
      const warnings = p.step === "campaign" ? plan.warnings : [];
      // A retry after a lost answer: the object may already exist at TikTok — reuse it instead of making a second one.
      if (it.attempts > 1 && live) {
        const got = await existingWizObject(bid, plan, p.step, ids);
        if (got) return { ok: true, result: { status: "ok", step: p.step, id: got, name: it.object_name, reused: true }, error: null, auditId: null, action, before: {}, after };
      }
      const s = await wizStepRequest(bid, plan, p.step, ids, live);
      const r = await runWrite({
        bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: wizStepObjectType(p.step), objectId: "new", objectName: s.name,
        action, before: {}, after, warnings, path: s.path, body: s.body,
        // The cover image (the video's own first frame) has its own allowlist key: other image uploads stay closed.
        ...(p.step.startsWith("cover:") ? { keyAction: "upload_cover" } : {}),
        verify: (token, data) => verifyWizStep(token, plan, p.step, data, ids), batchId: job.id,
      });
      if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
      const v = (r.verified ?? {}) as { id?: string };
      const noId = r.status === "ok" && !v.id;
      const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
      return {
        ok, result: { status: r.status, step: p.step, id: v.id ?? null, name: s.name },
        error: ok ? null : noId ? "TikTok menerima permintaan tetapi tidak memulangkan ID — klik Cuba semula untuk menyemak semula." : writeError(r),
        auditId: r.auditId, action, before: {}, after, warnings,
      };
    }
    if (p.kind === "ads_bulk" || p.kind === "ads_action") {
      const cid = String(it.object_id);
      let action: AdsAction, value: any, pre: Extract<SpState, { level: "campaign" }> | undefined;
      if (p.kind === "ads_bulk") {
        pre = await adsCampaignState(bid, it.advertiser_id, p.ctype, cid);
        ({ action, value } = adsBulkValue(p.op, pre.c.budget));
      } else {
        action = p.action; value = p.value;
      }
      const plan = await planAdsAction(bid, it.advertiser_id, p.ctype, cid, action, value, pre);
      const r = await runWrite({
        bid, platform: "smart_plus", actor, advertiserId: it.advertiser_id, objectType: "campaign", objectId: cid, objectName: plan.objectName,
        action, before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
        verify: (token) => verifyAdsCampaign(token, it.advertiser_id, p.ctype, cid, action), batchId: job.id,
      });
      if (r.status === "ok") await dropSmartCache(bid, it.advertiser_id);
      const ok = r.status === "ok" || r.status === "dry_run";
      return { ok, result: { status: r.status, verified: r.verified }, error: ok ? null : writeError(r), auditId: r.auditId,
        action, before: plan.before, after: plan.after, warnings: plan.warnings };
    }
    if (p.kind === "gmv_action" || p.kind === "gmv_bulk") {
      const cid = String(it.object_id);
      let action: GmvAction, value: any, pre: CampaignState | null = null;
      if (p.kind === "gmv_bulk") {
        pre = await campaignState(bid, it.advertiser_id, cid);
        if (!pre) throw new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
        ({ action, value } = bulkValue(p.op, pre));
      } else {
        action = p.action; value = p.value;
      }
      const plan = await planGmvAction(bid, it.advertiser_id, cid, action, value, pre);
      const r = await runWrite({
        bid, platform: "gmv_max", actor, advertiserId: it.advertiser_id, objectType: "campaign", objectId: cid, objectName: plan.objectName,
        action, before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
        verify: (token) => verifyCampaign(token, it.advertiser_id, cid, action), batchId: job.id,
      });
      if (r.status === "ok") await dropCampaignCache(bid, it.advertiser_id);
      const ok = r.status === "ok" || r.status === "dry_run";
      return { ok, result: { status: r.status, verified: r.verified }, error: ok ? null : writeError(r), auditId: r.auditId,
        action, before: plan.before, after: plan.after, warnings: plan.warnings };
    }
    const plan = await planCreate(bid, p.value, { ...(p.copyOf ? { copyOf: p.copyOf } : {}), lateStartOk: p.step === "batch_plan" });
    const r = await runWrite({
      bid, platform: "gmv_max", actor, advertiserId: it.advertiser_id, objectType: "campaign", objectId: "new", objectName: plan.objectName,
      action: "create", before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
      verify: (token, data) => verifyCreate(token, it.advertiser_id, data, Array.isArray(plan.body.item_group_ids) ? plan.body.item_group_ids.length : undefined), batchId: job.id,
    });
    if (r.status === "ok") await dropCampaignCache(bid, it.advertiser_id);
    const ok = r.status === "ok" || r.status === "dry_run";
    const v = (r.verified ?? {}) as { campaign_id?: string };
    return { ok, result: { status: r.status, campaign_id: v.campaign_id ?? null, campaign_name: plan.objectName }, error: ok ? null : writeError(r),
      auditId: r.auditId, before: plan.before, after: plan.after, warnings: plan.warnings };
  } catch (e: any) {
    return { ok: false, result: null, error: String(e?.message || e), auditId: null };
  }
}

/** Recount a job and set its status (pending/processing left = still processing). */
async function settle(jobId: number) {
  const c = await db
    .prepare(
      `SELECT COUNT(*) FILTER (WHERE status = 'success')::int AS done, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
              COUNT(*) FILTER (WHERE status IN ('pending', 'processing'))::int AS open, COUNT(*)::int AS total
         FROM ads_batch_items WHERE job_id = ?`
    )
    .get<{ done: number; failed: number; open: number; total: number }>(jobId);
  if (!c) return;
  const status = c.open > 0 ? "processing" : c.failed > 0 ? (c.done > 0 ? "partial" : "failed") : "completed";
  // notified_at: a job running again (a retry) is told again when it finishes.
  await db
    .prepare(
      `UPDATE ads_batch_jobs SET done = ?, failed = ?, total = ?,
              status = CASE WHEN status = 'cancelled' THEN status ELSE ? END,
              finished_at = CASE WHEN ? = 0 THEN COALESCE(finished_at, now()) ELSE NULL END,
              notified_at = CASE WHEN ? > 0 THEN NULL ELSE notified_at END
        WHERE id = ?`
    )
    .run(c.done, c.failed, c.total, status, c.open, c.open, jobId);
  if (c.open === 0) await notifyFinished(jobId).catch(() => null);
}

const SITE = "https://www.nlaffliatearmy.com";
const KIND_LABEL: Record<string, string> = { create: "Cipta kempen", bulk: "Edit pukal", copy: "Salin & Bina Semula", undo: "Buat asal batch" };
/** Same names as the task log (app/brand/iklan.tsx jobKind / adsLog.tsx). */
function kindLabel(platform: string, kind: string, cfg: Record<string, unknown>) {
  if (kind === "create" && cfg.batch_create) return "Batch Cipta";
  if (kind === "create" && cfg.wizard) return "Cipta Iklan";
  if (kind === "copy" && cfg.material_copy) return "Salin Bahan";
  if (kind === "copy" && cfg.video_push) return "Tolak Video";
  if (kind === "copy" && (cfg.ads_copy || platform === "smart_plus")) return "Salin Iklan";
  return KIND_LABEL[kind] ?? kind;
}
/** Where the bell sends you: the job's own list, with its drawer open. */
function jobLink(platform: string, kind: string, id: number, cfg: Record<string, unknown> = {}) {
  if (cfg.video_push) return "/brand?tab=asset-videos";
  if (platform === "smart_plus") return `/brand?tab=ads-log&sub=${kind === "copy" ? "copy" : kind === "create" ? "create" : "bulk"}&job=${id}`;
  return `/brand?tab=gmv-log&sub=${kind === "copy" ? "copy" : "tasks"}&job=${id}`;
}

/**
 * Once per finish: a bell item + a webhook line with the done / failed counts and a link to the task.
 * A cancelled job (the user stopped it) or one where nothing ran (all skipped) is not announced.
 * Copy & Rebuild (GMV Max) that fails gets its own alert: the source campaign may need a look.
 */
async function notifyFinished(jobId: number) {
  const j = await db
    .prepare(
      `UPDATE ads_batch_jobs SET notified_at = now()
        WHERE id = ? AND notified_at IS NULL AND status IN ('completed', 'partial', 'failed') AND (done > 0 OR failed > 0)
        RETURNING brand_user_id, platform, kind, title, mode, status, done, failed, config`
    )
    .get<{ brand_user_id: number; platform: string; kind: string; title: string | null; mode: string | null; status: string; done: number; failed: number; config: unknown }>(jobId);
  if (!j) return;
  const cfg = obj<Record<string, unknown>>(j.config) ?? {};
  const k = kindLabel(j.platform, j.kind, cfg);
  const link = jobLink(j.platform, j.kind, jobId, cfg);
  const test = j.mode !== "live";
  const rebuild = j.platform === "gmv_max" && j.kind === "copy" && !cfg.ads_copy && !cfg.material_copy;
  const params = { k, id: jobId, d: j.done, f: j.failed, u: test ? " (ujian)" : "" };
  const title = rebuild && j.status !== "completed"
    ? "Salin & Bina Semula #{id} gagal{u}: {f} langkah gagal — semak kempen sumber"
    : j.status === "completed" ? "{k} #{id} selesai{u}: {d} berjaya"
    : j.status === "partial" ? "{k} #{id} selesai{u}: {d} berjaya, {f} gagal"
    : "{k} #{id} gagal{u}: {f} gagal";
  const { notify, postWebhook } = await import("@/lib/adsRuleEngine"); // dynamic: adsRuleEngine imports this module
  await notify(j.brand_user_id, {
    kind: rebuild && j.status !== "completed" ? "copy_rebuild_failed" : j.status === "completed" ? "task_done" : "task_failed",
    title, body: j.title && !/^#\d+$/.test(j.title) ? j.title : null, params, link,
  });
  const line = title.replace(/\{(\w+)\}/g, (_, p: string) => String((params as Record<string, unknown>)[p] ?? ""));
  await postWebhook(j.brand_user_id, `${j.status === "completed" ? "✓" : "⚠"} [NL Affiliate] ${line}${j.title && !/^#\d+$/.test(j.title) ? ` (${j.title})` : ""} — ${SITE}${link}`).catch(() => null);
}

/**
 * Run a job's pending items for up to `budgetMs`, one at a time. Copy & Rebuild is a chain: a failed step
 * cancels the rest, and when the create fails after the source was paused, a "re-enable source" step is
 * added and run.
 */
export async function runJob(bid: number, jobId: number, actor: Actor, budgetMs = 20_000) {
  const job = await db
    .prepare("SELECT id, kind, status, platform, mode, config, undo_of, title FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?")
    .get<JobRow>(jobId, bid);
  if (!job) throw new Error("Tugasan tidak dijumpai.");
  if (job.status === "cancelled" || job.status === "completed" || job.status === "failed" || job.status === "partial") return;
  // One runner per job (this page, another tab or the background worker): items stay one at a time and in order.
  const lease = Math.ceil(budgetMs / 1000) + 150;
  const mine = await db
    .prepare(
      `UPDATE ads_batch_jobs SET runner_until = now() + ?::int * interval '1 second'
        WHERE id = ? AND brand_user_id = ? AND (runner_until IS NULL OR runner_until < now()) RETURNING id`
    )
    .get(lease, jobId, bid);
  if (!mine) return;
  try {
    await runJobItems(bid, job, actor, budgetMs);
  } finally {
    await db.prepare("UPDATE ads_batch_jobs SET runner_until = NULL WHERE id = ?").run(jobId);
  }
}

async function runJobItems(bid: number, job: JobRow, actor: Actor, budgetMs: number) {
  const jobId = job.id;
  const isBatch = obj<{ batch?: boolean } | null>(job.config)?.batch === true;
  await db.prepare("UPDATE ads_batch_jobs SET status = 'processing', started_at = COALESCE(started_at, now()) WHERE id = ?").run(jobId);
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const it = await db
      .prepare(
        `UPDATE ads_batch_items SET status = 'processing', lease_until = now() + interval '2 minutes', attempts = attempts + 1,
                started_at = now(), error = NULL
          WHERE id = (SELECT id FROM ads_batch_items
                       WHERE job_id = ? AND (status = 'pending' OR (status = 'processing' AND lease_until < now()))
                       ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id, seq, advertiser_id, object_id, object_name, action, payload, attempts`
      )
      .get<ItemRow>(jobId);
    if (!it) break;
    const pl = obj<Payload>(it.payload);
    if (pl.kind === "gmv_action" && pl.step === "pause_new") {
      // The campaign this job just created. A rehearsal (dry run) created none: nothing to pause.
      const made = await db
        .prepare(
          `SELECT result->>'campaign_id' AS cid, result->>'status' AS st FROM ads_batch_items
            WHERE job_id = ? AND seq < ? AND status = 'success' AND payload->>'kind' = 'gmv_create'
            ORDER BY seq DESC LIMIT 1`
        )
        .get<{ cid: string | null; st: string | null }>(jobId, it.seq);
      if (!made?.cid) {
        const rehearsal = made?.st === "dry_run";
        await db
          .prepare("UPDATE ads_batch_items SET status = ?, error = ?, finished_at = now(), lease_until = NULL WHERE id = ?")
          .run(rehearsal ? "skipped" : "failed",
            rehearsal ? "Mod ujian — tiada kempen baharu di TikTok untuk dihentikan sementara."
              : "TikTok tidak memulangkan ID kempen baharu — henti sementara kempen ini sendiri di senarai Kempen.", it.id);
        await settle(jobId);
        continue;
      }
      await db.prepare("UPDATE ads_batch_items SET object_id = ? WHERE id = ?").run(made.cid, it.id);
      it.object_id = made.cid;
    }
    let chain: Chain | null = null;
    if (pl.kind === "ttam_create" || pl.kind === "wiz_create" || (pl.kind === "ads_action" && pl.step === "start_new")) {
      // Batch Create: each copy is its own chain (plus the asset copies of its account).
      const copy = pl.kind === "wiz_create" || pl.kind === "ads_action" ? pl.copy : undefined;
      const prev = await db
        .prepare(
          `SELECT payload->>'step' AS step, result->>'status' AS st, result->>'id' AS id FROM ads_batch_items
            WHERE job_id = ? AND seq < ? AND status = 'success' AND payload->>'kind' IN ('ttam_create', 'wiz_create')
              AND (COALESCE(payload->>'copy', '') = ?
                   OR (advertiser_id = ? AND (payload->>'step' LIKE 'vcopy:%' OR payload->>'step' LIKE 'icopy:%' OR payload->>'step' LIKE 'idcopy:%')))
            ORDER BY seq`
        )
        .all<{ step: string; st: string | null; id: string | null }>(jobId, it.seq, copy == null ? "" : String(copy), it.advertiser_id);
      const by = new Map(prev.map((x) => [x.step, x]));
      const firstAd = prev.find((x) => x.step === "ad" || x.step === "aco" || x.step.startsWith("ad:"));
      const covers: Record<string, string> = {};
      const assets: Record<string, string> = {};
      for (const x of prev) {
        if (x.step.startsWith("cover:") && x.id) covers[x.step.slice(6)] = x.id;
        const ph = isAssetStep(x.step) && x.id ? assetPlaceholder(x.step) : null;
        if (ph) assets[ph] = x.id!;
      }
      chain = {
        campaign_id: by.get("campaign")?.id ?? null, adgroup_id: by.get("adgroup")?.id ?? null, ad_id: firstAd?.id ?? null,
        cta_id: by.get("cta")?.id ?? null, covers, assets, rehearsal: prev.some((x) => x.st === "dry_run"),
      };
    }
    if (pl.kind === "ads_action" && pl.step === "start_new") {
      // Start the campaign this task just built — only when all three steps succeeded. A rehearsal built nothing.
      const skip = chain!.rehearsal ? "Mod ujian — tiada kempen baharu di TikTok untuk dihidupkan."
        : !chain!.campaign_id || !chain!.ad_id ? "Kempen tidak lengkap — ia kekal dihentikan sementara. Semak langkah sebelum ini." : null;
      if (skip) {
        await db
          .prepare("UPDATE ads_batch_items SET status = ?, error = ?, finished_at = now(), lease_until = NULL WHERE id = ?")
          .run(chain!.rehearsal ? "skipped" : "failed", skip, it.id);
        await settle(jobId);
        continue;
      }
      await db.prepare("UPDATE ads_batch_items SET object_id = ? WHERE id = ?").run(chain!.campaign_id, it.id);
      it.object_id = chain!.campaign_id;
    }
    let copyChain: CopyChain | null = null;
    if (pl.kind === "ads_copy") {
      copyChain = await loadCopyChain(jobId, it.seq, it.advertiser_id, pl.copy);
      if (pl.step === "finish") {
        // The copy's last step: turn it on (Aktif) when it has ads, or delete it when none were made (Padam jika tiada iklan).
        const cfg = obj<AdsCopyConfig | null>(job.config);
        let skip: string | null = null, fail: string | null = null, op: "ENABLE" | "DELETE" | null = null;
        if (copyChain.rehearsal) skip = "Mod ujian — tiada kempen baharu di TikTok untuk langkah ini.";
        else if (!copyChain.campaign_id) fail = "TikTok tidak memulangkan ID kempen baharu — langkah ini tidak dihantar.";
        else if (copyChain.ads > 0) { if (cfg?.status === "ENABLE") op = "ENABLE"; else skip = "Kempen ada iklan — ia kekal dihentikan sementara."; }
        else if (cfg?.cleanup) op = "DELETE";
        else skip = "Tiada iklan berjaya dicipta — kempen kekal dihentikan sementara.";
        if (!op) {
          await db
            .prepare("UPDATE ads_batch_items SET status = ?, error = ?, finished_at = now(), lease_until = NULL WHERE id = ?")
            .run(fail ? "failed" : "skipped", fail ?? skip, it.id);
          await settle(jobId);
          continue;
        }
        await db
          .prepare(`UPDATE ads_batch_items SET object_id = ?, action = ?, after = ?::text::jsonb WHERE id = ?`)
          .run(copyChain.campaign_id, op === "DELETE" ? "delete" : "status", JSON.stringify({ operation_status: op }), it.id);
        it.object_id = copyChain.campaign_id;
        it.payload = { ...pl, body: { ...(pl.body ?? {}), operation_status: op } };
      }
    }
    const r = await runItem(bid, job, it, actor, chain, copyChain);
    if (r.ok && pl.kind === "ads_copy" && pl.step !== "finish") {
      const made = (r.result ?? {}) as { id?: string | null };
      if (made.id) await db.prepare("UPDATE ads_batch_items SET object_id = ? WHERE id = ?").run(made.id, it.id);
    }
    if (r.ok && (pl.kind === "ttam_create" || pl.kind === "wiz_create")) {
      const made = (r.result ?? {}) as { id?: string | null };
      if (made.id) await db.prepare("UPDATE ads_batch_items SET object_id = ? WHERE id = ?").run(made.id, it.id);
    }
    await db
      .prepare(
        `UPDATE ads_batch_items SET status = ?, result = ?::text::jsonb, error = ?, audit_id = ?, finished_at = now(), lease_until = NULL,
                action = COALESCE(?, action),
                before = COALESCE(?::text::jsonb, before), after = COALESCE(?::text::jsonb, after), warnings = COALESCE(?::text::jsonb, warnings)
          WHERE id = ?`
      )
      .run(r.ok ? "success" : "failed", JSON.stringify(r.result ?? null), r.error?.slice(0, 500) ?? null, r.auditId, r.action ?? null,
        r.before === undefined ? null : JSON.stringify(r.before), r.after === undefined ? null : JSON.stringify(r.after),
        r.warnings === undefined ? null : JSON.stringify(r.warnings), it.id);

    // A single create is a chain (create → pause); in Batch Create a failed plan doesn't stop the others.
    if (job.kind === "create" && !isBatch && !r.ok && (pl.kind === "gmv_create" || pl.kind === "ttam_create" || pl.kind === "wiz_create")) {
      const copy = pl.kind === "wiz_create" ? pl.copy : undefined;
      if (pl.kind === "wiz_create" && isAssetStep(pl.step)) {
        // Batch Create: an asset / pixel link / audience share / identity that failed stops that account's copies; the other accounts go on.
        await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending' AND advertiser_id = ?")
          .run(assetFailMsg(pl.step), jobId, it.advertiser_id);
      } else if (copy != null) {
        await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending' AND COALESCE(payload->>'copy', '') = ?")
          .run("Langkah sebelumnya gagal.", jobId, String(copy));
      } else {
        await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending'")
          .run("Langkah sebelumnya gagal.", jobId);
      }
      // Create Ad wizard, "delete the campaign if the ad group or ad fails": a live chain whose campaign exists.
      const cfg = obj<{ cleanup?: boolean } | null>(job.config);
      if (pl.kind === "wiz_create" && pl.step !== "campaign" && pl.step !== "cleanup" && !isAssetStep(pl.step) && cfg?.cleanup && chain && !chain.rehearsal && chain.campaign_id) {
        const done = await db
          .prepare("SELECT 1 AS x FROM ads_batch_items WHERE job_id = ? AND payload->>'step' = 'cleanup' AND COALESCE(payload->>'copy', '') = ?")
          .get(jobId, copy == null ? "" : String(copy));
        if (!done)
          await db
            .prepare(
              `INSERT INTO ads_batch_items (job_id, brand_user_id, seq, advertiser_id, object_type, object_id, object_name, action, payload, before, after)
               VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM ads_batch_items WHERE job_id = ?), ?, 'campaign', ?, ?, 'delete', ?::text::jsonb,
                       '{"operation_status":"DISABLE"}'::jsonb, '{"operation_status":"DELETE"}'::jsonb)`
            )
            .run(jobId, bid, jobId, it.advertiser_id, chain.campaign_id,
              (copy != null ? obj<{ values?: { campaign?: { name?: string } }[] }>(job.config)?.values?.[copy]?.campaign?.name : null) ?? job.title ?? null,
              JSON.stringify({ kind: "wiz_create", step: "cleanup", ...(copy != null ? { copy } : {}) }));
      }
    }
    if (pl.kind === "ads_copy" && !r.ok) await stopCopyAfterFail(jobId, it.advertiser_id, pl);
    if (job.kind === "copy" && pl.kind !== "ads_copy" && pl.kind !== "asset_copy") {
      const p = obj<Payload>(it.payload);
      if (r.ok && p.kind === "gmv_create") {
        const res = (r.result ?? {}) as { campaign_id?: string | null };
        const cfg = obj<Record<string, unknown>>(job.config) ?? {};
        await db.prepare("UPDATE ads_batch_jobs SET config = ?::text::jsonb WHERE id = ?")
          .run(JSON.stringify({ ...cfg, new_campaign_id: res.campaign_id ?? null }), jobId);
      }
      if (!r.ok) {
        // Stop the chain; if the source was already paused and the copy failed, turn the source back on.
        await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending'")
          .run("Langkah sebelumnya gagal.", jobId);
        if (p.kind === "gmv_create") {
          const paused = await db
            .prepare("SELECT 1 AS x FROM ads_batch_items WHERE job_id = ? AND status = 'success' AND payload->>'step' = 'pause_source'")
            .get(jobId);
          const cfg = obj<{ source_id: string; source_name: string }>(job.config);
          if (paused && cfg?.source_id) {
            await db
              .prepare(
                `INSERT INTO ads_batch_items (job_id, brand_user_id, seq, advertiser_id, object_type, object_id, object_name, action, payload)
                 VALUES (?, ?, ?, ?, 'campaign', ?, ?, 'status', ?::text::jsonb)`
              )
              .run(jobId, bid, it.seq + 1, it.advertiser_id, cfg.source_id, cfg.source_name,
                JSON.stringify({ kind: "gmv_action", action: "status", value: { operation_status: "ENABLE" }, step: "reenable_source" }));
          }
        }
      }
    }
    await settle(jobId);
  }
  await settle(jobId);
}

export async function cancelJob(bid: number, jobId: number) {
  const j = await db.prepare("SELECT config FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?").get<{ config: unknown }>(jobId, bid);
  if (obj<{ batch_create?: boolean } | null>(j?.config)?.batch_create) throw new Error("Batch Cipta yang sudah dihantar tidak boleh dibatalkan.");
  if (obj<{ ads_copy?: boolean } | null>(j?.config)?.ads_copy) throw new Error("Salinan yang sudah dihantar tidak boleh dibatalkan.");
  const n = await db.prepare("UPDATE ads_batch_jobs SET status = 'cancelled', finished_at = now() WHERE id = ? AND brand_user_id = ? AND status IN ('pending', 'processing') RETURNING id").get(jobId, bid);
  if (!n) throw new Error("Tugasan ini sudah selesai.");
  await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending'").run("Dibatalkan.", jobId);
  if (obj<{ video_push?: boolean } | null>(j?.config)?.video_push) await cancelPendingPushes(jobId);
  await settle(jobId);
}

/** Put failed items (or one) back to pending. Copy & Rebuild is a chain — start a new one instead. */
export async function retryJob(bid: number, jobId: number, itemId: number | null) {
  const job = await db.prepare("SELECT kind, status, config FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?").get<{ kind: string; status: string; config: unknown }>(jobId, bid);
  if (!job) throw new Error("Tugasan tidak dijumpai.");
  if (obj<{ ads_copy?: boolean } | null>(job.config)?.ads_copy) return retryAdsCopy(jobId, itemId);
  if (job.kind === "copy" && !obj<{ material_copy?: boolean; video_push?: boolean } | null>(job.config)?.material_copy && !obj<{ video_push?: boolean } | null>(job.config)?.video_push)
    throw new Error("Salin & Bina Semula tidak boleh dicuba semula — mulakan semula dari senarai kempen.");
  if (obj<{ batch_create?: boolean } | null>(job.config)?.batch_create) return retryBatchCreate(jobId, itemId);
  const cleaned = await db
    .prepare("SELECT 1 AS x FROM ads_batch_items WHERE job_id = ? AND payload->>'step' = 'cleanup' AND status = 'success'")
    .get(jobId);
  if (cleaned) throw new Error("Kempen tugasan ini sudah dipadam selepas langkah yang gagal — mulakan semula dari Cipta Iklan.");
  const r = await db
    .prepare(`UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'failed' AND (?::bigint IS NULL OR id = ?::bigint) RETURNING id`)
    .all(jobId, itemId, itemId);
  if (!r.length) throw new Error("Tiada item gagal untuk dicuba semula.");
  // A create TikTok answered with an error made nothing: retry it with a new request_id (TikTok's idempotency key).
  // A create whose answer was lost (timeout) keeps its request_id, so the retry can't make a second campaign.
  const rejected = await db
    .prepare(
      `SELECT i.id FROM ads_batch_items i JOIN ads_write_audit a ON a.id = i.audit_id
        WHERE i.job_id = ? AND i.id = ANY(?::bigint[]) AND i.payload->>'kind' = 'gmv_create'
          AND a.status = 'error' AND a.response_code IS NOT NULL AND a.response_code <> 0`
    )
    .all<{ id: number }>(jobId, `{${r.map((x: any) => Number(x.id)).join(",")}}`);
  for (const x of rejected)
    await db
      .prepare(`UPDATE ads_batch_items SET payload = jsonb_set(payload, '{value,request_id}', to_jsonb(?::text)) WHERE id = ?`)
      .run(newRequestId(), x.id);
  const rejectedTtam = await db
    .prepare(
      `SELECT i.id FROM ads_batch_items i JOIN ads_write_audit a ON a.id = i.audit_id
        WHERE i.job_id = ? AND i.id = ANY(?::bigint[]) AND i.payload->>'kind' = 'ttam_create' AND i.payload->>'step' IN ('campaign', 'adgroup')
          AND a.status = 'error' AND a.response_code IS NOT NULL AND a.response_code <> 0`
    )
    .all<{ id: number }>(jobId, `{${r.map((x: any) => Number(x.id)).join(",")}}`);
  for (const x of rejectedTtam)
    await db
      .prepare(`UPDATE ads_batch_items SET payload = jsonb_set(payload, ARRAY['value', 'rid', payload->>'step'], to_jsonb(?::text), true) WHERE id = ?`)
      .run(newRequestId(), x.id);
  const rejectedWiz = await db
    .prepare(
      `SELECT i.payload->>'step' AS step FROM ads_batch_items i JOIN ads_write_audit a ON a.id = i.audit_id
        WHERE i.job_id = ? AND i.id = ANY(?::bigint[]) AND i.payload->>'kind' = 'wiz_create' AND i.payload->>'step' IN ('campaign', 'adgroup')
          AND a.status = 'error' AND a.response_code IS NOT NULL AND a.response_code <> 0`
    )
    .all<{ step: string }>(jobId, `{${r.map((x: any) => Number(x.id)).join(",")}}`);
  for (const x of rejectedWiz)
    await db
      .prepare(`UPDATE ads_batch_jobs SET config = jsonb_set(config, ARRAY['value', 'rid', ?::text], to_jsonb(?::text), true) WHERE id = ?`)
      .run(x.step, newRequestId(), jobId);
  if (job.kind === "create")
    await db
      .prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ?")
      .run(jobId, "Langkah sebelumnya gagal.");
  await db.prepare("UPDATE ads_batch_jobs SET status = 'processing', finished_at = NULL WHERE id = ?").run(jobId);
}

/**
 * Batch Cipta: retry per copy. A copy whose half-built campaign was already deleted (cleanup) can't be retried.
 * A campaign / ad group TikTok rejected gets a new request_id in that copy's form; the items the failure
 * cancelled (rest of that copy, or that account's copies after a failed asset copy) are put back.
 */
async function retryBatchCreate(jobId: number, itemId: number | null) {
  const failed = await db
    .prepare(
      `SELECT id, advertiser_id, payload->>'step' AS step, payload->>'copy' AS copy, audit_id FROM ads_batch_items
        WHERE job_id = ? AND status = 'failed' AND (?::bigint IS NULL OR id = ?::bigint)`
    )
    .all<{ id: number; advertiser_id: string; step: string | null; copy: string | null; audit_id: number | null }>(jobId, itemId, itemId);
  const cleaned = new Set((await db
    .prepare("SELECT payload->>'copy' AS copy FROM ads_batch_items WHERE job_id = ? AND payload->>'step' = 'cleanup' AND status = 'success'")
    .all<{ copy: string | null }>(jobId)).map((x) => x.copy ?? ""));
  const go = failed.filter((f) => f.step === "cleanup" || !cleaned.has(f.copy ?? ""));
  if (!go.length)
    throw new Error(failed.length ? "Kempen salinan ini sudah dipadam selepas langkah yang gagal — cipta semula dari Batch Cipta." : "Tiada item gagal untuk dicuba semula.");
  await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE id = ANY(?::bigint[])").run(`{${go.map((x) => Number(x.id)).join(",")}}`);
  for (const f of go) {
    if (f.copy != null && (f.step === "campaign" || f.step === "adgroup") && f.audit_id) {
      const a = await db.prepare("SELECT status, response_code FROM ads_write_audit WHERE id = ?").get<{ status: string; response_code: number | null }>(f.audit_id);
      if (a?.status === "error" && a.response_code != null && Number(a.response_code) !== 0)
        await db
          .prepare(`UPDATE ads_batch_jobs SET config = jsonb_set(config, ARRAY['values', ?::text, 'rid', ?::text], to_jsonb(?::text), true) WHERE id = ?`)
          .run(f.copy, f.step, newRequestId(), jobId);
    }
    if (f.step && isAssetStep(f.step))
      await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ANY(?::text[]) AND advertiser_id = ?")
        .run(jobId, ASSET_FAIL_MSGS, f.advertiser_id);
    else if (f.copy != null)
      await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ? AND COALESCE(payload->>'copy', '') = ?")
        .run(jobId, "Langkah sebelumnya gagal.", f.copy);
  }
  await db.prepare("UPDATE ads_batch_jobs SET status = 'processing', finished_at = NULL WHERE id = ?").run(jobId);
}

/* ── Salin Iklan (lib/adsCopy.ts) ───────────────────────────────── */

/** The IDs one copy's earlier steps made (plus its account's video / image / CTA copies). */
async function loadCopyChain(jobId: number, seq: number, adv: string, copy: number | undefined): Promise<CopyChain> {
  const prev = await db
    .prepare(
      `SELECT payload->>'step' AS step, result->>'status' AS st, result->>'id' AS id, result->>'ads' AS ads FROM ads_batch_items
        WHERE job_id = ? AND seq < ? AND status = 'success' AND payload->>'kind' = 'ads_copy'
          AND (COALESCE(payload->>'copy', '') = ? OR (advertiser_id = ? AND payload->>'copy' IS NULL))
        ORDER BY seq`
    )
    .all<{ step: string; st: string | null; id: string | null; ads: string | null }>(jobId, seq, copy == null ? "-" : String(copy), adv);
  const ch: CopyChain = { campaign_id: null, adgroups: {}, assets: {}, ctas: {}, ads: 0, rehearsal: false };
  for (const x of prev) {
    if (x.st === "dry_run") ch.rehearsal = true;
    if (!x.id) continue;
    if (x.step === "campaign") ch.campaign_id = x.id;
    else if (x.step.startsWith("adgroup:")) ch.adgroups[x.step.slice(8)] = x.id;
    else if (isCopyAssetStep(x.step)) ch.assets[copyAssetPlaceholder(x.step)] = x.id;
    else if (x.step.startsWith("ctacopy:")) ch.ctas[x.step.slice(8)] = x.id;
    else if (x.step.startsWith("ads:") || x.step.startsWith("ad:")) ch.ads += Number(x.ads) || 0;
  }
  return ch;
}

const COPY_ASSET_FAILED = "Salinan video/imej/CTA ke akaun ini gagal.";
const COPY_STEP_FAILED = "Langkah sebelumnya gagal.";
const COPY_GROUP_FAILED = "Ad group ini gagal dicipta.";
/** What a failed Salin Iklan step stops: an asset / CTA → that account's copies; the campaign → its copy; an ad group → its ads. */
async function stopCopyAfterFail(jobId: number, adv: string, p: Extract<Payload, { kind: "ads_copy" }>) {
  if (p.copy == null) {
    await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending' AND advertiser_id = ?")
      .run(COPY_ASSET_FAILED, jobId, adv);
  } else if (p.step === "campaign") {
    await db.prepare("UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending' AND payload->>'copy' = ?")
      .run(COPY_STEP_FAILED, jobId, String(p.copy));
  } else if (p.step.startsWith("adgroup:")) {
    const key = p.step.slice(8);
    await db
      .prepare(
        `UPDATE ads_batch_items SET status = 'cancelled', error = ? WHERE job_id = ? AND status = 'pending' AND payload->>'copy' = ?
           AND (payload->>'step' LIKE ? OR payload->>'step' LIKE ?)`
      )
      .run(COPY_GROUP_FAILED, jobId, String(p.copy), `ads:${key}:%`, `ad:${key}:%`);
  }
}

/**
 * Salin Iklan: Cuba semula. Failed steps (or one) go back to pending with the steps their failure stopped; a campaign /
 * ad group TikTok rejected gets a new request_id. A copy whose empty campaign was already deleted can't be retried; a
 * copy's last step (turn on / delete) runs again after the retried steps.
 */
async function retryAdsCopy(jobId: number, itemId: number | null) {
  const failed = await db
    .prepare(
      `SELECT id, advertiser_id, payload->>'step' AS step, payload->>'copy' AS copy, audit_id FROM ads_batch_items
        WHERE job_id = ? AND status = 'failed' AND (?::bigint IS NULL OR id = ?::bigint)`
    )
    .all<{ id: number; advertiser_id: string; step: string; copy: string | null; audit_id: number | null }>(jobId, itemId, itemId);
  const deleted = new Set((await db
    .prepare(`SELECT payload->>'copy' AS copy FROM ads_batch_items WHERE job_id = ? AND payload->>'step' = 'finish' AND status = 'success' AND action = 'delete'`)
    .all<{ copy: string | null }>(jobId)).map((x) => x.copy ?? ""));
  const go = failed.filter((f) => f.copy == null || !deleted.has(f.copy));
  if (!go.length)
    throw new Error(failed.length ? "Kempen salinan ini sudah dipadam kerana tiada iklan — salin semula dari Salin Iklan." : "Tiada item gagal untuk dicuba semula.");
  await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE id = ANY(?::bigint[])").run(`{${go.map((x) => Number(x.id)).join(",")}}`);
  const copies = new Set<string>();
  for (const f of go) {
    if ((f.step === "campaign" || f.step.startsWith("adgroup:")) && f.audit_id) {
      const a = await db.prepare("SELECT status, response_code FROM ads_write_audit WHERE id = ?").get<{ status: string; response_code: number | null }>(f.audit_id);
      if (a?.status === "error" && a.response_code != null && Number(a.response_code) !== 0)
        await db.prepare(`UPDATE ads_batch_items SET payload = jsonb_set(payload, '{body,request_id}', to_jsonb(?::text)) WHERE id = ?`).run(newRequestId(), f.id);
    }
    if (f.copy == null) {
      await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ? AND advertiser_id = ?")
        .run(jobId, COPY_ASSET_FAILED, f.advertiser_id);
      continue;
    }
    copies.add(f.copy);
    if (f.step === "campaign")
      await db.prepare("UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ? AND payload->>'copy' = ?")
        .run(jobId, COPY_STEP_FAILED, f.copy);
    else if (f.step.startsWith("adgroup:")) {
      const key = f.step.slice(8);
      await db
        .prepare(
          `UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND status = 'cancelled' AND error = ? AND payload->>'copy' = ?
             AND (payload->>'step' LIKE ? OR payload->>'step' LIKE ?)`
        )
        .run(jobId, COPY_GROUP_FAILED, f.copy, `ads:${key}:%`, `ad:${key}:%`);
    }
  }
  // The copy's last step decides again (from all its ads) once the retried steps have run — unless it already turned the campaign on.
  for (const c of copies)
    await db
      .prepare(`UPDATE ads_batch_items SET status = 'pending', error = NULL WHERE job_id = ? AND payload->>'copy' = ? AND payload->>'step' = 'finish'
                  AND (status = 'skipped' OR status = 'failed' OR (status = 'cancelled' AND error = ?))`)
      .run(jobId, c, COPY_STEP_FAILED);
  await db.prepare("UPDATE ads_batch_jobs SET status = 'processing', finished_at = NULL WHERE id = ?").run(jobId);
}

/**
 * Ads → Salin Iklan (key ads-copy) as one task: per target account (in the order picked) the videos / images / CTA sets
 * it needs, then each copy's steps (campaign → ad groups → ads → finish) with the exact requests the preview showed.
 * A submitted copy can't be cancelled (as AdRate); failed steps can be retried.
 */
/** Salin Bahan: one item per identity / video × target account (lib/adsMaterial.ts), created from a confirmed preview. */
export async function createMaterialJob(bid: number, actor: Actor, plan: MaterialPlan): Promise<number> {
  return (await createMaterialJobs(bid, actor, plan))[0];
}

/**
 * Salin Bahan over MATERIAL_LIMITS.items (400) copies: split into several tasks of at most 400 items, queued in order
 * (the background worker takes the oldest open task first). Each task carries only its own video copies.
 */
export async function createMaterialJobs(bid: number, actor: Actor, plan: MaterialPlan): Promise<number[]> {
  const all = materialItems(plan);
  const size = MATERIAL_LIMITS.items;
  const parts = Math.max(1, Math.ceil(all.length / size));
  const ids: number[] = [];
  for (let k = 0; k < parts; k++) {
    const chunk = all.slice(k * size, (k + 1) * size);
    // Re-index this task's video copies (vcopy items point into config.assets by index).
    const assets: MaterialConfig["assets"] = [];
    const items = chunk.map((x) => {
      if (x.payload.asset == null) return { ...x, warnings: [] };
      assets.push(plan.config.assets[x.payload.asset]);
      return { ...x, payload: { ...x.payload, asset: assets.length - 1 }, warnings: [] };
    });
    const title = parts > 1 ? `Salin Bahan · ${plan.source.name} (${k + 1}/${parts})` : `Salin Bahan · ${plan.source.name}`;
    ids.push(await createJob(bid, actor, {
      platform: "smart_plus", kind: "copy", title, items,
      config: { ...plan.config, assets, ...(parts > 1 ? { part: k + 1, parts } : {}) },
    }));
  }
  return ids;
}

/** Pustaka Video → Tolak: one background task, one item per video × ad account (video by video, so later accounts share by ID). */
export async function createVideoPushJob(bid: number, actor: Actor, plan: PushPlan): Promise<number> {
  const g = await writeGate(bid, "smart_plus");
  const items: NewItem[] = [];
  for (const v of plan.videos)
    for (const a of plan.accounts)
      items.push({
        advertiser_id: a.advertiser_id, object_type: "asset", object_id: null, object_name: v.name, action: "upload",
        payload: { kind: "video_push", video: v.id }, before: {}, after: { asset: v.name, to_advertiser: a.advertiser_name ?? a.advertiser_id, smart_fix: plan.smart_fix },
      });
  const title = plan.videos.length === 1 ? `Tolak video · ${plan.videos[0].name}` : `Tolak video · ${plan.videos.length} video`;
  const id = await createJob(bid, actor, {
    platform: "smart_plus", kind: "copy", title, items,
    config: { video_push: true, smart_fix: plan.smart_fix, live: g.mode === "live" && !g.demo, videos: plan.videos.length, accounts: plan.accounts.length },
  });
  await insertPendingPushes(bid, actor, id, plan);
  return id;
}

export async function createAdsCopyJob(bid: number, actor: Actor, plan: AdsCopyPlan, meta: {
  title: string; mode: AdsCopyConfig["mode"]; base_rid: string; status: AdsCopyConfig["status"]; cleanup: boolean;
}): Promise<number> {
  const g = await writeGate(bid, "smart_plus");
  const items: NewItem[] = [];
  const advs = [...new Set(plan.units.map((u) => u.adv))];
  for (const adv of advs) {
    plan.assets.forEach((a, i) => {
      if (a.adv !== adv) return;
      const ident = a.kind === "identity";
      items.push({
        advertiser_id: adv, object_type: ident ? "identity" : "asset", object_id: null, object_name: a.name, action: ident ? "create" : "upload",
        payload: { kind: "ads_copy", step: copyAssetStep(a), asset: i },
        before: {}, after: ident ? { identity: a.name, from_advertiser: srcAcc(plan.source, a.src_adv) } : { asset: a.name, kind: a.kind, from_advertiser: srcAcc(plan.source, a.src_adv) },
      });
    });
    plan.ctas.forEach((c, i) => {
      if (c.adv !== adv) return;
      items.push({
        advertiser_id: adv, object_type: "cta", object_id: null, object_name: `Dynamic CTA ${c.src}`, action: "create",
        payload: { kind: "ads_copy", step: `ctacopy:${c.src}`, cta: i }, before: {}, after: { cta_portfolio: c.src, from_advertiser: srcAcc(plan.source, c.src_adv) },
      });
    });
    for (const u of plan.units.filter((x) => x.adv === adv))
      for (const s of u.steps) {
        const b = s.body as Record<string, any>;
        const after = s.kind === "campaign" ? { campaign_name: b.campaign_name, objective_type: b.objective_type, budget: b.budget ?? null, operation_status: "DISABLE" }
          : s.kind === "adgroup" ? { adgroup_name: b.adgroup_name, budget: b.budget ?? null, optimization_goal: b.optimization_goal ?? null, ...copyAgAfter(b), operation_status: b.operation_status }
          : s.kind === "ads" ? { ads: s.ads ?? 1 }
          : { operation_status: b.operation_status };
        items.push({
          advertiser_id: adv, object_type: s.kind === "ads" ? "ad" : s.kind === "finish" ? "campaign" : s.kind, object_id: null,
          object_name: s.name, action: s.kind === "finish" ? (b.operation_status === "DELETE" ? "delete" : "status") : "create",
          payload: { kind: "ads_copy", step: s.step, copy: u.copy, path: s.path, body: b, ctype: u.ctype },
          before: s.kind === "finish" ? { operation_status: "DISABLE" } : {}, after,
        });
      }
  }
  const names = [...new Set(plan.units.map((u) => u.source_name))];
  const config: AdsCopyConfig = {
    ads_copy: true, mode: meta.mode, live: g.mode === "live" && !g.demo, base_rid: meta.base_rid, status: meta.status, cleanup: meta.cleanup,
    source: plan.source, source_name: names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0] ?? "",
    new_name: plan.units.length > 1 ? `${plan.units[0].name} +${plan.units.length - 1}` : plan.units[0]?.name ?? "",
    units: plan.units.map(({ steps: _s, ...u }) => u), // eslint-disable-line @typescript-eslint/no-unused-vars
    assets: plan.assets, ctas: plan.ctas,
  };
  return createJob(bid, actor, { platform: "smart_plus", kind: "copy", title: meta.title, config, items });
}

/**
 * "Buat asal batch": a new job that puts back the "before" status / budget / ROI target of every item that
 * succeeded. Delete cannot be undone. A rehearsal (dry run) changed nothing, so its undo items are skipped.
 */
export async function undoJob(bid: number, jobId: number, actor: Actor): Promise<number> {
  const job = await db
    .prepare("SELECT id, kind, status, mode, platform FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?")
    .get<{ id: number; kind: string; status: string; mode: string | null; platform: "gmv_max" | "smart_plus" }>(jobId, bid);
  if (!job) throw new Error("Tugasan tidak dijumpai.");
  if (job.kind !== "bulk") throw new Error("Hanya edit pukal boleh dibuat asal.");
  if (job.status === "pending" || job.status === "processing") throw new Error("Tunggu tugasan selesai dahulu.");
  const done = await db.prepare("SELECT id FROM ads_batch_jobs WHERE undo_of = ? AND brand_user_id = ?").get(jobId, bid);
  if (done) throw new Error("Batch ini sudah dibuat asal.");
  const items = await db
    .prepare("SELECT advertiser_id, object_id, object_name, action, before, after, payload FROM ads_batch_items WHERE job_id = ? AND status = 'success' ORDER BY seq")
    .all<{ advertiser_id: string; object_id: string; object_name: string | null; action: string; before: unknown; after: unknown; payload: unknown }>(jobId);
  const out: NewItem[] = [];
  for (const i of items) {
    const before = obj<Record<string, any>>(i.before) ?? {};
    const after = obj<Record<string, any>>(i.after) ?? {};
    const pl = obj<Payload>(i.payload);
    if (pl?.kind === "ads_bulk" || pl?.kind === "ads_action") {
      const base = { advertiser_id: i.advertiser_id, object_type: "campaign", object_id: i.object_id, object_name: i.object_name };
      if (i.action === "status" && (before.operation_status === "ENABLE" || before.operation_status === "DISABLE")) {
        const value = { operation_status: before.operation_status };
        out.push({ ...base, action: "status", payload: { kind: "ads_action", ctype: pl.ctype, action: "status", value }, before: after, after: value });
      } else if (i.action === "budget" && before.budget != null) {
        const value = { budget: Number(before.budget) };
        out.push({ ...base, action: "budget", payload: { kind: "ads_action", ctype: pl.ctype, action: "budget", value }, before: after, after: value });
      }
      continue;
    }
    if (i.action === "status" && (before.operation_status === "ENABLE" || before.operation_status === "DISABLE")) {
      out.push({ advertiser_id: i.advertiser_id, object_type: "campaign", object_id: i.object_id, object_name: i.object_name, action: "status",
        payload: { kind: "gmv_action", action: "status", value: { operation_status: before.operation_status } },
        before: after, after: { operation_status: before.operation_status } });
    } else if (i.action === "budget_roi") {
      const value: Record<string, number> = {};
      if ("budget" in after && before.budget != null) value.budget = Number(before.budget);
      if ("roas_bid" in after && before.roas_bid != null) value.roas_bid = Number(before.roas_bid);
      if (Object.keys(value).length)
        out.push({ advertiser_id: i.advertiser_id, object_type: "campaign", object_id: i.object_id, object_name: i.object_name, action: "budget_roi",
          payload: { kind: "gmv_action", action: "budget_roi", value }, before: after, after: value });
    }
  }
  if (!out.length) throw new Error("Tiada perubahan yang boleh dibuat asal (padam tidak boleh dibuat asal).");
  const id = await createJob(bid, actor, { platform: job.platform, kind: "undo", title: `#${jobId}`, undoOf: jobId, items: out });
  if (job.mode !== "live") {
    await db.prepare("UPDATE ads_batch_items SET status = 'skipped', error = ? WHERE job_id = ?")
      .run("Batch asal hanya latihan (dry run) — tiada perubahan sebenar untuk dibuat asal.", id);
    await settle(id);
  }
  return id;
}

/** The bulk bar's job: one item per campaign; each is planned when it runs (as the preview showed). */
/**
 * One campaign create as a task (Tasks & Logs → Batch Tasks): the create, then — when "Paused after
 * creation" was chosen — a step that pauses the new campaign. `value` is the confirmed form; it is
 * re-planned fresh when the item runs.
 */
export async function createCreateJob(bid: number, actor: Actor, adv: string, name: string, value: any, pauseAfter: boolean): Promise<number> {
  const items: NewItem[] = [{
    advertiser_id: adv, object_type: "campaign", object_id: null, object_name: name, action: "create",
    payload: { kind: "gmv_create", value } as Payload,
  }];
  if (pauseAfter)
    items.push({
      advertiser_id: adv, object_type: "campaign", object_id: null, object_name: name, action: "status",
      payload: { kind: "gmv_action", action: "status", value: { operation_status: "DISABLE" }, step: "pause_new" } as Payload,
    });
  return createJob(bid, actor, {
    platform: "gmv_max", kind: "create", title: name, items,
    config: { advertiser_id: adv, store_id: value?.store_id ? String(value.store_id) : null, pause_after: pauseAfter },
  });
}

/**
 * "Cipta kempen" (TTAM / Manual) as a task: campaign → ad group → ad, then — when "Mula sebaik dicipta" was chosen —
 * a step that starts the new campaign. Each step is re-planned when it runs and gets the IDs the steps before it
 * returned; a failed step cancels the rest (the campaign was created paused, so nothing half-built spends).
 */
export async function createTtamCreateJob(bid: number, actor: Actor, plan: TtamPlan): Promise<number> {
  const v = plan.value;
  const adv = v.advertiser_id;
  const items: NewItem[] = (["campaign", "adgroup", "ad"] as TtamStep[]).map((step) => ({
    advertiser_id: adv, object_type: step, object_id: null, object_name: ttamStepName(v, step), action: "create",
    payload: { kind: "ttam_create", step, value: v } as Payload, before: {}, after: ttamStepAfter(v, step),
  }));
  if (v.start_now)
    items.push({
      advertiser_id: adv, object_type: "campaign", object_id: null, object_name: v.campaign_name, action: "status",
      payload: { kind: "ads_action", ctype: "MANUAL", action: "status", value: { operation_status: "ENABLE" }, step: "start_new" } as Payload,
      before: { operation_status: "DISABLE" }, after: { operation_status: "ENABLE" },
    });
  return createJob(bid, actor, { platform: "smart_plus", kind: "create", title: v.campaign_name, config: { advertiser_id: adv, ttam: true, start_now: v.start_now }, items });
}

/**
 * Create Ad wizard (key ads-create) as a task: campaign → ad group → (Dynamic CTA) → (video covers) → ads, then — when
 * "Enable after creation" is on — a step that starts the new campaign. The wizard's value lives once in the job's
 * config (items carry only their step); each step is re-planned when it runs and gets the IDs the steps before returned.
 */
export async function createWizardJob(bid: number, actor: Actor, plan: WizPlan, assets: BatchAsset[] = []): Promise<number> {
  const v = plan.value;
  const adv = v.advertiser_id;
  // Pustaka Video picks not yet in the account: uploaded first (a failed upload stops the chain before the campaign).
  const items: NewItem[] = assets.map((a, i) => ({
    advertiser_id: adv, object_type: "asset", object_id: null, object_name: a.name, action: "upload",
    payload: { kind: "wiz_create", step: `vcopy:${a.src}`, asset: i } as Payload, before: {}, after: { asset: a.name, kind: a.kind, library: true },
  }));
  items.push(...plan.steps.map((s) => ({
    advertiser_id: adv, object_type: wizStepObjectType(s.step), object_id: null, object_name: s.name, action: s.kind === "cover" ? "upload" : "create",
    payload: { kind: "wiz_create", step: s.step } as Payload, before: {}, after: wizStepAfter(plan, s.step),
  })));
  if (v.campaign.enable)
    items.push({
      advertiser_id: adv, object_type: "campaign", object_id: null, object_name: v.campaign.name, action: "status",
      payload: { kind: "ads_action", ctype: v.ad_type === "SMART_PLUS" ? "SMART" : "MANUAL", action: "status", value: { operation_status: "ENABLE" }, step: "start_new" } as Payload,
      before: { operation_status: "DISABLE" }, after: { operation_status: "ENABLE" },
    });
  return createJob(bid, actor, {
    platform: "smart_plus", kind: "create", title: v.campaign.name,
    config: { advertiser_id: adv, wizard: true, ad_type: v.ad_type, objective: v.objective, start_now: v.campaign.enable, cleanup: v.cleanup, value: v, assets },
    items,
  });
}

/**
 * Ads → Batch Cipta (key ads-batch) as one task: per account (in the order picked) the videos / images it needs
 * copied in, then each copy's steps (campaign → ad group → (CTA) → (covers) → ads → (start)). Every copy's form
 * is in config.values[copy]; items carry only their step and copy. A failed copy stops only that copy; a failed
 * asset copy stops that account's copies. A submitted batch can't be cancelled (as AdRate).
 */
export async function createBatchWizardJob(bid: number, actor: Actor, b: {
  title: string; base_rid: string; cleanup: boolean; distribute: BatchDistribute; primary: string;
  copies: { copy: BatchCopy; plan: WizPlan }[]; assets: BatchAsset[];
  /** Each account's Akaun-step choices (per-copy changes included) — "Laras & cipta semula" restores them. */
  ovs?: Record<string, BatchOv>;
  /** The confirmed form before any per-copy change (the recreate starting point). */
  base?: unknown;
}): Promise<number> {
  const items: NewItem[] = [];
  const advs = [...new Set(b.copies.map((c) => c.copy.adv))];
  for (const adv of advs) {
    b.assets.forEach((a, i) => {
      if (a.adv !== adv) return;
      const m = assetItem(a);
      items.push({
        advertiser_id: adv, object_type: m.object_type, object_id: null, object_name: a.name, action: m.action,
        payload: { kind: "wiz_create", step: assetStep(a), asset: i } as Payload, before: {}, after: m.after,
      });
    });
    for (const { copy: c, plan } of b.copies.filter((x) => x.copy.adv === adv)) {
      for (const s of plan.steps)
        items.push({
          advertiser_id: adv, object_type: wizStepObjectType(s.step), object_id: null, object_name: s.name, action: s.kind === "cover" ? "upload" : "create",
          payload: { kind: "wiz_create", step: s.step, copy: c.copy } as Payload, before: {}, after: wizStepAfter(plan, s.step),
        });
      const v = plan.value;
      if (v.campaign.enable)
        items.push({
          advertiser_id: adv, object_type: "campaign", object_id: null, object_name: v.campaign.name, action: "status",
          payload: { kind: "ads_action", ctype: v.ad_type === "SMART_PLUS" ? "SMART" : "MANUAL", action: "status", value: { operation_status: "ENABLE" }, step: "start_new", copy: c.copy } as Payload,
          before: { operation_status: "DISABLE" }, after: { operation_status: "ENABLE" },
        });
    }
  }
  const first = b.copies[0]?.plan.value;
  return createJob(bid, actor, {
    platform: "smart_plus", kind: "create", title: b.title,
    config: {
      advertiser_id: b.primary, wizard: true, batch_create: true, base_rid: b.base_rid, ad_type: first?.ad_type, objective: first?.objective,
      start_now: !!first?.campaign.enable, cleanup: b.cleanup, distribute: b.distribute,
      accounts: advs.map((adv) => ({
        advertiser_id: adv, name: b.copies.find((x) => x.copy.adv === adv)?.copy.adv_name ?? adv, copies: b.copies.filter((x) => x.copy.adv === adv).length,
        ov: b.ovs?.[adv] ?? {},
      })),
      values: b.copies.map((x) => x.plan.value), assets: b.assets, base: b.base ?? null,
    },
    items,
  });
}

/**
 * Batch Create: one task, one item per plan, from the confirmed review. Each plan is re-planned fresh when it runs
 * and goes through runWrite (gate, limiter, audit). A failed plan doesn't stop the others; it can be retried alone.
 */
export const MAX_PLANS = 100;
/** Distinct products across one batch: the review reads them 10 per TikTok request, inside the route's 60 s. */
export const MAX_BATCH_PRODUCTS = 300;
export async function createBatchCreateJob(bid: number, actor: Actor, adv: string, title: string,
  plans: { name: string; value: any; after: unknown; warnings: string[] }[]): Promise<number> {
  return createJob(bid, actor, {
    platform: "gmv_max", kind: "create", title,
    config: { advertiser_id: adv, store_id: plans[0]?.value?.store_id ? String(plans[0].value.store_id) : null, batch: true, plans: plans.length },
    items: plans.map((p) => ({
      advertiser_id: adv, object_type: "campaign", object_id: null, object_name: p.name, action: "create",
      payload: { kind: "gmv_create", value: p.value, step: "batch_plan" } as Payload, before: {}, after: p.after, warnings: p.warnings,
    })),
  });
}

/**
 * The background worker (cron every minute while a task is open): continues tasks a person confirmed, oldest first,
 * as the person who confirmed them. A task another runner holds (the page that just made it, another tab) is left
 * alone; a task younger than 15 s is left to the page that is starting it.
 */
export async function runOpenJobs(budgetMs: number): Promise<number[]> {
  const deadline = Date.now() + budgetMs;
  const seen: number[] = [];
  while (Date.now() < deadline - 5_000) {
    const j = await db
      .prepare(
        `SELECT id, brand_user_id, actor_user_id, actor_name, actor_role FROM ads_batch_jobs
          WHERE status IN ('pending', 'processing') AND created_at < now() - interval '15 seconds'
            AND (runner_until IS NULL OR runner_until < now()) AND NOT (id = ANY(?::bigint[]))
          ORDER BY created_at LIMIT 1`
      )
      .get<{ id: number; brand_user_id: number; actor_user_id: number | null; actor_name: string | null; actor_role: string | null }>(`{${seen.join(",")}}`);
    if (!j) break;
    seen.push(Number(j.id));
    try {
      await runJob(Number(j.brand_user_id), Number(j.id),
        { id: Number(j.actor_user_id ?? 0), name: j.actor_name ?? "", role: j.actor_role ?? "brand" }, Math.max(5_000, deadline - Date.now() - 5_000));
    } catch {
      // The next minute's run picks it up again.
    }
  }
  // Pustaka Video pushes TikTok is still fixing (Smart Fix): follow them while the worker is up anyway.
  await pollFixing(null, 10).catch(() => 0);
  return seen;
}

export async function createBulkJob(bid: number, actor: Actor, adv: string, items: { campaign_id: string; name: string | null }[], op: BulkOp, title: string): Promise<number> {
  return createJob(bid, actor, {
    platform: "gmv_max", kind: "bulk", title, config: { op, advertiser_id: adv },
    items: items.map((c) => ({
      advertiser_id: adv, object_type: "campaign", object_id: c.campaign_id, object_name: c.name,
      action: op.kind === "status" ? "status" : op.kind === "delete" ? "delete" : "budget_roi",
      payload: { kind: "gmv_bulk", op } as Payload,
    })),
  });
}

/* ── Copy & Rebuild ─────────────────────────────────────────────── */

export type CopyPlan = {
  source: { campaign_id: string; name: string; status: string; roas_bid: number | null };
  create: any; after: Record<string, unknown>; warnings: string[]; notCopied: string[];
  /** The create request TikTok gets for the copy (shown before confirming). */
  request: { path: string; body: Record<string, unknown> };
};

/** Protection days: a campaign made by Copy & Rebuild cannot itself be rebuilt until this date (MYT). */
export async function copyProtectedUntil(bid: number, cid: string): Promise<string | null> {
  const r = await db
    .prepare(
      `SELECT config->>'protect_until' AS until FROM ads_batch_jobs
        WHERE brand_user_id = ? AND kind = 'copy' AND config->>'new_campaign_id' = ?
          AND (config->>'protect_until')::date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
        ORDER BY created_at DESC LIMIT 1`
    )
    .get<{ until: string }>(bid, cid);
  return r?.until ?? null;
}

export type CopyRoi = { mode: CopyRoiMode; value?: number | null };
export const COPY_OPEN_MSG = "Salin & Bina Semula untuk kempen ini masih berjalan — tunggu tugasan itu selesai.";

/** An open (pending / processing) Copy & Rebuild task of this source campaign. */
export async function openCopyJob(bid: number, cid: string): Promise<number | null> {
  const r = await db
    .prepare("SELECT id FROM ads_batch_jobs WHERE brand_user_id = ? AND kind = 'copy' AND config->>'source_id' = ? AND status IN ('pending', 'processing') LIMIT 1")
    .get<{ id: number }>(bid, cid);
  return r ? Number(r.id) : null;
}

/** Build the copy: every setting of the source we can send to /campaign/gmv_max/create/ (Product only).
 *  roi: the copy's ROI target (default: the source's). Hand-picked videos are copied as the same pick. */
export async function planCopy(bid: number, adv: string, cid: string, newName: string, roi?: CopyRoi | null): Promise<CopyPlan> {
  const s = await campaignState(bid, adv, cid);
  if (!s) throw new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
  if (s.status === "DELETE") throw new Error("Kempen ini sudah dipadam.");
  if (s.type !== "PRODUCT") throw new Error("Salin & Bina Semula hanya untuk kempen Produk.");
  if (s.bid_type === "NO_BID") throw new Error("Salin & Bina Semula hanya untuk kempen dengan ROI target (bukan max delivery).");
  if (!s.store_id) throw new Error("Kedai kempen ini tidak diketahui.");
  const until = await copyProtectedUntil(bid, cid);
  if (until) throw new Error(`Kempen ini hasil Salin & Bina Semula dan dilindungi sehingga ${until.split("-").reverse().join("-")}.`);
  if (await openCopyJob(bid, cid)) throw new Error(COPY_OPEN_MSG);
  const roas = copyRoas(s.roas_bid, roi?.mode, roi?.value);
  if (roas == null) throw new Error("ROI target kempen sumber tidak diketahui — tetapkan ROI target salinan.");
  const name = newName.trim();
  if (!name) throw new Error("Nama kempen diperlukan.");

  const raw = await campaignInfoRaw(bid, adv, cid);
  const notCopied: string[] = [];
  let product_mode: "ALL" | "CUSTOM";
  let spus: string[] = [];
  let identity_ids: string[] = [];
  let affiliate_posts = true;
  let items: { item_id: string; spus: string[] | null; src: { identity_info: any; video_id: string } | null }[] = [];
  if (raw) {
    product_mode = String(raw.product_specific_type ?? "") === "CUSTOMIZED_PRODUCTS" ? "CUSTOM" : "ALL";
    spus = Array.isArray(raw.item_group_ids) ? raw.item_group_ids.map(String) : [];
    identity_ids = Array.isArray(raw.identity_list) ? raw.identity_list.map((i: any) => String(i.identity_id)).filter(Boolean) : [];
    affiliate_posts = raw.affiliate_posts_enabled !== false;
    if (String(raw.product_video_specific_type ?? "") === "CUSTOM_SELECTION") {
      // The same hand-picked posts; each keeps the source's identity + video as a fallback when /gmv_max/video/get
      // does not list it (a post still held by the source campaign until it is paused).
      for (const it of Array.isArray(raw.item_list) ? raw.item_list : []) {
        const id = it?.item_id != null ? String(it.item_id) : "";
        if (!id) continue;
        const idn = it.identity_info;
        const vid = it.video_info?.video_id != null ? String(it.video_info.video_id) : "";
        items.push({
          item_id: id,
          spus: Array.isArray(it.spu_id_list) ? it.spu_id_list.map(String) : null,
          src: idn?.identity_id && idn?.identity_type && vid ? { identity_info: idn, video_id: vid } : null,
        });
      }
      // TikTok's create takes ≤50 hand-picked posts; a source made elsewhere can hold more (QASTCADE: 75). Say so.
      if (items.length > 50) notCopied.push(`Video pilihan manual: hanya 50 daripada ${items.length} disalin (had TikTok untuk kempen baharu)`);
      items = items.slice(0, 50);
      if (!items.length) notCopied.push("Video pilihan manual (salinan guna pemilihan video automatik)");
    }
  } else {
    const demo = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
    if (!demo?.demo) throw new Error("Tidak dapat membaca tetapan penuh kempen dari TikTok — sambung semula akaun iklan, kemudian cuba lagi.");
    // Demo: the products the source campaign advertised.
    const rows = await db
      .prepare(
        `SELECT DISTINCT item_group_id FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND item_group_id NOT IN ('', '-1') LIMIT 50`
      )
      .all<{ item_group_id: string }>(bid, adv, cid);
    spus = rows.map((r) => r.item_group_id);
    product_mode = spus.length ? "CUSTOM" : "ALL";
  }
  if (s.auto_budget?.auto_budget_enabled) notCopied.push("Bajet automatik (hidupkan semula pada salinan selepas dicipta)");
  if (s.promotion_days?.is_enabled) notCopied.push("Hari promosi (tetapkan semula pada salinan selepas dicipta)");

  const create: Record<string, unknown> = {
    advertiser_id: adv, type: "PRODUCT", campaign_name: name, budget: s.budget, roas_bid: roas, store_id: s.store_id,
    product_mode, spus, identity_ids, affiliate_posts, request_id: newRequestId(),
    ...(items.length ? { creative_mode: "MANUAL", items } : {}),
  };
  let plan;
  try {
    plan = await planCreate(bid, create, { copyOf: cid });
  } catch (e) {
    if (!items.length) throw e;
    // The hand-picked posts cannot be re-used as they are: copy with automatic video selection (as before WP-16).
    delete create.creative_mode;
    delete create.items;
    notCopied.push("Video pilihan manual (salinan guna pemilihan video automatik)");
    plan = await planCreate(bid, create, { copyOf: cid });
  }
  return {
    source: { campaign_id: cid, name: s.name, status: s.status, roas_bid: s.roas_bid ?? null }, create, after: plan.after,
    warnings: plan.warnings, notCopied, request: { path: plan.path, body: plan.body },
  };
}

/** Copy & Rebuild as a 2-step chain: pause the source, then create the copy (TikTok starts it active). */
export async function createCopyJob(bid: number, actor: Actor, adv: string, plan: CopyPlan, protectDays: number): Promise<number> {
  const today = new Date(Date.now() + 8 * 3600_000);
  today.setUTCDate(today.getUTCDate() + protectDays);
  const items: NewItem[] = [];
  if (plan.source.status === "ENABLE") {
    items.push({ advertiser_id: adv, object_type: "campaign", object_id: plan.source.campaign_id, object_name: plan.source.name, action: "status",
      payload: { kind: "gmv_action", action: "status", value: { operation_status: "DISABLE" }, step: "pause_source" },
      before: { operation_status: "ENABLE" }, after: { operation_status: "DISABLE" } });
  }
  items.push({ advertiser_id: adv, object_type: "campaign", object_id: null, object_name: plan.create.campaign_name, action: "create",
    payload: { kind: "gmv_create", value: plan.create, copyOf: plan.source.campaign_id, step: "create_copy" },
    before: {}, after: plan.after, warnings: plan.warnings });
  try {
    return await createJob(bid, actor, {
      platform: "gmv_max", kind: "copy", title: plan.create.campaign_name,
      config: { source_id: plan.source.campaign_id, source_name: plan.source.name, new_name: plan.create.campaign_name,
        protect_days: protectDays, protect_until: today.toISOString().slice(0, 10), not_copied: plan.notCopied,
        source_roas_bid: plan.source.roas_bid, roas_bid: plan.create.roas_bid },
      items,
    });
  } catch (e: any) {
    // ads_batch_jobs_copy_open: one open Copy & Rebuild per source campaign.
    if (String(e?.code ?? "") === "23505" || /ads_batch_jobs_copy_open/.test(String(e?.message ?? ""))) throw new Error(COPY_OPEN_MSG);
    throw e;
  }
}

/* ── Ads → Campaigns bulk bar (Manual + Smart+, across accounts) ── */

export type AdsBulkItem = { advertiser_id: string; campaign_id: string; ctype: AdsCtype };

/** The single-action planner's (action, value) for one Ads campaign under a bulk op (status / budget only). */
export function adsBulkValue(op: BulkOp, budgetNow: number | null): { action: AdsAction; value: any } {
  if (op.kind === "status") return { action: "status", value: { operation_status: op.value } };
  if (op.kind !== "budget") throw new Error("Tindakan pukal ini tiada untuk kempen Ads.");
  if (budgetNow == null) throw new Error("Bajet kempen ini ditetapkan di peringkat ad group.");
  const b = round2(apply(op.mode, budgetNow, op.value));
  if (!(b > 0)) throw new Error("Bajet baharu mesti lebih daripada 0.");
  return { action: "budget", value: { budget: b } };
}

export type AdsPreviewRow = {
  advertiser_id: string; campaign_id: string; ctype: AdsCtype; name: string; currency: string | null; action: AdsAction | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[]; error: string | null;
};

/** Plan every campaign fresh with all guards; nothing is written. Errors are per row. */
export async function previewAdsBulk(bid: number, items: AdsBulkItem[], op: BulkOp): Promise<AdsPreviewRow[]> {
  const rows: AdsPreviewRow[] = [];
  for (const x of items) {
    let name = x.campaign_id, currency: string | null = null;
    try {
      const s = await adsCampaignState(bid, x.advertiser_id, x.ctype, x.campaign_id);
      name = s.c.name; currency = s.currency;
      const { action, value } = adsBulkValue(op, s.c.budget);
      const plan = await planAdsAction(bid, x.advertiser_id, x.ctype, x.campaign_id, action, value, s);
      rows.push({ ...x, name, currency, action, before: plan.before, after: plan.after, warnings: plan.warnings, error: null });
    } catch (e: any) {
      rows.push({ ...x, name, currency, action: null, before: null, after: null, warnings: [], error: String(e?.message || e) });
    }
  }
  return rows;
}

/** The Ads bulk bar's job: one item per campaign (any of the chosen accounts), each re-planned when it runs. */
export async function createAdsBulkJob(bid: number, actor: Actor, items: (AdsBulkItem & { name: string | null })[], op: BulkOp, title: string): Promise<number> {
  return createJob(bid, actor, {
    platform: "smart_plus", kind: "bulk", title,
    config: { op, accounts: [...new Set(items.map((i) => i.advertiser_id))] },
    items: items.map((c) => ({
      advertiser_id: c.advertiser_id, object_type: "campaign", object_id: c.campaign_id, object_name: c.name,
      action: op.kind === "status" ? "status" : "budget",
      payload: { kind: "ads_bulk", op, ctype: c.ctype } as Payload,
    })),
  });
}
