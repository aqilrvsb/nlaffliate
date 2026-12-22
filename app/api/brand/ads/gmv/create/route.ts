import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { writeGate, writeKey } from "@/lib/adsWrite";
import {
  createContext, createdToday, listIdentities, listPosts, listProducts, listStores, newRequestId, planCreate, productPage, recommendNew, shopUsage,
} from "@/lib/adsCreate";
import { createCreateJob, runJob } from "@/lib/adsBatch";
import { claimLiveCreate, dropCardIdentities, releaseLiveCreate } from "@/lib/liveCardCreate";

/** Per promotion type: is creating one open for this brand (live brands send only proven actions)? */
async function typeGates(bid: number) {
  const [LIVE, PRODUCT] = await Promise.all([
    writeGate(bid, "gmv_max", "gmv_max:campaign:create_live"),
    writeGate(bid, "gmv_max", "gmv_max:campaign:create_product"),
  ]);
  return { LIVE, PRODUCT };
}
import { createProposal, decideAccess } from "@/lib/adsAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * "Kempen baharu" (GMV Max create wizard).
 *   GET  ?advertiser_id&part=stores                         → the account's shops (eligibility, exclusive authorisation)
 *   GET  ?advertiser_id&part=store&store_id&type            → identities, (Product) products + shop usage, recommendation
 *   GET  ?advertiser_id&part=recommend&store_id&type&identity_id|spus  → TikTok's ROI target + budget for that choice
 *   GET  ?advertiser_id&part=posts&store_id&spus&keyword    → posts for Manual creative selection (video/get)
 *   POST { step: "preview" | "commit", value }              → before → after, warnings, exact request.
 *        commit = a single-item task in Tasks & Logs (create, then "pause" when chosen), run now through
 *        lib/adsBatch.ts → lib/adsWrite.ts; the answer carries the create's result and the task id.
 * Reads happen only when a person opens a step. Writes only on "Sahkan" (dry_run = audited only).
 */
