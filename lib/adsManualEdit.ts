import { EMOJI, str, type SpAd, type SpAdgroup } from "@/lib/adsSmart";
import { CTAS } from "@/lib/adsCtas";

/**
 * Manual (regular auction) ad group / ad EDITS — the request builders behind lib/adsManual.ts.
 *
 * TikTok's /adgroup/update/ replaces the whole ad group, and /ad/update/ (even with patch_update) uses full-update
 * semantics for everything except a few creative fields: a field left out may be reset. So every edit is built from
 * TikTok's object read moments before (the "before"), every editable setting copied over unchanged, with only the
 * requested field changed. After a live write the object is read again and compared field by field (verifyEdit):
 * `applied` = the change is there, `changed` = anything else that moved (should always be empty).
 *
 *   ad group name          POST /adgroup/update/   full body copied from /adgroup/get/
 *   ad name / text         POST /ad/update/        patch_update: true + ONLY {ad_id, ad_name | ad_text} (TikTok refuses any
 *                                                  other field in patch mode: 40002 "only these fields are … supported")
 *   ad CTA / landing URL   POST /ad/update/        full update (no patch_update): the whole creative copied from /ad/get/
 *                                                  (ad_name, ad_format, identity, post / video / images, every setting),
 *                                                  with the new call_to_action / landing_page_url
 *   appeal (rejected)      POST /adgroup/appeal/   ad group, or one ad in it (ad_id)
 */

export type Expect = { set: Record<string, unknown>; keep: Record<string, unknown> };

const has = (v: unknown) => !(v == null || v === "" || (Array.isArray(v) && v.length === 0)
  || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0));
const posNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0; };
const isTrue = (v: unknown) => v === true || v === "true";

/* ── Ad group ───────────────────────────────────────────────────── */

/** Targeting / delivery settings /adgroup/update/ would otherwise reset: sent back exactly as TikTok has them. */
const AG_COPY = [
  "actions", "age_groups", "audience_ids", "audience_rule", "audience_type", "blocked_pangle_app_ids", "carrier_ids",
  "contextual_tag_ids", "dayparting", "device_model_ids", "device_price_ranges", "excluded_audience_ids", "excluded_custom_actions",
  "excluded_pangle_audience_package_ids", "included_pangle_audience_package_ids", "frequency", "frequency_schedule", "gender",
  "household_income", "included_custom_actions", "interest_category_ids", "interest_keyword_ids", "ios14_targeting", "isp_ids",
  "languages", "location_ids", "min_android_version", "min_ios_version", "network_types", "operating_systems", "pacing",
  "purchase_intention_keyword_ids", "secondary_optimization_event", "shopping_ads_retargeting_actions_days",
  "shopping_ads_retargeting_custom_audience_relation", "shopping_ads_retargeting_type", "spending_power", "zipcode_ids",
];
/** Switches whose default is off: sent only when on (sending "off" is refused where the feature does not apply). */
const AG_FLAGS = [
  "exclude_age_under_eighteen", "is_hfss", "is_lhf_compliance", "share_disabled", "smart_audience_enabled",
  "smart_interest_behavior_enabled", "search_result_enabled", "automated_keywords_enabled",
];
/** A value that equals TikTok's default is left out (same result, and no "not supported" refusal). */
const AG_DEFAULT: Record<string, string> = { ios14_targeting: "UNSET", spending_power: "ALL", shopping_ads_retargeting_type: "OFF" };
/** Not sent (not editable here, or kept by TikTok on its own) — read again after the write to prove nothing moved. */
const AG_WATCH = [
  "budget", "budget_mode", "schedule_type", "schedule_start_time", "schedule_end_time", "placement_type", "placements",
  "optimization_goal", "billing_event", "bid_type", "bid_price", "conversion_bid_price", "deep_bid_type", "deep_cpa_bid", "roas_bid",
  "brand_safety_type", "category_exclusion_ids", "vertical_sensitivity_id", "deep_funnel_optimization_status", "operation_status",
];

