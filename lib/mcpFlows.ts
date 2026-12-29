import db from "@/lib/db";
import { newRequestId, planCreate } from "@/lib/adsCreate";
import { planCopy as planGmvCopy } from "@/lib/adsBatch";
import { planCopy as planAdsCopy } from "@/lib/adsCopy";
import { planWizard } from "@/lib/adsWizard";
import { planPush, resolveLibraryPicks } from "@/lib/adsVideos";
import { planMaterial } from "@/lib/adsMaterial";
import { audContext, listAudiences, planDeleteAudience, planLookalike, planRuleAudience } from "@/lib/adsAudiences";
import { commentsContext, listWords, planCommentStatus, planReply, planWordsAdd, planWordsDelete } from "@/lib/adsComments";
import { writeKey } from "@/lib/adsWrite";
import { planCreatePosts, planDeletePosts, postsContext } from "@/lib/adsCustomPosts";
import { cleanProfile, accountKey, type Profile } from "@/lib/autoAdsRules";
import { autoAdsView } from "@/lib/autoAds";

/**
 * AI proposals that are more than one change to one object (create, copy, audiences, comments, assets):
 * ads_proposals.object_type "flow", level = the flow, value = the body of the dashboard's own form.
 * planFlow runs the dashboard's own planner, READ ONLY: when the AI files the proposal and again when the brand
 * opens it. On approval app/api/brand/ads/proposals/route.ts sends `value` through that form's own route.
 */
type Json = Record<string, any>;
export const FLOWS = ["gmv_create", "gmv_copy", "ttam_create", "ttam_copy", "audience", "comment", "video_push", "material_copy", "custom_post", "auto_ads"] as const;
export type Flow = (typeof FLOWS)[number];
export const isFlow = (v: unknown): v is Flow => (FLOWS as readonly string[]).includes(String(v));

/** The plan needs a choice first; `choices` goes to the AI (lib/mcpAds.ts), the message to a person. */
export class FlowChoice extends Error {
  constructor(message: string, public choices: unknown) { super(message); }
}

export type FlowPlan = {
  platform: "gmv_max" | "smart_plus"; adv: string; objectId: string | null; objectName: string; currency: string;
  before: unknown; after: unknown; warnings: string[]; keys: string[];
};

const MANUAL_KEYS = ["ttam:campaign:create", "ttam:adgroup:create", "ttam:ad:create"];
const SMART_KEYS = [
  "smart_plus:campaign:create", "smart_plus:adgroup:create", "smart_plus:ad:create", "ttam:asset:create", "ttam:asset:upload_cover",
  "smart_plus:campaign:status", "smart_plus:campaign:delete",
];
const AUD_KEYS: Record<string, string> = { create: "ttam:audience:create", lookalike: "ttam:audience:lookalike", delete: "ttam:audience:delete" };
const CM_KEYS: Record<string, string> = {
  hide: "ttam:comment:status", show: "ttam:comment:status", reply: "ttam:comment:reply",
  word_add: "ttam:blocked_word:create", word_del: "ttam:blocked_word:delete",
};
const NO_ACC = "Akaun iklan tidak dijumpai untuk brand ini.";
const list = (xs: string[]) => (xs.length > 5 ? `${xs.slice(0, 5).join(", ")} +${xs.length - 5}` : xs.join(", "));

/** An Auto Ads rule in one line, for the person who approves it. */
const ruleText = (p: Profile) => {
  const br = (b: { budget_pct: number; target: number | null }) => [b.budget_pct ? `bajet +${b.budget_pct}%` : "", b.target != null ? `ROI target ${b.target}` : ""].filter(Boolean).join(" & ") || "kekal";
  return [
    ...(p.setup.on ? [`Mula: RM${p.setup.budget}, ROI target ${p.setup.roi}`] : []),
    ...p.checks.map((c) => `Minit ${c.min}: ROI ≥ ${c.roi} → ${br(c.hi)}; bawah → ${br(c.lo)}`),
    ...(p.loop.on ? [`Bajet guna ${p.loop.used_pct}% & ROI ≥ ${p.loop.roi} → bajet +${p.loop.budget_pct}%`] : []), `Maksimum RM${p.max_budget}`,
  ].join(" · ");
};