const SPU_RX = /^[\w-]{3,40}$/;
const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const part = u.searchParams.get("part") ?? "stores";
  const got = await createContext(bid, adv);
  if (!got) {
    // An account the brand owns but with no shop matched (e.g. TTAM-only): not an error — there is just no shop.
    const own = /^\d{5,25}$/.test(adv)
      ? await db
          .prepare(
            `SELECT MAX(advertiser_name) AS advertiser_name, MAX(COALESCE(currency, 'MYR')) AS currency FROM tiktok_ads_links
              WHERE brand_user_id = ? AND advertiser_id = ? AND (selected OR ttam_linked) HAVING COUNT(*) > 0`
          )
          .get<{ advertiser_name: string | null; currency: string }>(bid, adv)
      : null;
    if (!own) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
    return NextResponse.json({
      source: "none", reason: "no_shop", advertiser_name: own.advertiser_name ?? adv, currency: own.currency, stores: [],
      note: t("Tiada kedai TikTok Shop dipadankan dengan akaun iklan ini — akaun GMV Max dipadankan ikut kedai. Sambung TikTok Shop di tab Sambungan."),
      gate: await writeGate(bid, "gmv_max"), gates: await typeGates(bid),
    });
  }
  const { ctx: c, conn, link } = got;
  const info = { ...c, note: c.note ? t(c.note) : null, gate: await writeGate(bid, "gmv_max"), gates: await typeGates(bid) };
  if (c.source === "none") return NextResponse.json({ ...info, stores: [] });
  try {
    const stores = await listStores(bid, adv, conn, link);
    if (part === "stores") return NextResponse.json({ ...info, stores, request_id: newRequestId(), today: await createdToday(bid) });
    const type = u.searchParams.get("type") === "PRODUCT" ? "PRODUCT" : "LIVE";
    const store = stores.find((s) => s.store_id === (u.searchParams.get("store_id") ?? ""));
    if (!store || !store.usable) return NextResponse.json({ error: t("Kedai ini tidak layak untuk GMV Max.") }, { status: 400 });
    const spus = (u.searchParams.get("spus") ?? "").split(",").map((x) => x.trim()).filter((x) => SPU_RX.test(x)).slice(0, 50);
    if (part === "posts") {
      const keyword = (u.searchParams.get("keyword") ?? "").trim().slice(0, 100);
      return NextResponse.json({ posts: await listPosts(bid, adv, conn, store, spus, keyword) });
    }
    if (part === "products") {
      // One more page of the shop's products, or a search over all of them (name or exact SPU ID).
      const keyword = (u.searchParams.get("keyword") ?? "").trim().slice(0, 100);
      return NextResponse.json(await productPage(bid, adv, conn, store, { page: Number(u.searchParams.get("page") ?? 1), keyword }));
    }
    if (part === "recommend") {
      const identity = u.searchParams.get("identity_id");
      return NextResponse.json({ recommend: await recommendNew(bid, adv, conn, store, type, identity && SPU_RX.test(identity) ? identity : null, spus) });
    }
    // part === "store": everything step 2 needs, read in sequence (pool-friendly).
    const identities = await listIdentities(bid, adv, conn, store);
    if (type === "LIVE") return NextResponse.json({ ...info, store, identities });
    const usage = await shopUsage(bid, adv, conn, store);
    const pl = await listProducts(bid, adv, conn, store);
    const recommend = await recommendNew(bid, adv, conn, store, "PRODUCT", null, []);
    return NextResponse.json({
      ...info, store, identities, products: pl.products, products_total_page: pl.total_page, products_total: pl.total, usage, recommend,
    });
  } catch {
    return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.") }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  let plan;
  try {
    plan = await planCreate(bid, b?.value ?? {});
  } catch (e: any) {
    return NextResponse.json({ error: t(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action: "create", body: plan.body }));
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "gmv_max", action: "create", before: plan.before, after: plan.after, currency: plan.ctx.currency,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];
  if (b?.step !== "commit") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason },
      request: { path: plan.path, body: plan.body }, gate, recommend: plan.recommend,
      currency: plan.ctx.currency, tz: plan.ctx.tz, source: plan.ctx.source,
    });
  }
  const adv = String(plan.body.advertiser_id);
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  if (access.decision === "proposal") {
    const pid = await createProposal({
      bid, marketer: { id: me.id, name: me.name }, platform: "gmv_max", advertiserId: adv, objectType: "campaign", objectId: null,
      objectName: plan.objectName, action: "create", value: b?.value ?? {}, before: plan.before, after: plan.after, warnings: plan.warnings,
      reason: access.reason, currency: plan.ctx.currency,
    });
    return NextResponse.json({ result: { status: "proposed", proposal_id: pid }, before: plan.before, after: plan.after, warnings });
  }
  // One LIVE create per TikTok account at a time (this page and LIVE Sekarang → "Cipta kempen"): a second
  // create for the same account within 10 minutes is refused; released when no campaign was made.
  const il = plan.body.shopping_ads_type === "LIVE" && Array.isArray(plan.body.identity_list) ? (plan.body.identity_list as any[]) : [];
  const liveId = il[0]?.identity_id ? String(il[0].identity_id) : "";
  if (liveId && !(await claimLiveCreate(bid, liveId)))
    return NextResponse.json({ error: t("Kempen LIVE untuk akaun TikTok ini sedang dicipta atau baru dicipta. Tunggu 10 minit, kemudian muat semula.") }, { status: 409 });
  // A single-item task (Tasks & Logs → Batch Tasks), run now: the item is re-planned fresh and written
  // through runWrite (gate, limiter, audit with the task's batch_id).
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const value = { ...(b?.value ?? {}), request_id: String(plan.body.request_id) };
  let jobId: number;
  try {
    jobId = await createCreateJob(bid, actor, adv, plan.objectName, value, plan.pauseAfter);
  } catch (e) {
    // No task was made, so nothing can create the campaign: free the account at once.
    if (liveId) await releaseLiveCreate(bid, liveId).catch(() => {});
    throw e;
  }
  await runJob(bid, jobId, actor, 40_000);
  const items = await db
    .prepare(
      `SELECT i.status, i.error, a.status AS a_status, a.response_code AS code, a.response_message AS message,
              a.request_id, a.verified
         FROM ads_batch_items i LEFT JOIN ads_write_audit a ON a.id = i.audit_id
        WHERE i.job_id = ? AND i.brand_user_id = ? ORDER BY i.seq`
    )
    .all<{ status: string; error: string | null; a_status: string | null; code: number | null; message: string | null; request_id: string | null; verified: unknown }>(jobId, bid);
  const c = items[0];
  const result = c?.a_status
    ? { status: c.a_status, code: c.code, message: c.message, requestId: c.request_id, verified: parsed(c.verified) }
    : { status: c && (c.status === "pending" || c.status === "processing") ? "pending" : "error", code: null,
        message: c?.error ? t(c.error) : null, requestId: null, verified: null };
  const pause = items[1] ? { status: items[1].status, error: items[1].error ? t(items[1].error) : null } : null;
  if (liveId) {
    if (result.status !== "ok" && result.status !== "pending") await releaseLiveCreate(bid, liveId);
    await dropCardIdentities(bid, adv, String(plan.body.store_id ?? ""));
  }
  return NextResponse.json({ result, job_id: jobId, pause, before: plan.before, after: plan.after, warnings },
    { status: result.status === "error" ? 502 : 200 });
}
