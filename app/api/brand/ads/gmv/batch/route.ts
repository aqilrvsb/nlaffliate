import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { writeGate, writeKey } from "@/lib/adsWrite";
import { newRequestId, planCreateMany } from "@/lib/adsCreate";
import { MAX_BATCH_PRODUCTS, MAX_PLANS, createBatchCreateJob } from "@/lib/adsBatch";
import { decideAccess } from "@/lib/adsAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Batch Create (GMV Max, Product): many campaigns of one ad account and shop, one per plan.
 *   POST { step: "preview" | "commit", advertiser_id, store_id, global, plans[] }
 *     global: identity_ids, affiliate_posts, schedule ("continuous" | "window"), start_local, end_local, promotion_days
 *     plans:  { key, name, spus[], budget, roas_bid }  (1–MAX_PLANS plans, ≤ MAX_BATCH_PRODUCTS products, a product in one plan only)
 *   preview → every plan checked against TikTok now (shared reads, nothing written): after, warnings, exact request
 *             or the plan's error; plus the gate.
 *   commit  → every plan re-checked; when all pass, ONE task (Tasks & Logs → Batch Tasks) with one item per plan.
 *             The task runs in the background (page + /api/cron/ads-batch), each plan through lib/adsWrite.ts
 *             (dry_run = audited only). Nothing is held open here.
 * The shop's products, identities and suggestions come from GET /api/brand/ads/gmv/create (same reads as Create).
 */
const SPU_RX = /^[\w-]{3,40}$/;
const KEY_RX = /^[\w-]{1,40}$/;

type PlanIn = { key: string; name: string; spus: string[]; budget: number; roas_bid: number };

function parse(b: any): { adv: string; store: string; global: any; plans: PlanIn[] } | string {
  const adv = String(b?.advertiser_id ?? "");
  const store = String(b?.store_id ?? "");
  if (!adv || !store) return "Permintaan tidak sah.";
  const raw = Array.isArray(b?.plans) ? b.plans : [];
  if (!raw.length) return "Tambah sekurang-kurangnya satu pelan.";
  if (raw.length > MAX_PLANS) return "Maksimum 100 pelan dalam satu batch.";
  const plans: PlanIn[] = [];
  const keys = new Set<string>();
  for (const p of raw) {
    const key = String(p?.key ?? "");
    if (!KEY_RX.test(key) || keys.has(key)) return "Permintaan tidak sah.";
    keys.add(key);
    const spus = Array.isArray(p?.spus) ? [...new Set<string>(p.spus.map((x: unknown) => String(x)))] : [];
    if (spus.some((s) => !SPU_RX.test(s))) return "Permintaan tidak sah.";
    plans.push({ key, name: String(p?.name ?? "").trim(), spus, budget: Number(p?.budget), roas_bid: Number(p?.roas_bid) });
  }
  if (new Set(plans.flatMap((p) => p.spus)).size > MAX_BATCH_PRODUCTS) return "Maksimum 300 produk dalam satu batch.";
  const g = b?.global ?? {};
  return { adv, store, plans, global: {
    identity_ids: Array.isArray(g.identity_ids) ? g.identity_ids.map((x: unknown) => String(x)).slice(0, 20) : [],
    affiliate_posts: g.affiliate_posts !== false,
    schedule: g.schedule === "window" ? "window" : "continuous",
    start_local: g.schedule === "window" ? String(g.start_local ?? "") : "",
    end_local: g.schedule === "window" ? String(g.end_local ?? "") : "",
    promotion_days: g.promotion_days?.is_enabled ? g.promotion_days : { is_enabled: false },
  } };
}

/** Rules across plans: a product sits in one plan only (two campaigns can't share it); names are unique. */
function crossErrors(plans: PlanIn[]): Map<string, string> {
  const out = new Map<string, string>();
  const owner = new Map<string, string>();
  const names = new Map<string, string>();
  for (const p of plans) {
    for (const s of p.spus) {
      if (owner.has(s) && owner.get(s) !== p.key) out.set(p.key, "Produk ini sudah ada dalam pelan lain dalam batch ini.");
      else owner.set(s, p.key);
    }
    const n = p.name.toLowerCase();
    if (n && names.has(n)) out.set(p.key, "Nama kempen berulang dalam batch ini.");
    else if (n) names.set(n, p.key);
  }
  return out;
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  const p = parse(b);
  if (typeof p === "string") return NextResponse.json({ error: t(p) }, { status: 400 });

  // One request_id per plan (TikTok's idempotency key), kept by the task so a retry can't create twice.
  const ids = new Set<string>();
  const values = p.plans.map((pl) => {
    let rid = newRequestId();
    while (ids.has(rid)) rid = newRequestId();
    ids.add(rid);
    return {
      advertiser_id: p.adv, store_id: p.store, type: "PRODUCT", campaign_name: pl.name, budget: pl.budget, roas_bid: pl.roas_bid,
      product_mode: "CUSTOM", spus: pl.spus, creative_mode: "AUTO", ...p.global, status_after: "ENABLE", request_id: rid,
    };
  });
  const cross = crossErrors(p.plans);
  const planned = await planCreateMany(bid, values);
  const results = [];
  for (let i = 0; i < p.plans.length; i++) {
    const pl = p.plans[i];
    const r = planned[i];
    let error = cross.get(pl.key) ?? r.error;
    let notes: string[] = [];
    if (!error && r.plan) {
      const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
        platform: "gmv_max", action: "create", before: r.plan.before, after: r.plan.after, currency: r.plan.ctx.currency,
      }, t);
      // A marketer's create needs the brand's approval one campaign at a time (Create Campaign), not in a batch.
      if (access.decision === "deny") error = access.reason;
      else if (access.decision === "proposal") error = "Kempen ini perlukan kelulusan brand — guna Cipta Kempen untuk menghantar cadangan.";
      notes = access.notes;
    }
    results.push({
      key: pl.key, name: pl.name, ok: !error,
      error: error ? t(error) : null,
      after: r.plan?.after ?? null,
      warnings: r.plan ? [...r.plan.warnings.map((w) => t(w)), ...notes] : [],
      request: r.plan ? { path: r.plan.path, body: r.plan.body } : null,
    });
  }
  const gate = await writeGate(bid, "gmv_max",
    planned.filter((x) => x.plan).map((x) => writeKey({ platform: "gmv_max", objectType: "campaign", action: "create", body: x.plan!.body })));
  const first = planned.find((x) => x.plan)?.plan;
  const meta = { currency: first?.ctx.currency ?? "MYR", tz: first?.ctx.tz ?? null, source: first?.ctx.source ?? null };

  if (b?.step !== "commit") return NextResponse.json({ results, gate, ...meta });

  const bad = results.filter((r) => !r.ok).length;
  if (bad) return NextResponse.json({ error: t("{n} pelan ada ralat — betulkan atau buang dahulu.", { n: bad }), results, gate, ...meta }, { status: 400 });
  if (!gate.allowed) return NextResponse.json({ error: t(gate.reason ?? "Kawalan iklan tidak dibenarkan."), results, gate, ...meta }, { status: 403 });

  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const store = String(first?.after?.store ?? p.store);
  const jobId = await createBatchCreateJob(bid, actor, p.adv, store, p.plans.map((pl, i) => ({
    name: pl.name, value: values[i], after: planned[i].plan!.after, warnings: planned[i].plan!.warnings,
  })));
  return NextResponse.json({ job_id: jobId, total: p.plans.length, results, gate, ...meta });
}
