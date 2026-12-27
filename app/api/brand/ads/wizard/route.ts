import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";

/** Write-allowlist keys per ad type (lib/adsWrite.ts LIVE_ACTIONS): Manual = the three TTAM creates; Smart+ = its own. */
const MANUAL_KEYS = ["ttam:campaign:create", "ttam:adgroup:create", "ttam:ad:create"];
/** Every write a Smart+ create can make: the chain, its CTA / cover steps, "Hidupkan selepas dicipta" and the clean-up delete. */
const SMART_KEYS = [
  "smart_plus:campaign:create", "smart_plus:adgroup:create", "smart_plus:ad:create", "ttam:asset:create", "ttam:asset:upload_cover",
  "smart_plus:campaign:status", "smart_plus:campaign:delete",
];
import { decideAccess } from "@/lib/adsAccess";
import { createWizardJob, runJob } from "@/lib/adsBatch";
import { newRequestId } from "@/lib/adsCreate";
import { manualSunset } from "@/lib/adsSunset";
import { planWizard, startRequest, wizardContext, wizardLookup, wizStepRequest, type LookupPart } from "@/lib/adsWizard";
import { LIB_PH, resolveLibraryPicks } from "@/lib/adsVideos";
import { assetStepRequest, type BatchAsset } from "@/lib/adsBatchCreate";
import { smartQuotaWarnings } from "@/lib/adsSmartQuota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const PARTS: LookupPart[] = ["regions", "languages", "interests", "posts", "videos", "images", "music", "library", "vbo"];
const NO_CHAIN = { campaign_id: null, adgroup_id: null, ad_id: null, cta_id: null, covers: {}, rehearsal: true };

