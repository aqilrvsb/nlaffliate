import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { createTtamCreateJob, runJob } from "@/lib/adsBatch";
import { newRequestId } from "@/lib/adsCreate";
import { planTtamCreate, stepRequest, ttamCreateContext, ttamPosts } from "@/lib/adsTtamCreate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const ID_RX = /^[\w-]{3,80}$/;

/**
 * IKLAN → Ads → Campaigns → "Cipta kempen" (TTAM / Manual, Spark Ads; lib/adsTtamCreate.ts).
 *   GET  ?advertiser_id                                       → account, currency, identities, write gate, request IDs
 *   GET  ?advertiser_id&part=posts&identity_id&identity_type&cursor → one page of the identity's posts
 *   POST { step: "preview", value }  → the 3 exact requests (placeholder IDs), summary, warnings. Nothing is written.
 *   POST { step: "commit",  value }  → one task (Tasks & Logs): campaign → ad group → ad (→ start), run now through
 *                                      lib/adsBatch.ts → lib/adsWrite.ts (dry_run = audited only).
 * Reads happen only when a person opens the dialog / picks an identity. Writes only on "Sahkan".
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  if (!ADV_RX.test(adv)) return NextResponse.json({ error: t("Pilih akaun iklan dahulu.") }, { status: 400 });
  if (u.searchParams.get("part") === "posts") {
    const iid = u.searchParams.get("identity_id") ?? "";
    const type = u.searchParams.get("identity_type") === "BC_AUTH_TT" ? "BC_AUTH_TT" : "TT_USER";
    if (!ID_RX.test(iid)) return NextResponse.json({ error: t("Pilih akaun TikTok (identiti) untuk iklan.") }, { status: 400 });
    const c = await ttamCreateContext(bid, adv);
    const ident = c?.identities.find((i) => i.identity_id === iid && i.identity_type === type);
    if (!ident) return NextResponse.json({ error: t("Identiti ini tiada dalam akaun iklan ini.") }, { status: 400 });
    try {
      return NextResponse.json(await ttamPosts(bid, adv, ident, u.searchParams.get("cursor")), { headers: { "Cache-Control": "no-store" } });
    } catch (e: any) {
      return NextResponse.json({ error: t(String(e?.message || e)) }, { status: 502 });
    }
  }
  const c = await ttamCreateContext(bid, adv);
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  return NextResponse.json({
    ...c, error: c.error ? t(c.error) : null, gate: await writeGate(bid, "smart_plus", ["ttam:campaign:create", "ttam:adgroup:create", "ttam:ad:create"]),
    rid: { campaign: newRequestId(), adgroup: newRequestId() },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const commit = b?.step === "commit";
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  // Same confirmed form twice (double click / two tabs) → the task that already exists, not a second campaign.
  const rid = String(b?.value?.rid?.campaign ?? "");
  const dup = commit && /^\d{10,19}$/.test(rid)
    ? await db
        .prepare(
          `SELECT j.id FROM ads_batch_jobs j JOIN ads_batch_items i ON i.job_id = j.id AND i.seq = 1
            WHERE j.brand_user_id = ? AND j.kind = 'create' AND j.platform = 'smart_plus'
              AND i.payload->>'kind' = 'ttam_create' AND i.payload->'value'->'rid'->>'campaign' = ?
            ORDER BY j.id DESC LIMIT 1`
        )
        .get<{ id: number }>(bid, rid)
    : null;
  if (dup) return NextResponse.json(await finish(bid, Number(dup.id), actor, t, true));
  let plan;
  try {
    // The preview confirms identity, post and name with TikTok; the commit re-checks the same (a person may wait a while).
    plan = await planTtamCreate(bid, b?.value ?? {}, { check: true });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "smart_plus", ["ttam:campaign:create", "ttam:adgroup:create", "ttam:ad:create"]);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: "create", before: plan.before, after: plan.after, currency: plan.currency,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];
  if (!commit) {
    return NextResponse.json({
      after: plan.after, warnings, access: { decision: access.decision, reason: access.reason }, gate,
      requests: plan.steps.map((s) => {
        const r = stepRequest(plan, s.step, {});
        return { step: s.step, path: r.path, body: r.body };
      }),
      value: plan.value, currency: plan.currency, source: plan.source,
    });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal")
    return NextResponse.json({ error: t("Cipta kempen TTAM perlu dibuat oleh brand sendiri buat masa ini.") }, { status: 403 });
  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Dikunci") }, { status: 403 });

  const jobId = await createTtamCreateJob(bid, actor, plan);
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
  return { job_id: jobId, reused, items: items.map((i) => ({ ...i, error: i.error ? t(i.error) : null })) };
}