export function adgroupUpdate(adv: string, raw: Record<string, any>, cbo: boolean, newName: string,
  bid?: { field: "bid_price" | "conversion_bid_price"; value: number }): { body: Record<string, unknown>; expect: Expect } {
  if (has(raw.saved_audience_id))
    throw new Error("Ad group ini guna Saved Audience — tukar nama di sini boleh menukar sasarannya, jadi ia tidak dibuat.");
  if (has(raw.search_keywords))
    throw new Error("Ad group ini ada kata kunci carian — tukar nama di sini akan menghantar semula kata kunci untuk semakan, jadi ia tidak dibuat.");
  const body: Record<string, unknown> = { advertiser_id: adv, adgroup_id: str(raw.adgroup_id), adgroup_name: newName };
  for (const k of AG_COPY) {
    const v = raw[k];
    if (!has(v) || v === 0 || v === "0" || AG_DEFAULT[k] === v) continue;
    if ((k === "frequency" || k === "frequency_schedule" || k === "shopping_ads_retargeting_actions_days") && !posNum(v)) continue;
    body[k] = v;
  }
  for (const k of AG_FLAGS) if (isTrue(raw[k])) body[k] = true;
  if (raw.comment_disabled === true || raw.comment_disabled === false) body.comment_disabled = raw.comment_disabled;
  // Bidding: bid_type cannot be sent while the campaign optimises the budget (CBO).
  if (!cbo && has(raw.bid_type)) body.bid_type = raw.bid_type;
  if (str(raw.bid_type) === "BID_TYPE_CUSTOM") {
    if (posNum(raw.bid_price)) body.bid_price = Number(raw.bid_price);
    if (posNum(raw.conversion_bid_price)) body.conversion_bid_price = Number(raw.conversion_bid_price);
  }
  if (has(raw.deep_bid_type) && (has(raw.secondary_optimization_event) || posNum(raw.deep_cpa_bid) || posNum(raw.roas_bid))) body.deep_bid_type = raw.deep_bid_type;
  if (posNum(raw.deep_cpa_bid)) body.deep_cpa_bid = Number(raw.deep_cpa_bid);
  if (posNum(raw.roas_bid)) body.roas_bid = Number(raw.roas_bid);
  if (posNum(raw.next_day_retention)) body.next_day_retention = Number(raw.next_day_retention);
  // Deep funnel optimisation defaults to OFF: when it is ON, its (unchangeable) settings go back as they are.
  if (str(raw.deep_funnel_optimization_status) === "ON") {
    for (const k of ["deep_funnel_optimization_status", "deep_funnel_event_source", "deep_funnel_event_source_id", "deep_funnel_optimization_event"])
      if (has(raw[k])) body[k] = raw[k];
  }
  // Bid change (Auto Rules): only the bid field moves; everything else goes back as it is.
  if (bid) body[bid.field] = bid.value;
  const keep: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body))
    if (k !== "advertiser_id" && k !== "adgroup_id" && k !== "adgroup_name" && k !== bid?.field) keep[k] = v;
  for (const k of AG_WATCH) if (!(k in keep) && k !== bid?.field) keep[k] = raw[k] ?? null;
  return { body, expect: { set: { adgroup_name: newName, ...(bid ? { [bid.field]: bid.value } : {}) }, keep } };
}

/* ── Ad ─────────────────────────────────────────────────────────── */

/** /ad/update/ fields with full-update semantics: sent back exactly as TikTok has them. */
const AD_COPY = [
  "app_name", "avatar_icon_web_uri", "call_to_action", "call_to_action_id", "card_id", "carousel_image_index", "click_tracking_url",
  "cpp_url", "creative_type", "dark_post_status", "deeplink_utm_params", "display_name", "end_card_cta", "impression_tracking_url",
  "item_duet_status", "item_group_ids", "item_stitch_status", "landing_page_url", "page_id", "page_image_index", "product_set_id",
  "product_specific_type", "shopping_ads_video_package_id", "sku_ids", "tracking_app_id", "tracking_offline_event_set_ids",
  "tracking_pixel_id", "utm_params", "vertical_video_strategy", "video_view_tracking_url",
];
const AD_FLAGS = ["creative_authorized", "instant_product_page_used", "vast_moat_enabled"];
const AD_DEFAULT: Record<string, string> = {
  dynamic_format: "UNSET", dynamic_destination: "UNSET", fallback_type: "UNSET", shopping_ads_deeplink_type: "NONE", shopping_ads_fallback_type: "DEFAULT",
};
/** Patch fields (kept by TikTok when not sent) and the ad's identity — read again after the write. */
const AD_WATCH = ["ad_name", "ad_text", "ad_texts", "ad_format", "identity_type", "identity_id", "tiktok_item_id", "video_id", "image_ids", "operation_status"];