/**
 * IKLAN → Cipta Iklan (key ads-create): the 5-step Create Ad wizard (lib/adsWizard.ts).
 *   GET  ?advertiser_id[&fresh=1]                  → identities, pixels, pages, apps, audiences, write gate, request IDs
 *   GET  ?advertiser_id&part=<lookup>&…            → one picker page (regions/languages/interests/posts/videos/images/music)
 *   GET  ?part=templates[&kind=full|targeting]     → this brand's saved templates
 *   POST { step: "preview", value }                → the exact requests (placeholder IDs), summary, warnings. Nothing is written.
 *   POST { step: "commit",  value }                → one task (Tasks & Logs) run now through lib/adsBatch.ts → lib/adsWrite.ts
 *   POST { step: "save_template", kind, name, payload } / { step: "rename_template", id, name } / { step: "delete_template", id }
 * Reads happen only when a person opens the page / a picker. Writes only on "Hantar".
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const part = u.searchParams.get("part") ?? "";
  if (part === "templates") {
    const kind = u.searchParams.get("kind");
    const rows = await db
      .prepare(
        `SELECT id, kind, name, payload, created_by_name, created_at FROM ads_templates
          WHERE brand_user_id = ? AND (?::text IS NULL OR kind = ?::text) ORDER BY created_at DESC LIMIT 200`
      )
      .all(bid, kind === "full" || kind === "targeting" ? kind : null, kind === "full" || kind === "targeting" ? kind : null);
    return NextResponse.json({ templates: rows }, { headers: { "Cache-Control": "no-store" } });
  }
  const adv = u.searchParams.get("advertiser_id") ?? "";
  if (!ADV_RX.test(adv)) return NextResponse.json({ error: t("Pilih akaun iklan dahulu.") }, { status: 400 });
  try {
    if (part) {
      if (!PARTS.includes(part as LookupPart)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
      const q: Record<string, string> = {};
      for (const [k, v] of u.searchParams) if (k !== "part" && k !== "advertiser_id") q[k] = v.slice(0, 200);
      return NextResponse.json(await wizardLookup(bid, adv, part as LookupPart, q), { headers: { "Cache-Control": "no-store" } });
    }
    const c = await wizardContext(bid, adv, u.searchParams.get("fresh") === "1");
    if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
    return NextResponse.json({
      ...c, errors: c.errors.map((e) => serverText(e)), gate: await writeGate(bid, "smart_plus", "smart_plus:campaign:create"),
      gates: { SMART_PLUS: await writeGate(bid, "smart_plus", SMART_KEYS), MANUAL: await writeGate(bid, "smart_plus", MANUAL_KEYS) }, sunset: await manualSunset(bid, c.source === "demo"),
      rid: { campaign: newRequestId(), adgroup: newRequestId() },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };

  if (b?.step === "save_template") {
    const kind = b?.kind === "targeting" ? "targeting" : "full";
    const name = String(b?.name ?? "").trim().slice(0, 120);
    if (!name) return NextResponse.json({ error: t("Beri nama templat.") }, { status: 400 });
    const payload = JSON.stringify(b?.payload ?? {});
    if (payload.length > 200_000) return NextResponse.json({ error: t("Templat terlalu besar.") }, { status: 400 });
    const n = await db.prepare("SELECT COUNT(*)::int AS n FROM ads_templates WHERE brand_user_id = ?").get<{ n: number }>(bid);
    if ((n?.n ?? 0) >= 200) return NextResponse.json({ error: t("Had 200 templat dicapai — padam yang lama dahulu.") }, { status: 400 });
    const row = await db
      .prepare(
        `INSERT INTO ads_templates (brand_user_id, kind, name, payload, created_by, created_by_name)
         VALUES (?, ?, ?, ?::text::jsonb, ?, ?) RETURNING id`
      )
      .get<{ id: number }>(bid, kind, name, payload, me.id, me.name);
    return NextResponse.json({ ok: true, id: row?.id ?? null });
  }
  if (b?.step === "rename_template") {
    const id = Number(b?.id);
    const name = String(b?.name ?? "").trim().slice(0, 120);
    if (!Number.isFinite(id) || id <= 0) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    if (!name) return NextResponse.json({ error: t("Beri nama templat.") }, { status: 400 });
    const row = await db.prepare("UPDATE ads_templates SET name = ? WHERE id = ? AND brand_user_id = ? RETURNING id").get<{ id: number }>(name, id, bid);
    if (!row) return NextResponse.json({ error: t("Templat tidak dijumpai.") }, { status: 404 });
    return NextResponse.json({ ok: true });
  }
  if (b?.step === "delete_template") {
    const id = Number(b?.id);
    if (!Number.isFinite(id) || id <= 0) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    await db.prepare("DELETE FROM ads_templates WHERE id = ? AND brand_user_id = ?").run(id, bid);
    return NextResponse.json({ ok: true });
  }

  const commit = b?.step === "commit";
  // Same confirmed form twice (double click / two tabs) → the task that already exists, not a second campaign.
  const rid = String(b?.value?.rid?.campaign ?? "");
  const dup = commit && /^\d{10,19}$/.test(rid)
    ? await db
        .prepare(
          `SELECT id FROM ads_batch_jobs
            WHERE brand_user_id = ? AND kind = 'create' AND platform = 'smart_plus' AND config->>'wizard' = 'true'
              AND config->'value'->'rid'->>'campaign' = ?
            ORDER BY id DESC LIMIT 1`
        )
        .get<{ id: number }>(bid, rid)
    : null;
  if (dup) return NextResponse.json(await finish(bid, Number(dup.id), actor, t, true));
  let plan;
  let libAssets: BatchAsset[] = [];
  let libFlagged: { name: string; note: string }[] = [];
  try {
    // Pustaka Video picks not yet in the account (VCOPY_LIB<id>) → upload steps before the campaign.
    const lib = await resolveLibraryPicks(bid, b?.value ?? {});
    libFlagged = lib.flagged;
    // The preview checks identities, pixel, pages and the name with TikTok; the commit re-checks (a person may wait a while).
    const planned = await planWizard(bid, lib.value, { check: true });
    plan = planned;
    // Only uploads an ad still uses (e.g. a Spark-code identity drops videos).
    libAssets = lib.assets.filter((a) => planned.value.creative.videos.some((x) => x.video_id === `${LIB_PH}${a.lib}`));
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "smart_plus", plan.value.ad_type === "MANUAL" ? MANUAL_KEYS : SMART_KEYS);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: "create", before: plan.before, after: { ...plan.after, budget: plan.access.budget },
    currency: plan.currency, lifetime: plan.access.lifetime,
  }, t);
  const warnings = [
    ...(libAssets.length ? [libAssets.length === 1
      ? t("1 video Pustaka Video belum ada dalam akaun iklan ini — ia dimuat naik dahulu (melalui URL), kemudian iklan menggunakannya.")
      : t("{n} video Pustaka Video belum ada dalam akaun iklan ini — ia dimuat naik dahulu (melalui URL), kemudian iklan menggunakannya.", { n: libAssets.length })] : []),
    ...libFlagged.map((f) => t("{name} tidak patuh spesifikasi video TikTok ({note}) — TikTok mungkin menolak iklan ini.", { name: f.name, note: serverText(f.note) ?? f.note })),
    ...plan.warnings.map((w) => serverText(w) ?? w),
    // Smart+ active-campaign quota of this account (read only — a warning, never a block).
    ...(plan.value.ad_type === "SMART_PLUS"
      ? (await smartQuotaWarnings(bid, [{ adv: plan.value.advertiser_id, name: plan.value.advertiser_id, on: plan.value.campaign.enable }]))
          .map((w) => serverText(w) ?? w)
      : []),
    ...access.notes,
  ];
  if (!commit) {
    const requests = [];
    for (const a of libAssets) {
      const r = await assetStepRequest(bid, a, false);
      requests.push({ step: `vcopy:${a.src}`, kind: "asset", name: t("Muat naik video: {n}", { n: r.name }), path: r.path, body: r.body,
        note: t("Video Pustaka Video ke akaun iklan ini — pautan fail ditandatangani semasa langkah ini dijalankan.") });
    }
    for (const s of plan.steps) {
      const r = await wizStepRequest(bid, plan, s.step, NO_CHAIN, false);
      requests.push({ step: s.step, kind: s.kind, name: r.name, path: r.path, body: r.body, note: s.note ? t(s.note) : null });
    }
    if (plan.value.campaign.enable) {
      const r = startRequest(plan);
      requests.push({ step: r.step, kind: r.kind, name: t(r.name), path: r.path, body: r.body, note: t("Dihantar selepas semua langkah di atas berjaya.") });
    }
    return NextResponse.json({
      after: plan.after, warnings, access: { decision: access.decision, reason: access.reason }, gate,
      requests, value: plan.value, currency: plan.currency, source: plan.source, tz: plan.tz,
    });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal")
    return NextResponse.json({ error: t("Cipta iklan perlu dibuat oleh brand sendiri buat masa ini.") }, { status: 403 });
  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Dikunci") }, { status: 403 });

  const jobId = await createWizardJob(bid, actor, plan, libAssets);
  return NextResponse.json({ ...(await finish(bid, jobId, actor, t, false)), mode: gate.mode, demo: gate.demo, warnings });
}

/** Run the task now (the page keeps it running if this call ends first) and answer with its items. */
async function finish(bid: number, jobId: number, actor: { id: number; name: string; role: string }, t: (s: string) => string, reused: boolean) {
  await runJob(bid, jobId, actor, 45_000);
  const items = await db
    .prepare(
      `SELECT i.seq, i.object_type, i.object_id, i.object_name, i.status, i.error, i.result
         FROM ads_batch_items i WHERE i.job_id = ? AND i.brand_user_id = ? ORDER BY i.seq`
    )
    .all<{ seq: number; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; result: unknown }>(jobId, bid);
  return { job_id: jobId, reused, items: items.map((i) => ({ ...i, error: i.error ? serverText(i.error) : null })) };
}