export async function planFlow(bid: number, flow: Flow, v: Json): Promise<FlowPlan> {
  if (flow === "gmv_create") {
    const p = await planCreate(bid, v);
    return {
      platform: "gmv_max", adv: String(p.body.advertiser_id), objectId: null, objectName: p.objectName, currency: p.ctx.currency,
      before: {}, after: p.after, warnings: p.warnings,
      keys: [writeKey({ platform: "gmv_max", objectType: "campaign", action: "create", body: p.body })],
    };
  }
  if (flow === "gmv_copy") {
    const roi = v.roas_bid == null || v.roas_bid === "" ? { mode: "same" as const } : { mode: "set" as const, value: Number(v.roas_bid) };
    const adv = String(v.advertiser_id ?? ""), cid = String(v.campaign_id ?? "");
    const p = await planGmvCopy(bid, adv, cid, String(v.new_name ?? ""), roi);
    const link = await db.prepare("SELECT currency FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? LIMIT 1").get<{ currency: string | null }>(bid, adv);
    return {
      platform: "gmv_max", adv, objectId: cid, objectName: String(v.new_name ?? ""), currency: link?.currency || "MYR", before: {},
      after: { ...p.after, copied_from: p.source.name },
      warnings: ["Kempen asal dihentikan sementara dahulu, kemudian salinan dicipta dan terus aktif.", ...p.warnings, ...p.notCopied],
      keys: ["gmv_max:campaign:copy"],
    };
  }
  if (flow === "ttam_create") {
    const lib = await resolveLibraryPicks(bid, v);
    const p = await planWizard(bid, lib.value, { check: true });
    return {
      platform: "smart_plus", adv: p.value.advertiser_id, objectId: null, objectName: p.objectName, currency: p.currency, before: {}, after: p.after,
      warnings: [...p.warnings, ...lib.flagged.map((f) => `${f.name}: ${f.note}`)], keys: p.value.ad_type === "MANUAL" ? MANUAL_KEYS : SMART_KEYS,
    };
  }
  if (flow === "ttam_copy") {
    const p = await planAdsCopy(bid, v);
    if (p.blocked) {
      const rows = (xs: { adv: string; items: { key: string; source: string; status: string; reason: string | null; options: { id: string; name: string }[] }[] }[]) =>
        xs.flatMap((x) => x.items.filter((i) => i.status === "select" || i.status === "missing").map((i) => ({ target_advertiser_id: x.adv, key: i.key, source: i.source, reason: i.reason, options: i.options.slice(0, 30) })));
      throw new FlowChoice("Salinan ini perlu pilihan identiti atau halaman untuk akaun sasaran — buat melalui Salin Iklan dalam dashboard.", { identities: rows(p.identity), pages: rows(p.pages) });
    }
    const names = [...new Set(p.units.map((u) => u.source_name))];
    return {
      platform: "smart_plus", adv: p.source.advertiser_id, objectId: null, objectName: list([...new Set(p.units.map((u) => u.name))]), currency: p.currency, before: {},
      after: {
        copied_from: list(names), copies: p.units.length, to_advertiser: list([...new Set(p.units.map((u) => u.adv_name))]),
        operation_status: v.status === "ENABLE" ? "ENABLE" : "DISABLE",
      },
      warnings: ["Salinan yang sudah dihantar tidak boleh dibatalkan.", ...p.warnings], keys: ["ttam:campaign:copy"],
    };
  }
  if (flow === "audience") {
    const c = await audContext(bid, String(v.advertiser_id ?? ""));
    if (!c) throw new Error(NO_ACC);
    if (!AUD_KEYS[v.op]) throw new Error("Permintaan tidak sah.");
    const p = v.op === "create" ? await planRuleAudience(bid, c, v.value)
      : v.op === "lookalike" ? await planLookalike(bid, c, v.value, await listAudiences(bid, c)) : planDeleteAudience(c, v.value, await listAudiences(bid, c));
    const { type, ...rest } = p.after as Json;
    return {
      platform: "smart_plus", adv: c.adv, objectId: v.op === "delete" ? p.objectId : null, objectName: p.objectName, currency: c.currency,
      // "type" is the GMV Max campaign type in the panel: the audience's kind gets its own label.
      before: p.before ?? {}, after: type === undefined ? rest : { ...rest, audience_type: type }, warnings: p.warnings, keys: [AUD_KEYS[v.op]],
    };
  }
  if (flow === "comment") {
    const c = await commentsContext(bid, String(v.advertiser_id ?? ""));
    if (!c) throw new Error(NO_ACC);
    if (!CM_KEYS[v.op]) throw new Error("Permintaan tidak sah.");
    const p = v.op === "hide" || v.op === "show" ? planCommentStatus(c, { ...v.value, operation: v.op === "hide" ? "HIDDEN" : "PUBLIC" })
      : v.op === "reply" ? await planReply(bid, c, v.value)
      : v.op === "word_add" ? planWordsAdd(c, v.value, await listWords(bid, c)) : planWordsDelete(c, v.value, await listWords(bid, c));
    return {
      platform: "smart_plus", adv: c.adv, objectId: p.objectId, objectName: p.objectName, currency: c.currency,
      before: p.before ?? {}, after: p.after, warnings: p.warnings, keys: [CM_KEYS[v.op]],
    };
  }
  if (flow === "custom_post") {
    const adv = String(v.advertiser_id ?? ""), c = await postsContext(bid, adv);
    if (!c) throw new Error(NO_ACC);
    if (v.op !== "create" && v.op !== "delete") throw new Error("Permintaan tidak sah.");
    const p = v.op === "create" ? await planCreatePosts(bid, adv, c, v.items) : await planDeletePosts(bid, adv, c, v.items);
    return {
      platform: "gmv_max", adv, objectId: null, objectName: p.objectName, currency: c.currency, before: p.before, after: p.after, warnings: p.warnings,
      keys: [`gmv_max:custom_post:${v.op}`],
    };
  }
  if (flow === "auto_ads") {
    const view = await autoAdsView(bid);
    const known = new Map([...view.accounts, ...Object.values(view.config.accounts).map((a) => a.name)].map((n) => [accountKey(n), n] as const));
    const names = [...new Set((Array.isArray(v.accounts) ? v.accounts : []).map((x: unknown) => accountKey(String(x ?? ""))))] as string[];
    if (!names.length || names.length > 50) throw new Error("Pilih 1 hingga 50 akaun LIVE.");
    const missing = names.filter((n) => !known.has(n));
    if (missing.length) throw new Error(`Akaun LIVE tidak dijumpai untuk brand ini: ${list(missing)}`);
    if (typeof v.on !== "boolean" && !v.profile) throw new Error("Permintaan tidak sah.");
    const rule = v.profile ? cleanProfile(v.profile) : null;
    if (v.on === true && !rule && names.some((n) => !view.config.accounts[n]?.profile)) throw new Error("Isi rule akaun ini dahulu.");
    const link = await db.prepare("SELECT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? LIMIT 1").get<{ advertiser_id: string }>(bid);
    const one = names.length === 1 ? view.config.accounts[names[0]] : null;
    const st = (on: boolean) => (on ? "ENABLE" : "DISABLE");
    return {
      platform: "gmv_max", adv: link?.advertiser_id ?? "", objectId: null, objectName: `Auto Ads: ${list(names.map((n) => known.get(n)!))}`, currency: "MYR",
      before: names.length === 1 ? { ...(typeof v.on === "boolean" ? { operation_status: st(!!one?.on) } : {}), ...(rule ? { rule: one?.profile ? ruleText(one.profile) : "—" } : {}) } : {},
      after: { ...(typeof v.on === "boolean" ? { operation_status: st(v.on) } : {}), accounts: names.length, ...(rule ? { rule: ruleText(rule) } : {}) },
      warnings: v.on === false ? [] : ["Bila Auto Ads hidup, bot mengubah bajet dan ROI target kempen LIVE akaun ini sendiri mengikut rule, tanpa kelulusan setiap kali."],
      keys: ["gmv_max:campaign:budget_roi"],
    };
  }
  if (flow === "video_push") {
    const p = await planPush(bid, v.video_ids, v.advertiser_ids, v.smart_fix);
    return {
      platform: "smart_plus", adv: p.accounts[0].advertiser_id, objectId: null, objectName: list(p.videos.map((x) => x.name)), currency: "MYR", before: {},
      after: { videos: p.videos.length, to_advertiser: list(p.accounts.map((a) => a.advertiser_name || a.advertiser_id)) },
      warnings: [], keys: ["aset:videos"],
    };
  }
  const p = await planMaterial(bid, v);
  return {
    platform: "smart_plus", adv: p.source.advertiser_id, objectId: null, objectName: p.source.name, currency: "MYR", before: {},
    after: { from_advertiser: p.source.name, to_advertiser: list(p.targets.map((x) => x.name)), copies: p.items },
    warnings: [], keys: ["aset:material"],
  };
}

/** Request ids are fixed when the proposal is filed, so one approval can never create two campaigns. */
export const flowIds = { gmv: () => ({ request_id: newRequestId() }), wiz: () => ({ rid: { campaign: newRequestId(), adgroup: newRequestId() } }), copy: () => ({ base_rid: newRequestId() }) };