export type AdChange = { ad_name?: string; ad_text?: string; call_to_action?: string; landing_page_url?: string };

/**
 * The fields TikTok accepts in a patch_update creative (its 40002 message, 17 Dec 2026). Anything else in a patch
 * body is refused, so a patch body is checked against this list before it is shown or sent.
 */
export const PATCH_FIELDS = new Set([
  "ad_id", "ad_name", "ad_text", "ad_texts", "image_ids", "video_id", "music_id", "identity_id", "identity_type",
  "tiktok_item_id", "identity_authorized_bc_id", "carousel_image_labels", "cpp_url",
]);

/** Throws when a patch_update body carries a field TikTok refuses in patch mode (caught in the preview, never sent). */
export function assertPatchBody(body: Record<string, unknown>) {
  if (body.patch_update !== true) return;
  const crs = Array.isArray(body.creatives) ? body.creatives : [];
  const bad = [...new Set(crs.flatMap((c: any) => Object.keys(c ?? {}).filter((k) => !PATCH_FIELDS.has(k))))];
  if (bad.length) throw new Error("Permintaan kemas kini iklan tidak sah (medan tidak dibenarkan dalam mod patch: " + bad.join(", ") + "). Tiada apa dihantar.");
}

/** Name / text only: TikTok's incremental mode keeps every field that is not sent. */
const patchOnly = (c: AdChange) => c.call_to_action == null && c.landing_page_url == null;

