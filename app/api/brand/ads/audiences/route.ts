import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { TikTokError } from "@/lib/tiktokAds";
import {
  AUD_TYPES, LAL_SIZES, audContext, audIdentities, audSources, listAudiences, planDeleteAudience, planLookalike, planRuleAudience, verifyAudience,
} from "@/lib/adsAudiences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TTAM → Kolam Audiens (lib/adsAudiences.ts).
 *   GET  ?advertiser_id[&part=audiences]                         → the account's audiences + the form's choices
 *   GET  ?advertiser_id&part=identities                          → TikTok accounts for LIVE / video audiences
 *   GET  ?advertiser_id&part=sources&kind=live|video&identity_id&identity_type → the newest LIVEs / videos
 *   POST { step: "preview" | "commit", advertiser_id, op: "create" | "lookalike" | "delete", value }
 * Reads happen only when a person opens the page. Writes only on "Sahkan", through lib/adsWrite.ts.
 */
const KEYS = { create: "ttam:audience:create", lookalike: "ttam:audience:lookalike", delete: "ttam:audience:delete" } as const;

const tiktokErr = (e: any) => ({
  code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 300),
  request_id: e instanceof TikTokError ? e.requestId ?? null : null,
});

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const part = u.searchParams.get("part") ?? "audiences";
  let c;
  try {
    c = await audContext(bid, adv);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 403 });
  }
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  try {
    if (part === "identities") {
      const ids = await audIdentities(bid, c);
      return NextResponse.json({ identities: ids.map((i) => ({ identity_id: i.identity_id, identity_type: i.identity_type, name: i.name, username: i.username, avatar: i.avatar })) });
    }
    if (part === "sources") {
      const kind = u.searchParams.get("kind") === "video" ? "video" : "live";
      const ident = (await audIdentities(bid, c)).find((i) => i.identity_id === u.searchParams.get("identity_id") && i.identity_type === u.searchParams.get("identity_type"));
      if (!ident) return NextResponse.json({ error: t("Pilih akaun TikTok (identiti) yang ada dalam akaun iklan ini.") }, { status: 400 });
      return NextResponse.json({ sources: await audSources(bid, c, kind, ident) });
    }
    const [gc, gl, gd] = await Promise.all([writeGate(bid, "smart_plus", KEYS.create), writeGate(bid, "smart_plus", KEYS.lookalike), writeGate(bid, "smart_plus", KEYS.delete)]);
    return NextResponse.json({
      advertiser_name: c.name, currency: c.currency, demo: c.demo, shops: c.stores.length,
      audiences: await listAudiences(bid, c),
      types: AUD_TYPES.map((x) => ({ ...x, label: t(x.label), hint: t(x.hint), closed: x.closed ? t(x.closed) : null, events: x.events.map((e) => ({ key: e.key, label: t(e.label) })) })),
      sizes: LAL_SIZES.map((s) => ({ key: s.key, label: t(s.label) })),
      gates: { create: gc, lookalike: gl, delete: gd },
    });
  } catch (e: any) {
    const tiktok = tiktokErr(e);
    console.error("[audiences GET]", part, adv, JSON.stringify(tiktok));
    return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."), tiktok }, { status: 502 });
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
  const op = b?.op === "create" || b?.op === "lookalike" || b?.op === "delete" ? (b.op as keyof typeof KEYS) : null;
  if (!op) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  let c;
  try {
    c = await audContext(bid, adv);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 403 });
  }
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  let plan;
  try {
    if (op === "create") plan = await planRuleAudience(bid, c, b?.value);
    else {
      const rows = await listAudiences(bid, c);
      plan = op === "lookalike" ? await planLookalike(bid, c, b?.value, rows) : planDeleteAudience(c, b?.value, rows);
    }
  } catch (e: any) {
    if (e instanceof TikTokError) return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."), tiktok: tiktokErr(e) }, { status: 502 });
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "smart_plus", KEYS[op]);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: `audience_${op}`, before: plan.before as any, after: plan.after as any, currency: c.currency,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];
  if (b?.step !== "commit") {
    return NextResponse.json({
      before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason },
      request: { path: plan.path, body: plan.body }, gate,
    });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  const p = plan;
  const result = await runWrite({
    bid, platform: "smart_plus",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: "audience", objectId: p.objectId, objectName: p.objectName,
    action: p.action, before: p.before, after: p.after, warnings: p.warnings,
    path: p.path, body: p.body,
    verify: (tok: string, data: unknown) => verifyAudience(tok, adv, p, data),
  });
  return NextResponse.json({ result, before: p.before, after: p.after, warnings }, { status: result.status === "error" ? 502 : 200 });
}
