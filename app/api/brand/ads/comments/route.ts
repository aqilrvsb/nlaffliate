import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { runWrite, writeGate } from "@/lib/adsWrite";
import { decideAccess } from "@/lib/adsAccess";
import { TikTokError } from "@/lib/tiktokAds";
import {
  WORDS_MAX, commentsContext, listAdgroups, listComments, listWords, planCommentStatus, planReply, planWordsAdd, planWordsDelete, replyIdentities, verifyCm,
} from "@/lib/adsComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Aset → Komen Iklan (lib/adsComments.ts).
 *   GET  ?advertiser_id&part=adgroups | comments&adgroup_id[&days&page] | words | identities
 *   POST { step: "preview" | "commit", advertiser_id, op: "hide" | "show" | "reply" | "word_add" | "word_del", value }
 * Reads only when a person opens the page; comments are shown, never stored. Writes only on "Sahkan".
 */
const KEYS = {
  hide: "ttam:comment:status", show: "ttam:comment:status", reply: "ttam:comment:reply",
  word_add: "ttam:blocked_word:create", word_del: "ttam:blocked_word:delete",
} as const;
type Op = keyof typeof KEYS;

const tiktokErr = (e: any) => ({
  code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 300),
  request_id: e instanceof TikTokError ? e.requestId ?? null : null,
});

async function ctxOf(bid: number, adv: string) {
  try {
    return { c: await commentsContext(bid, adv) };
  } catch (e: any) {
    return { err: serverText(String(e?.message || e)) };
  }
}

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const u = new URL(req.url);
  const adv = u.searchParams.get("advertiser_id") ?? "";
  const part = u.searchParams.get("part") ?? "adgroups";
  const { c, err } = await ctxOf(bid, adv);
  if (err) return NextResponse.json({ error: err }, { status: 403 });
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  try {
    if (part === "comments") {
      const r = await listComments(bid, c, u.searchParams.get("adgroup_id") ?? "", Number(u.searchParams.get("days") ?? 30), Number(u.searchParams.get("page") ?? 1));
      return NextResponse.json(r);
    }
    if (part === "words") {
      const [words, ga, gd] = await Promise.all([listWords(bid, c), writeGate(bid, "smart_plus", KEYS.word_add), writeGate(bid, "smart_plus", KEYS.word_del)]);
      return NextResponse.json({ words, max: WORDS_MAX, gates: { add: ga, del: gd } });
    }
    if (part === "identities") return NextResponse.json({ identities: await replyIdentities(bid, c) });
    const [adgroups, gs, gr] = await Promise.all([listAdgroups(bid, c), writeGate(bid, "smart_plus", KEYS.hide), writeGate(bid, "smart_plus", KEYS.reply)]);
    return NextResponse.json({ adgroups, gates: { status: gs, reply: gr }, demo: c.demo });
  } catch (e: any) {
    if (!(e instanceof TikTokError)) return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
    const tiktok = tiktokErr(e);
    console.error("[comments GET]", part, adv, JSON.stringify(tiktok));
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
  const op = (Object.keys(KEYS) as Op[]).includes(b?.op) ? (b.op as Op) : null;
  if (!op) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const { c, err } = await ctxOf(bid, adv);
  if (err) return NextResponse.json({ error: err }, { status: 403 });
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  let plan;
  try {
    const v = b?.value ?? {};
    if (op === "hide" || op === "show") plan = planCommentStatus(c, { ...v, operation: op === "hide" ? "HIDDEN" : "PUBLIC" });
    else if (op === "reply") plan = await planReply(bid, c, v);
    else {
      const words = await listWords(bid, c);
      plan = op === "word_add" ? planWordsAdd(c, v, words) : planWordsDelete(c, v, words);
    }
  } catch (e: any) {
    if (e instanceof TikTokError) return NextResponse.json({ error: t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."), tiktok: tiktokErr(e) }, { status: 502 });
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const gate = await writeGate(bid, "smart_plus", KEYS[op]);
  const access = await decideAccess(bid, ctx.viaMarketer ? ctx.marketerId ?? null : null, {
    platform: "smart_plus", action: `${plan.objectType}_${plan.action}`, before: (plan.before ?? {}) as any, after: plan.after as any, currency: c.currency,
  }, t);
  const warnings = [...plan.warnings.map((w) => t(w)), ...access.notes];
  if (b?.step !== "commit") {
    return NextResponse.json({ before: plan.before, after: plan.after, warnings, access: { decision: access.decision, reason: access.reason }, gate });
  }
  if (access.decision === "deny") return NextResponse.json({ error: access.reason }, { status: 403 });
  const p = plan;
  const result = await runWrite({
    bid, platform: "smart_plus",
    actor: { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role },
    advertiserId: adv, objectType: p.objectType, objectId: p.objectId, objectName: p.objectName,
    action: p.action, before: p.before, after: p.after, warnings: p.warnings,
    path: p.path, body: p.body,
    verify: (tok: string) => verifyCm(tok, adv, p),
  });
  return NextResponse.json({ result, warnings }, { status: result.status === "error" ? 502 : 200 });
}