export function adUpdate(adv: string, raw: Record<string, any>, change: AdChange): { body: Record<string, unknown>; expect: Expect } {
  if (has(raw.playable_url)) throw new Error("Iklan Playable tidak boleh dikemas kini lagi (had TikTok sejak 2024).");
  const set: Record<string, unknown> = {};
  if (change.ad_name != null) set.ad_name = change.ad_name;
  if (change.ad_text != null) set.ad_text = change.ad_text;

  if (patchOnly(change)) {
    // Incremental update: ad_id + the changed field(s) only. Everything else stays as TikTok has it (checked after).
    const cr: Record<string, unknown> = { ad_id: str(raw.ad_id), ...set };
    const keep: Record<string, unknown> = {};
    for (const k of [...AD_COPY, ...AD_WATCH]) if (!(k in set)) keep[k] = raw[k] ?? null;
    const body = { advertiser_id: adv, adgroup_id: str(raw.adgroup_id), patch_update: true, creatives: [cr] };
    assertPatchBody(body);
    return { body, expect: { set, keep } };
  }

  // Full update (CTA / landing page): TikTok resets any field left out, so the whole creative goes back as it is.
  const format = str(raw.ad_format);
  const itype = str(raw.identity_type), iid = str(raw.identity_id);
  if (!format) throw new Error("Format iklan ini tidak dapat dibaca dari TikTok — ia tidak dikemas kini (cuba lagi sebentar).");
  if (!itype || !iid) throw new Error("Identiti iklan ini tidak dapat dibaca dari TikTok — ia tidak dikemas kini (cuba lagi sebentar).");
  const pull = !!str(raw.tiktok_item_id);
  const cr: Record<string, unknown> = {
    ad_id: str(raw.ad_id), ad_name: str(raw.ad_name), ad_format: format, identity_type: itype, identity_id: iid,
  };
  if (itype === "BC_AUTH_TT" && has(raw.identity_authorized_bc_id)) cr.identity_authorized_bc_id = str(raw.identity_authorized_bc_id);
  if (pull) {
    // Spark post (pull): the post itself is the creative — no video / cover / text of our own.
    cr.tiktok_item_id = str(raw.tiktok_item_id);
  } else {
    if (has(raw.video_id)) cr.video_id = str(raw.video_id);
    if (has(raw.image_ids)) cr.image_ids = raw.image_ids;
    if (has(raw.music_id)) cr.music_id = str(raw.music_id);
    if (has(raw.ad_text)) cr.ad_text = raw.ad_text;
  }
  if (Array.isArray(raw.ad_texts) && raw.ad_texts.length) cr.ad_texts = raw.ad_texts;
  for (const k of AD_COPY) {
    const v = raw[k];
    if (!has(v) || ((k === "page_id" || k === "tracking_pixel_id") && (v === 0 || v === "0"))) continue;
    cr[k] = v;
  }
  for (const [k, d] of Object.entries(AD_DEFAULT)) if (has(raw[k]) && raw[k] !== d) cr[k] = raw[k];
  if (has(raw.deeplink)) { cr.deeplink = raw.deeplink; if (has(raw.deeplink_type)) cr.deeplink_type = raw.deeplink_type; }
  for (const k of AD_FLAGS) if (isTrue(raw[k])) cr[k] = true;
  // Spark posts: promotional music defaults to disabled (true) — an explicit false must go back as false.
  if (raw.promotional_music_disabled === true || raw.promotional_music_disabled === false) cr.promotional_music_disabled = raw.promotional_music_disabled;
  if (has(raw.aigc_disclosure_type) && raw.aigc_disclosure_type !== "NOT_DECLARED") cr.aigc_disclosure_type = raw.aigc_disclosure_type;
  if (has(raw.disclaimer_type)) {
    cr.disclaimer_type = raw.disclaimer_type;
    if (has(raw.disclaimer_text)) cr.disclaimer_text = raw.disclaimer_text;
    if (has(raw.disclaimer_clickable_texts)) cr.disclaimer_clickable_texts = raw.disclaimer_clickable_texts;
  }
  const keep: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cr)) if (k !== "ad_id") keep[k] = v;

  if (change.ad_name != null) cr.ad_name = change.ad_name;
  if (change.ad_text != null) cr.ad_text = change.ad_text;
  if (change.call_to_action != null) {
    cr.call_to_action = change.call_to_action; set.call_to_action = change.call_to_action;
    // A fixed CTA replaces TikTok's dynamic CTA set (call_to_action_id wins when both are sent).
    delete cr.call_to_action_id; delete keep.call_to_action_id;
  }
  if (change.landing_page_url != null) {
    cr.landing_page_url = change.landing_page_url; set.landing_page_url = change.landing_page_url;
    // Stored URL parameters must match the URL exactly: take them from the new URL (or none).
    if (has(raw.utm_params)) {
      const q = [...new URL(change.landing_page_url).searchParams.entries()].slice(0, 14).map(([key, value]) => ({ key, value }));
      if (q.length) { cr.utm_params = q; set.utm_params = q; } else { delete cr.utm_params; set.utm_params = null; }
      delete keep.utm_params;
    }
  }
  for (const k of Object.keys(set)) delete keep[k];
  for (const k of AD_WATCH) if (!(k in set) && !(k in keep)) keep[k] = raw[k] ?? null;
  return { body: { advertiser_id: adv, adgroup_id: str(raw.adgroup_id), creatives: [cr] }, expect: { set, keep } };
}

/* ── Checks on the new values ───────────────────────────────────── */

export function cleanName(v: unknown, current: string): string {
  const n = String(v ?? "").trim();
  if (!n) throw new Error("Nama tidak boleh kosong.");
  if (n.length > 512) throw new Error("Nama terlalu panjang (maksimum 512 aksara).");
  if (EMOJI.test(n)) throw new Error("Nama tidak boleh mengandungi emoji.");
  if (n === current) throw new Error("Nama sama seperti sekarang.");
  return n;
}

export { CTAS };

export function cleanLanding(v: unknown): string {
  const s = String(v ?? "").trim();
  let u: URL;
  try { u = new URL(s); } catch { throw new Error("Laman destinasi mesti URL penuh bermula dengan https://."); }
  if (u.protocol !== "https:") throw new Error("Laman destinasi mesti URL penuh bermula dengan https://.");
  if (s.length > 2000) throw new Error("URL laman destinasi terlalu panjang.");
  return s;
}

export function cleanAdText(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) throw new Error("Teks iklan tidak boleh kosong.");
  if (s.length > 100) throw new Error("Teks iklan terlalu panjang (maksimum 100 aksara).");
  if (EMOJI.test(s)) throw new Error("Teks iklan tidak boleh mengandungi emoji.");
  return s;
}

