import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { newRequestId } from "@/lib/adsCreate";
import { createAdsCopyJob, runJob } from "@/lib/adsBatch";
import { assetRequests, assetStepRequest } from "@/lib/adsBatchCreate";
import { COPY_LIMITS, copyAdList, copyAdgroups, copyCampaigns, ctaStepRequest, planCopy, type CopyMode } from "@/lib/adsCopy";
import { smartDraft } from "@/lib/adsToSmart";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const ID_RX = /^[\w-]{3,40}$/;
const MODE_NAME: Record<CopyMode, string> = { quick: "Salin Pantas", custom: "Salin Tersuai", adgroup: "Salin Ad Group" };

/**
 * IKLAN → Salin Iklan (key ads-copy): copy TTAM campaigns within or across ad accounts (lib/adsCopy.ts).
 *   GET  ?part=campaigns&advertiser_id=                    → the account's Manual + Smart+ campaigns (+ a fresh request id)
 *   GET  ?part=adgroups&advertiser_id=&campaign_id=&ctype= → one campaign's ad groups (Salin Ad Group)
 *   GET  ?part=ads&advertiser_id=&campaign_id=&ctype=      → its ad groups with their ads and bids (Salin Tersuai "which ads")
 *   GET  ?part=smart&advertiser_id=&campaign_id=[&adgroup_id=] → a legacy Manual campaign as a Cipta Iklan Smart+ form
 *        (lib/adsToSmart.ts; read only — the page opens Cipta Iklan with it)
 *   POST { step: "preview", … }  → every copy's exact requests. Nothing is written.
 *   POST { step: "commit",  … }  → one task run now through lib/adsBatch.ts → lib/adsWrite.ts
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  if (!ADV_RX.test(adv)) return NextResponse.json({ error: t("Pilih akaun iklan dahulu.") }, { status: 400 });
  try {
    const part = u.searchParams.get("part");
    if (part === "smart") {
      const cid = u.searchParams.get("campaign_id") ?? "";
      const gid = u.searchParams.get("adgroup_id") ?? "";
      if (!ID_RX.test(cid) || (gid && !ID_RX.test(gid))) return NextResponse.json({ error: t("Pilih kempen dahulu.") }, { status: 400 });
      return NextResponse.json(await smartDraft(bid, adv, cid, gid || null), { headers: { "Cache-Control": "no-store" } });
    }
    if (part === "adgroups" || part === "ads") {
      const cid = u.searchParams.get("campaign_id") ?? "";
      if (!ID_RX.test(cid)) return NextResponse.json({ error: t("Pilih kempen dahulu.") }, { status: 400 });
      const ctype = u.searchParams.get("ctype") === "SMART" ? "SMART" : "MANUAL";
      const out = part === "ads" ? { groups: await copyAdList(bid, adv, ctype, cid) } : { adgroups: await copyAdgroups(bid, adv, ctype, cid) };
      return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
    }
    const c = await copyCampaigns(bid, adv);
    return NextResponse.json(
      { ...c, error: c.error ? serverText(c.error) : null, rid: newRequestId(), limits: COPY_LIMITS, gate: await writeGate(bid, "smart_plus", "ttam:campaign:copy") },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (b?.step !== "preview" && b?.step !== "commit") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const commit = b.step === "commit";
  const rid = String(b?.base_rid ?? "");

  // Same confirmed copy twice (double click / two tabs) → the task that already exists.
  const dup = commit && /^\d{10,19}$/.test(rid)
    ? await db
        .prepare(
          `SELECT id FROM ads_batch_jobs WHERE brand_user_id = ? AND kind = 'copy' AND platform = 'smart_plus'
              AND config->>'ads_copy' = 'true' AND config->>'base_rid' = ? ORDER BY id DESC LIMIT 1`
        )
        .get<{ id: number }>(bid, rid)
    : null;
  if (dup) return NextResponse.json(await finish(bid, Number(dup.id), actor, true));

  let plan;
  try {
    plan = await planCopy(bid, b);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const mode: CopyMode = b.mode === "custom" || b.mode === "adgroup" ? b.mode : "quick";
  const status = b.status === "ENABLE" ? "ENABLE" : "DISABLE";
  const cleanup = b.cleanup !== false;
  const gate = await writeGate(bid, "smart_plus", "ttam:campaign:copy");
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: "create", before: {}, after: { operation_status: status, budget: plan.budget },
    currency: plan.currency, lifetime: plan.lifetime,
  }, t);
  const n = plan.units.length;
  const accounts = new Set(plan.units.map((u) => u.adv)).size;
  const cross = plan.units.some((u) => u.adv !== plan.source.advertiser_id);
  const media = plan.assets.filter((a) => a.kind !== "identity").length;
  const idents = plan.assets.length - media;
  const warnings = [
    t("Salin Iklan membuat {n} salinan dalam {a} akaun iklan, satu demi satu. Salinan yang gagal tidak menghentikan salinan lain.", { n, a: accounts }),
    ...(cross ? [t("Akaun sasaran mesti ada Pixel yang sama (nama sama) — sediakan dahulu sebelum menyalin.")] : []),
    ...(media ? [t("{n} video/imej disalin dahulu ke akaun lain (muat naik melalui URL) sebelum salinan yang menggunakannya.", { n: media })] : []),
    ...(idents ? [t("{n} identiti tersuai dicipta dahulu dalam akaun sasaran sebelum salinan yang menggunakannya.", { n: idents })] : []),
    ...(plan.ctas.length ? [t("{n} set CTA dinamik dicipta semula dalam akaun lain sebelum iklan yang menggunakannya.", { n: plan.ctas.length })] : []),
    t("Salinan yang sudah dihantar tidak boleh dibatalkan."),
    ...plan.warnings.map((w) => serverText(w)),
    ...access.notes,
  ];

  if (!commit) {
    const assets = [];
    for (const a of plan.assets) {
      if (a.kind === "identity") {
        // The avatar upload, then the identity create.
        const [up, r] = await assetRequests(bid, a);
        assets.push({ advertiser_id: a.adv, advertiser_name: a.adv_name, kind: a.kind, name: r.name, path: r.path, body: r.body, library: false, cover: false, pre: up });
        continue;
      }
      const r = await assetStepRequest(bid, a, false);
      assets.push({ advertiser_id: a.adv, advertiser_name: a.adv_name, kind: a.kind, name: r.name, path: r.path, body: r.body, library: a.lib != null, cover: !!a.cover });
    }
    const ctas = [];
    for (const c of plan.ctas) {
      const r = await ctaStepRequest(bid, c, false);
      ctas.push({ advertiser_id: c.adv, advertiser_name: c.adv_name, name: r.name, path: r.path, body: r.body });
    }
    return NextResponse.json({
      gate, access: { decision: access.decision, reason: access.reason }, warnings, currency: plan.currency, source: plan.source,
      copies: plan.units.map((u) => ({
        copy: u.copy, advertiser_id: u.adv, advertiser_name: u.adv_name, ctype: u.ctype, source_name: u.source_name, name: u.name,
        existing: u.existing, adgroups: u.adgroups, ads: u.ads, identity: u.identity, pixel: u.pixel,
        requests: u.steps.map((s) => ({ step: s.step, name: s.kind === "finish" ? t(s.name) : s.name, path: s.path, body: s.body, note: s.note ? t(s.note) : null })),
      })),
      assets, ctas, items: plan.items, base_rid: rid,
      identity: plan.identity.map((x) => ({ ...x, items: x.items.map((i) => ({ ...i, source: serverText(i.source), reason: serverText(i.reason) })) })),
      pages: plan.pages.map((x) => ({ ...x, items: x.items.map((i) => ({ ...i, reason: serverText(i.reason) })) })),
      blocked: plan.blocked, skipped: plan.skipped,
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (plan.blocked) return NextResponse.json({ error: t("Lengkapkan setiap baris bertanda dalam Semakan identiti dan Semakan halaman dahulu.") }, { status: 400 });
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal")
    return NextResponse.json({ error: t("Cipta iklan perlu dibuat oleh brand sendiri buat masa ini.") }, { status: 403 });
  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Dikunci") }, { status: 403 });

  const names = [...new Set(plan.units.map((u) => u.source_name))];
  const title = `${MODE_NAME[mode]} · ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ""} · ${n} salinan`;
  const jobId = await createAdsCopyJob(bid, actor, plan, { title, mode, base_rid: rid, status, cleanup });
  return NextResponse.json({ ...(await finish(bid, jobId, actor, false)), mode: gate.mode, demo: gate.demo, warnings });
}

/** Run the task now (the page keeps it running if this call ends first) and answer with its items. */
async function finish(bid: number, jobId: number, actor: { id: number; name: string; role: string }, reused: boolean) {
  await runJob(bid, jobId, actor, 45_000);
  const items = await db
    .prepare(
      `SELECT i.seq, i.advertiser_id, i.object_type, i.object_id, i.object_name, i.status, i.error, i.result, i.payload->>'copy' AS copy, i.payload->>'step' AS step
         FROM ads_batch_items i WHERE i.job_id = ? AND i.brand_user_id = ? ORDER BY i.seq`
    )
    .all<{ seq: number; advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; result: unknown; copy: string | null; step: string | null }>(jobId, bid);
  return { job_id: jobId, reused, items: items.map((i) => ({ ...i, copy: i.copy == null ? null : Number(i.copy), error: i.error ? serverText(i.error) : null })) };
}
