import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { runWrite, writeGate } from "@/lib/adsWrite";
import { dropCampaignCache } from "@/lib/adsControl";
import {
  createContext, listIdentities, listProducts, listStores, newRequestId, planCreate, recommendNew, shopUsage, verifyCreate,
} from "@/lib/adsCreate";
import { createProposal, decideAccess } from "@/lib/adsAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * "Kempen baharu" (GMV Max create wizard).
 *   GET  ?advertiser_id&part=stores                         → the account's shops (eligibility, exclusive authorisation)
 *   GET  ?advertiser_id&part=store&store_id&type            → identities, (Product) products + shop usage, recommendation
 *   GET  ?advertiser_id&part=recommend&store_id&type&identity_id|spus  → TikTok's ROI target + budget for that choice
 *   POST { step: "preview" | "commit", value }              → before → after, warnings, exact request; commit via lib/adsWrite.ts
 * Reads happen only when a person opens a step. Writes only on "Sahkan" (dry_run = audited only).
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const part = u.searchParams.get("part") ?? "stores";
  const got = await createContext(bid, adv);
  if (!got) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  const { ctx: c, conn, link } = got;
  const info = { ...c, note: c.note ? t(c.note) : null, gate: await writeGate(bid, "gmv_max") };
  if (c.source === "none") return NextResponse.json({ ...info, stores: [] });
  try {
    const stores = await listStores(bid, adv, conn, link);
    if (part === "stores") return NextResponse.json({ ...info, stores, request_id: newRequestId() });
    const type = u.searchParams.get("type") === "PRODUCT" ? "PRODUCT" : "LIVE";
    const store = stores.find((s) => s.store_id === (u.searchParams.get("store_id") ?? ""));
    if (!store || !store.usable) return NextResponse.json({ error: t("Kedai ini tidak layak untuk GMV Max.") }, { status: 400 });
    if (part === "recommend") {
      const spus = (u.searchParams.get("spus") ?? "").split(",").map((x) => x.trim()).filter((x) => /^[\w-]{3,40}$/.test(x)).slice(0, 50);
      const identity = u.searchParams.get("identity_id");
      return NextResponse.json({ recommend: await recommendNew(bid, adv, conn, store, type, identity && /^[\w-]{3,40}$/.test(identity) ? identity : null, spus) });
    }
    // part === "store": everything step 2 needs, read in sequence (pool-friendly).
    const identities = await listIdentities(bid, adv, conn, store);
    if (type === "LIVE") return NextResponse.json({ ...info, store, identities });
    const usage = await shopUsage(bid, adv, conn, store);
    const products = await listProducts(bid, adv, conn, store);
    const recommend = await recommendNew(bid, adv, conn, store, "PRODUCT", null, []);
    return NextResponse.json({ ...info, store, identities, products, usage, recommend });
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
  const gate = await writeGate(bid, "gmv_max");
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
  const result = await runWrite({
    bid, platform: "gmv_max",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: "campaign", objectId: "new", objectName: plan.objectName,
    action: "create", before: plan.before, after: plan.after, warnings: plan.warnings,
    path: plan.path, body: plan.body,
    verify: (token, data) => verifyCreate(token, adv, data),
  });
  if (result.status === "ok") await dropCampaignCache(bid, adv);
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings },
    { status: result.status === "error" ? 502 : 200 });
}