/* ── After a live write ─────────────────────────────────────────── */

/** A comparable form of one TikTok value (ids stay text; arrays of plain values ignore order; empty = missing). */
function norm(v: unknown): string {
  if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) return "";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return /^-?\d{1,15}(\.\d+)?$/.test(v) ? String(Number(v)) : v;
  if (Array.isArray(v)) {
    const xs = v.map(norm);
    return `[${v.every((x) => x == null || typeof x !== "object") ? xs.sort().join(",") : xs.join(",")}]`;
  }
  if (typeof v === "object") {
    return `{${Object.keys(v as object).sort().map((k) => [k, norm((v as any)[k])]).filter(([, x]) => x !== "").map(([k, x]) => `${k}:${x}`).join(",")}}`;
  }
  return String(v);
}

/** Compare TikTok's object after the write with what was meant: the change applied, nothing else moved. */
export function verifyEdit(after: Record<string, any> | null, expect: Expect): Record<string, unknown> {
  if (!after) return { found: false };
  const notApplied = Object.entries(expect.set).filter(([k, v]) => norm(after[k]) !== norm(v)).map(([k]) => k);
  const changed = Object.entries(expect.keep).filter(([k, v]) => norm(after[k]) !== norm(v)).map(([k]) => k);
  const now: Record<string, unknown> = {};
  for (const k of Object.keys(expect.set)) now[k] = after[k] ?? null;
  return { applied: notApplied.length === 0, not_applied: notApplied, changed, now, secondary_status: after.secondary_status ?? null };
}

/* ── Demo (no TikTok object): a plausible one, so dry_run shows the exact body ── */

export function demoAdgroupRaw(g: Omit<SpAdgroup, "today" | "d7">): Record<string, unknown> {
  const i = g.info;
  return {
    adgroup_id: g.adgroup_id, campaign_id: g.campaign_id, adgroup_name: g.name, operation_status: g.status,
    budget: g.budget, budget_mode: g.budget_mode, optimization_goal: g.optimization_goal, bid_type: g.bid_type,
    bid_price: g.bid_type === "BID_TYPE_CUSTOM" ? i?.bid ?? null : null, billing_event: i?.billing_event ?? null, pacing: i?.pacing ?? null,
    placement_type: i?.placement_type ?? null, placements: i?.placements ?? [], schedule_type: i?.schedule_type ?? null,
    location_ids: i?.locations ?? [], age_groups: i?.age_groups ?? [], gender: i?.gender ?? null, languages: i?.languages ?? [],
    audience_ids: i?.audiences ? ["DEMO-AUD-1"] : [], interest_category_ids: i?.interests ? ["15000000000", "20000000000", "25000000000"] : [],
    dayparting: i?.dayparting ? ("0".repeat(16) + "1".repeat(30) + "00").repeat(7) : null,
    comment_disabled: false, spending_power: "ALL", ios14_targeting: "UNSET",
  };
}

export function demoAdRaw(a: SpAd): Record<string, unknown> {
  const c = a.creatives[0];
  const texts = a.texts ?? [], ctas = a.ctas ?? [], landing = a.landing ?? [], utm = a.utm ?? [], pages = a.page_ids ?? [];
  return {
    ad_id: a.ad_id, adgroup_id: a.adgroup_id, campaign_id: a.campaign_id, ad_name: a.name, operation_status: a.status,
    ad_format: c?.format ?? "SINGLE_VIDEO", identity_type: a.identity?.type ?? "CUSTOMIZED_USER", identity_id: a.identity?.id ?? `DEMO-ID-${a.ad_id}`,
    video_id: c?.video_id ?? null, tiktok_item_id: c?.tiktok_item_id ?? null, ad_text: texts[0] ?? null,
    call_to_action: ctas[0] ?? null, call_to_action_id: a.cta_dynamic ? "DEMO-CTA-SET" : null,
    landing_page_url: landing[0] ?? null, display_name: landing.length ? "Contoh Kedai" : null,
    utm_params: utm.length ? utm : null, page_id: pages[0] ?? null, creative_authorized: false,
  };
}
