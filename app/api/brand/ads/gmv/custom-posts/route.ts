import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { TikTokError } from "@/lib/tiktokAds";
import {
  POSTS_PER_SUBMIT, demoApply, listCustomPosts, listEligible, planCreatePosts, planDeletePosts, postProducts, postsContext, verifyPosts,
} from "@/lib/adsCustomPosts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GMV Max → Post Khas (shop-level customized posts, lib/adsCustomPosts.ts).
 *   GET  ?advertiser_id&part=posts[&keyword&page]     → the shop's customized posts made from this ad account
 *   GET  ?advertiser_id&part=eligible&spu[&keyword&page] → videos a post may be built from, for ONE product (identity stays on the server)
 *   GET  ?advertiser_id&part=products[&keyword&page]  → the shop's products for the picker
 *   POST { step: "preview" | "commit", advertiser_id, op: "create" | "delete", items: [{ item_id, spu }] }
 * Reads happen only when a person opens the page. Writes only on "Sahkan", through lib/adsWrite.ts.
 */
const KEYS = { create: "gmv_max:custom_post:create", delete: "gmv_max:custom_post:delete" } as const;

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const part = u.searchParams.get("part") ?? "posts";
  const keyword = (u.searchParams.get("keyword") ?? "").trim().slice(0, 100);
  const page = Number(u.searchParams.get("page") ?? 1);
  const c = await postsContext(bid, adv).catch(() => null);
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  const [gc, gd] = await Promise.all([writeGate(bid, "gmv_max", KEYS.create), writeGate(bid, "gmv_max", KEYS.delete)]);
  const info = {
    source: c.source, note: c.note ? t(c.note) : null, currency: c.currency, advertiser_name: c.advertiser_name,
    store: c.store ? { store_id: c.store.store_id, store_name: c.store.store_name, usable: c.store.usable } : null,
    gates: { create: gc, delete: gd }, per_submit: POSTS_PER_SUBMIT,
  };
  if (c.source === "none" || !c.store)
    return NextResponse.json({ ...info, posts: [], note: info.note ?? t("Tiada kedai GMV Max yang layak untuk akaun iklan ini.") });
  try {
    if (part === "eligible") {
      // TikTok lists customized-post-eligible videos for exactly ONE product.
      const spu = (u.searchParams.get("spu") ?? "").trim();
      if (!/^[\w-]{3,40}$/.test(spu)) return NextResponse.json({ ...info, videos: [], error: t("Pilih produk dahulu.") }, { status: 400 });
      const r = await listEligible(bid, adv, c, { spu, keyword, page });
      // TikTok's identity_info is never sent to the browser.
      return NextResponse.json({ ...info, ...r, videos: r.videos.map(({ identity: _i, ...v }) => v) });
    }
    if (part === "products") return NextResponse.json({ ...info, ...(await postProducts(bid, adv, c, { keyword, page })) });
    return NextResponse.json({ ...info, ...(await listCustomPosts(bid, adv, c, { keyword, page })) });
  } catch (e: any) {
    // TikTok's own code + message (never the token) so a refusal can be read, not guessed.
    const tiktok = { code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 300),
      request_id: e instanceof TikTokError ? e.requestId ?? null : null };
    console.error("[custom-posts GET]", part, adv, JSON.stringify(tiktok));
    return NextResponse.json({ ...info, error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."), tiktok }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const adv = String(b?.advertiser_id ?? "");
  const op = b?.op === "delete" ? "delete" : b?.op === "create" ? "create" : null;
  if (!op) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const c = await postsContext(bid, adv).catch(() => null);
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  let plan;
  try {
    plan = op === "create" ? await planCreatePosts(bid, adv, c, b?.items) : await planDeletePosts(bid, adv, c, b?.items);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "gmv_max", KEYS[op]);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "gmv_max", action: `custom_post_${op}`, before: plan.before, after: plan.after, currency: c.currency,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];
  if (b?.step !== "commit") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason },
      // The request as sent, without TikTok's identity details.
      request: { path: plan.path, items: plan.items }, gate, currency: c.currency, source: c.source,
    });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  const result = await runWrite({
    bid, platform: "gmv_max",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: "custom_post", objectId: plan.items[0]?.item_id ?? null, objectName: plan.objectName,
    action: op, before: plan.before, after: { ...plan.after, items: plan.items }, warnings: plan.warnings,
    path: plan.path, body: plan.body,
    verify: () => verifyPosts(bid, adv, c, plan.items),
  });
  if (result.status === "dry_run" && c.conn.demo) await demoApply(bid, adv, op, plan).catch(() => null);
  return NextResponse.json({ result, before: plan.before, after: plan.after, warnings },
    { status: result.status === "error" ? 502 : 200 });
}
