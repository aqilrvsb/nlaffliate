import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import {
  NO_CONN, NO_SCOPE, addDays, cacheGet, cachePut, demoAll, getConn, mytToday, pages, smartAccounts, str,
} from "@/lib/adsSmart";
import { demoManual, loadAdsCampaigns, type AdsCtype } from "@/lib/adsCampaigns";
import { loadManualDetail } from "@/lib/adsManual";
import { demoAdRaw, demoAdgroupRaw } from "@/lib/adsManualEdit";
import { wizardContext, type WizContext } from "@/lib/adsWizard";
import { NAME_MAX } from "@/lib/adsWizardSpec";
import { SUNSET_COPY_MSG, SUNSET_SKIP_MSG, isSunsetCampaign, manualSunset } from "@/lib/adsSunset";
import { knownCopies, libraryTargets, type BatchAsset } from "@/lib/adsBatchCreate";
import { sparkPosts } from "@/lib/adsSpark";
import { smartQuotaWarnings } from "@/lib/adsSmartQuota";

/**
 * IKLAN → Ads → Salin Iklan (key ads-copy): copy TTAM campaigns (Manual or Smart+) within or across ad accounts.
 *   Salin Pantas    (quick)   1–20 campaigns of one account → 1–10 target accounts × 1–10 copies (random name suffix)
 *   Salin Tersuai   (custom)  one campaign → target accounts, settings per copy (name / budget / pixel / identity / schedule)
 *   Salin Ad Group  (adgroup) up to 20 ad groups of one campaign → a new or an existing campaign of the SAME account
 * TikTok's own copy API (/campaign/copy/task/create/) is allowlist-only and same-account only, so — like AdRate — the
 * source is read (campaign → ad groups → ads) and rebuilt in the target through the create endpoints, every field
 * TikTok's create accepts copied as it is (field lists = TikTok's create schemas). Another account: identities
 * (@username / name), pixels and audiences (name) are matched, videos / covers / carousel images are re-uploaded by
 * URL, a dynamic CTA portfolio (and, when chosen, a custom identity) is re-created there first; Instant Pages / forms
 * are matched by name or chosen per account (WP-19); settings that only exist in the source account (catalog, shop …)
 * stop that copy with a clear reason. New campaigns are made paused; the last step
 * turns one on ("Status selepas salin" Aktif) or deletes it when none of its ads was made ("Padam jika tiada iklan").
 * Runs as one task (lib/adsBatch.ts, payload kind "ads_copy") through lib/adsWrite.ts — dry run until live.
 */

export const COPY_LIMITS = { campaigns: 20, targets: 10, copies: 10, total: 30, adgroups: 20, ads: 50, items: 400 } as const;
export type CopyMode = "quick" | "custom" | "adgroup";
export type CopyStatus = "DISABLE" | "ENABLE";
/**
 * Salin Tersuai, one copy: name, budget, pixel, identity — and (WP-19) the bid (target cost / bid / ROAS, whichever the
 * source ad group uses), gender and an age preset (COPY_AGE_SETS). Empty = the source's.
 */
export type PerCopy = { name?: string; budget?: number | null; pixel_id?: string; identity_id?: string; bid?: number | null; gender?: string; age?: string };
/** Age presets a copy can target (TikTok age_groups). Smart+ automatic targeting takes 18+ / 25+ only (spc_audience_age). */
export const COPY_AGE_SETS: Record<string, string[]> = {
  "18+": ["AGE_18_24", "AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_100"],
  "25+": ["AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_100"],
  "18-34": ["AGE_18_24", "AGE_25_34"],
  "25-44": ["AGE_25_34", "AGE_35_44"],
  "35+": ["AGE_35_44", "AGE_45_54", "AGE_55_100"],
  "45+": ["AGE_45_54", "AGE_55_100"],
};
const SPC_AGE: Record<string, string> = { "18+": "OVER_EIGHTEEN", "25+": "OVER_TWENTY_FIVE" };
const GENDERS = new Set(["GENDER_UNLIMITED", "GENDER_MALE", "GENDER_FEMALE"]);
/** identity_map value that makes the source's custom identity in the target first (placements without TikTok only). */
export const CREATE_IDENTITY = "CREATE";
export type CopyInput = {
  mode: CopyMode; source_advertiser_id: string;
  campaigns: { campaign_id: string; ctype: AdsCtype }[];
  targets: { advertiser_id: string; copies: number }[];
  status: CopyStatus; cleanup: boolean; base_rid: string;
  /** Salin Tersuai: "source" keeps each ad group's schedule; "custom" = MYT "YYYY-MM-DDTHH:MM" start (+ optional end). */
  schedule?: { mode: "source" | "custom"; start?: string; end?: string };
  /** Salin Tersuai: per copy, key `${advertiser_id}:${n}` (n from 1). */
  per_copy?: Record<string, PerCopy>;
  /** Salin Ad Group: the ad groups, copies of each, and where they go ("new" or an existing campaign of the same account). */
  adgroups?: string[]; adgroup_copies?: number; target_campaign?: string;
  /** Per target account: source identity ("type|id") → the identity chosen in that account (when it can't be matched or used). */
  identity_map?: Record<string, Record<string, string>>;
  /** Salin Tersuai: only these source ads (Manual ad_id / Smart+ smart_plus_ad_id); absent = every ad. */
  ads?: string[];
  /** Per target account: source Instant Page / form ID → the page chosen in that account (when it can't be matched by name). */
  page_map?: Record<string, Record<string, string>>;
};
/**
 * How one source identity is used in one target account (shown before sending, like Batch Cipta):
 * same = same account · matched = found by @username / name · replaced = the identity the user chose ·
 * select = needs a choice · missing = nothing usable (the copy can't be sent).
 */
export type IdCheck = {
  key: string; source: string; source_type: string; status: "same" | "matched" | "replaced" | "select" | "missing";
  to: string | null; reason: string | null; options: { id: string; name: string }[]; spark: boolean;
  /** The user can choose (or change) the identity for this row — sent back in identity_map[adv][key]. */
  pickable: boolean; chosen: string | null;
  /** The source's custom identity can be made in this account (same name + avatar) — chosen as CREATE_IDENTITY. */
  can_create?: boolean;
};
export type IdTarget = { adv: string; adv_name: string; items: IdCheck[] };
/**
 * How one source Instant Page / instant form is used in one target account: matched = same name there ·
 * replaced = the page the user chose · select = needs a choice · missing = the account has none of that kind.
 */
export type PageCheck = {
  key: string; source: string; kind: "INSTANT_PAGE" | "INSTANT_FORM" | null; status: "matched" | "replaced" | "select" | "missing";
  to: string | null; reason: string | null; options: { id: string; name: string }[]; pickable: boolean; chosen: string | null;
};
export type PageTarget = { adv: string; adv_name: string; items: PageCheck[] };
export type CopyStep = { step: string; kind: "campaign" | "adgroup" | "ads" | "finish"; name: string; path: string; body: Record<string, unknown>; note?: string; ads?: number };
export type CopyUnit = {
  copy: number; adv: string; adv_name: string; ctype: AdsCtype; source_campaign_id: string; source_name: string;
  name: string; existing: string | null; adgroups: number; ads: number; identity: string; pixel: string | null; steps: CopyStep[];
  /** A legacy Manual Sales / App / Lead campaign — TikTok stops accepting its creates on 1 Jan 2027 (lib/adsSunset.ts). */
  sunset?: boolean;
};
export type CtaCopy = { adv: string; adv_name: string; src: string; src_adv: string };
export type CopyPlan = {
  units: CopyUnit[]; assets: BatchAsset[]; ctas: CtaCopy[]; warnings: string[]; items: number; currency: string;
  source: { advertiser_id: string; name: string }; budget: number | null; lifetime: boolean;
  /** Identity checks per target account; `blocked` = rows that still need a choice (the copy can't be sent until 0). */
  identity: IdTarget[]; blocked: number;
  /** Instant Page / form checks per target account (rows that need a choice count in `blocked`). */
  pages: PageTarget[];
  /** Picked campaigns left out (TikTok's Manual Sales / App / Lead cut-off) — the rest are copied. */
  skipped: { campaign_id: string; name: string }[];
};

export const NEW_CAMPAIGN = "NEW_CAMPAIGN_ID";
export const NEW_ADGROUP = "NEW_ADGROUP_";
export const CTA_PH = "CTACOPY_";
const VPH = "VCOPY_";
const IPH = "ICOPY_";
const DPH = "IDCOPY_";

/* ── TikTok create fields (from TikTok's create schemas) ─────────── */

const M_CAMPAIGN = [
  "app_id", "app_promotion_type", "budget", "budget_mode", "budget_optimize_on", "campaign_app_profile_page_state", "campaign_product_source",
  "campaign_type", "catalog_enabled", "disable_skan_campaign", "is_advanced_dedicated_campaign", "is_search_campaign", "objective_type",
  "po_number", "postback_window_mode", "rf_campaign_type", "rta_bid_enabled", "rta_id", "rta_product_selection_enabled", "sales_destination",
  "special_industries", "virtual_objective_type",
];
const M_ADGROUP = [
  "actions", "adgroup_app_profile_page_state", "age_groups", "app_config", "app_id", "attribution_event_count", "audience_rule", "audience_type",
  "automated_keywords_enabled", "bid_display_mode", "bid_price", "bid_type", "billing_event", "blocked_pangle_app_ids", "brand_safety_partner",
  "brand_safety_type", "budget", "budget_mode", "carrier_ids", "catalog_authorized_bc_id", "catalog_id", "category_exclusion_ids",
  "click_attribution_window", "comment_disabled", "contextual_tag_ids", "conversion_bid_price", "creative_material_mode", "custom_conversion_id",
  "dayparting", "deep_bid_type", "deep_funnel_event_source", "deep_funnel_event_source_id", "deep_funnel_optimization_event",
  "deep_funnel_optimization_status", "device_model_ids", "device_price_ranges", "engaged_view_attribution_window", "excluded_custom_actions",
  "excluded_pangle_audience_package_ids", "frequency", "frequency_schedule", "gender", "household_income", "included_custom_actions",
  "included_pangle_audience_package_ids", "interest_category_ids", "interest_keyword_ids", "ios14_targeting", "is_hfss", "is_lhf_compliance",
  "isp_ids", "languages", "location_ids", "message_event_set_id", "messaging_app_account_id", "messaging_app_type", "min_android_version",
  "min_ios_version", "network_types", "next_day_retention", "operating_systems", "optimization_event", "optimization_goal", "pacing",
  "phone_number", "phone_region_calling_code", "phone_region_code", "placement_type", "placements", "product_source", "promotion_target_type",
  "promotion_type", "promotion_website_type", "purchase_intention_keyword_ids", "roas_bid", "saved_audience_id", "search_keywords",
  "search_result_enabled", "secondary_optimization_event", "share_disabled", "shopping_ads_retargeting_actions_days",
  "shopping_ads_retargeting_custom_audience_relation", "shopping_ads_retargeting_type", "shopping_ads_type", "smart_audience_enabled",
  "smart_interest_behavior_enabled", "spending_power", "statistic_type", "store_authorized_bc_id", "store_id", "tiktok_subplacements",
  "vbo_window", "vertical_sensitivity_id", "video_download_disabled", "view_attribution_window", "zipcode_ids",
];
const M_AD = [
  "ad_format", "ad_name", "ad_text", "ad_texts", "aigc_disclosure_type", "app_name", "auto_disclaimer_types", "auto_message_id", "brand_safety_postbid_partner",
  "brand_safety_vast_url", "call_to_action", "card_id", "carousel_image_index", "catalog_id", "click_tracking_url", "cpp_url", "creative_authorized",
  "creative_auto_enhancement_strategy_list", "creative_type", "dark_post_status", "deeplink", "deeplink_format_type", "deeplink_type", "deeplink_utm_params",
  "disclaimer_clickable_texts", "disclaimer_text", "disclaimer_type", "display_name", "dynamic_destination", "dynamic_format", "end_card_cta",
  "fallback_type", "impression_tracking_url", "instant_product_page_used", "item_duet_status", "item_group_ids", "item_stitch_status",
  "landing_page_url", "music_id", "operation_status", "page_image_index", "phone_number", "phone_region_calling_code", "phone_region_code",
  "playable_url", "product_display_field_list", "product_set_id", "product_specific_type", "promotional_music_disabled", "shopping_ads_deeplink_type",
  "shopping_ads_fallback_type", "shopping_ads_video_package_id", "showcase_products", "sku_ids", "tiktok_item_id", "tiktok_page_category",
  "tracking_message_event_set_id", "tracking_offline_event_set_ids", "utm_params", "vehicle_ids", "vertical_video_strategy",
  "video_view_tracking_url", "viewability_postbid_partner", "viewability_vast_url",
];
const S_CAMPAIGN = [
  "app_id", "app_promotion_type", "budget", "budget_auto_adjust_strategy", "budget_mode", "budget_optimize_on", "campaign_app_profile_page_state",
  "campaign_type", "catalog_enabled", "catalog_type", "customer_lifecycle_strategy", "disable_skan_campaign", "gaming_ad_compliance_agreement",
  "is_promotional_campaign", "is_search_campaign", "objective_type", "po_number", "postback_window_mode", "rta_bid_enabled", "rta_id",
  "rta_product_selection_enabled", "sales_destination", "scale_budget_setting", "special_industries",
];
const S_ADGROUP = [
  "app_attribution_source", "app_config", "app_data_source", "app_id", "attribution_event_count", "automated_keywords_enabled", "bid_price", "bid_type",
  "billing_event", "budget", "budget_auto_adjust_strategy", "budget_mode", "catalog_authorized_bc_id", "catalog_id", "click_attribution_window",
  "comment_disabled", "conversion_bid_price", "custom_conversion_id", "dayparting", "deep_bid_type", "deep_funnel_event_source",
  "deep_funnel_event_source_id", "deep_funnel_optimization_event", "deep_funnel_optimization_status", "drama_selling_setting",
  "engaged_view_attribution_window", "gaming_ad_compliance_agreement", "is_hfss", "is_lhf_compliance", "message_event_set_id",
  "messaging_app_account_id", "messaging_app_type", "min_budget", "minis_id", "movie_premiere_date", "native_series_id", "optimization_event",
  "optimization_goal", "optimization_locations", "organic_comment_disabled", "phone_info", "placement_type", "placements", "product_source",
  "promotion_target_type", "promotion_type", "roas_bid", "scale_budget_setting", "search_keywords", "share_disabled", "suggestion_audience_enabled",
  "targeting_optimization_mode", "tiktok_subplacements", "value_rule_set_id", "vbo_window", "video_download_disabled", "view_attribution_window",
  "zalo_id_type",
];
const S_TARGETING = [
  "actions", "age_groups", "app_targeting_type", "blocked_pangle_app_ids", "carrier_ids", "device_model_ids", "device_price_ranges",
  "excluded_custom_actions", "excluded_pangle_audience_package_ids", "gender", "household_income", "included_custom_actions",
  "included_pangle_audience_package_ids", "interest_category_ids", "interest_keyword_ids", "isp_ids", "languages", "location_ids",
  "min_android_version", "min_ios_version", "network_types", "operating_systems", "purchase_intention_keyword_ids", "saved_audience_id",
  "shopping_ads_retargeting_actions_days", "shopping_ads_retargeting_custom_audience_relation", "shopping_ads_retargeting_type",
  "smart_audience_enabled", "smart_interest_behavior_enabled", "spc_audience_age", "spending_power", "zipcode_ids",
];
const S_AD = [
  "ad_name", "ad_text_list", "auto_message_list", "call_to_action_list", "custom_product_page_list", "deeplink_list", "disclaimer", "end_card_list",
  "interactive_add_on_list", "landing_page_url_list", "multi_dest_list", "operation_status", "playable_list",
];
const S_AD_CONFIG = [
  "auto_disclaimer_types", "catalog_creative_info", "catalog_creative_toggle", "creative_auto_add_toggle", "creative_auto_enhancement_strategy_list",
  "dark_post_status", "deeplink_utm_params", "end_card_cta", "fallback_type", "phone_info", "product_display_field_list", "product_ids", "product_info",
  "product_info_enabled", "product_set_id", "product_specific_type", "sku_ids", "tracking_info", "utm_params",
];
const S_CREATIVE = ["ad_format", "aigc_disclosure_type", "material_name", "music_info", "thumbnail_mode", "tiktok_item_id"];

/** Settings that only exist in the source account: another account can't take them. */
const M_ADGROUP_LOCAL = ["catalog_id", "store_id", "custom_conversion_id", "message_event_set_id", "messaging_app_account_id", "saved_audience_id"];
const M_AD_LOCAL = [
  "card_id", "catalog_id", "product_set_id", "item_group_ids", "sku_ids", "shopping_ads_video_package_id", "playable_url", "auto_message_id",
  "tracking_message_event_set_id", "tracking_offline_event_set_ids", "vehicle_ids", "showcase_products",
];
const S_ADGROUP_LOCAL = ["catalog_id", "custom_conversion_id", "message_event_set_id", "messaging_app_account_id", "value_rule_set_id", "minis_id", "native_series_id"];
const S_AD_LOCAL = ["end_card_list", "interactive_add_on_list", "playable_list", "auto_message_list", "multi_dest_list"];
const S_CONFIG_LOCAL = ["catalog_creative_info", "product_ids", "product_info", "product_set_id", "sku_ids"];

/* ── Small helpers ──────────────────────────────────────────────── */

const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const has = (v: unknown) => !(v == null || v === "" || (Array.isArray(v) && v.length === 0)
  || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0));
const KEEP_FALSE = new Set(["promotional_music_disabled"]);
const posNum = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0;

/** Nested value as TikTok gave it, minus blanks ("" / null / [] / {} / "UNSET"); 0 inside an object is a blank too. */
function clean(v: unknown): unknown {
  if (v == null || v === "" || v === "UNSET") return undefined;
  if (Array.isArray(v)) {
    const a = v.map((x) => (typeof x === "number" ? x : clean(x))).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x === 0 || x === "0") continue;
      const c = clean(x);
      if (c !== undefined) o[k] = c;
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
}
/** The create fields of a read object: blanks, 0 and default "off" switches left out (TikTok's default is the same). */
function pick(raw: Record<string, any>, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of fields) {
    const v = raw[k];
    if (v === false || v === "false") { if (KEEP_FALSE.has(k)) out[k] = false; continue; }
    if (v === true || v === "true") { out[k] = true; continue; }
    if (v === 0 || v === "0") continue;
    const c = clean(v);
    if (c !== undefined) out[k] = c;
  }
  return out;
}
const utc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const fromUtc = (s: string) => new Date(`${s.replace(" ", "T")}Z`);
const fromMyt = (s: string) => new Date(`${s.length === 16 ? `${s}:00` : s}+08:00`);
const shiftRid = (base: string, n: number) => (BigInt(base) + BigInt(n)).toString();
/** A stable 4-character suffix from the confirmed batch (same in the preview and in the task). */
function suffix(base: string, n: number) {
  let h = BigInt(base) * 2654435761n + BigInt(n) * 40503n;
  let s = "";
  for (let i = 0; i < 4; i++) { s += "abcdefghijkmnpqrstuvwxyz23456789"[Number(h % 32n)]; h /= 32n; }
  return s;
}
const nameWith = (name: string, sfx: string) => `${name.slice(0, NAME_MAX - sfx.length - 1)}_${sfx}`;
const campaignLevelBudget = (c: Record<string, any>) => !!c.budget_mode && c.budget_mode !== "BUDGET_MODE_INFINITE" && posNum(c.budget);
const isCboRaw = (c: Record<string, any>) => c.budget_optimize_on === true || c.budget_optimize_on === "ON" || c.budget_optimize_on === "true";
const statusPath = (ctype: AdsCtype) => (ctype === "SMART" ? "/smart_plus/campaign/status/update/" : "/campaign/status/update/");
const notDeleted = (x: any) => str(x?.operation_status) !== "DELETE" && !/DELETE/.test(str(x?.secondary_status));
export const isAcoGroup = (g: any) => ["SMART_CREATIVE", "DYNAMIC"].includes(str(g?.creative_material_mode));
/** A source ad's ID (Manual ad_id / Smart+ smart_plus_ad_id). */
const adIdOf = (a: any) => str(a?.smart_plus_ad_id ?? a?.ad_id);
const isSparkAd = (a: any) => has(a?.tiktok_item_id) || (Array.isArray(a?.creative_list) && a.creative_list.some((c: any) => has(c?.creative_info?.tiktok_item_id)));
/** Which bid an ad group uses: target ROAS, target cost per result, a bid (CPC/CPM), or none (lowest cost). */
function bidOf(g: Record<string, any>): { kind: "roas" | "cost" | "bid" | "none"; value: number | null } {
  if (posNum(g.roas_bid)) return { kind: "roas", value: Number(g.roas_bid) };
  if (posNum(g.conversion_bid_price)) return { kind: "cost", value: Number(g.conversion_bid_price) };
  if (posNum(g.bid_price)) return { kind: "bid", value: Number(g.bid_price) };
  return { kind: "none", value: null };
}
const BID_FIELD = { roas: "roas_bid", cost: "conversion_bid_price", bid: "bid_price" } as const;

/* ── The source: campaign → ad groups → ads ─────────────────────── */

export type SrcTree = { ctype: AdsCtype; adv: string; campaign: Record<string, any>; adgroups: Record<string, any>[]; ads: Record<string, any>[] };
const TREE_TTL_MIN = 5;

async function liveToken(bid: number): Promise<string> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn?.access_token_enc ? NO_SCOPE : NO_CONN);
  return decryptToken(conn.access_token_enc);
}

/** Demo (BRD-REVIEW): the same made-up campaigns the Kempen list shows, as TikTok-shaped objects. */
async function demoTree(bid: number, adv: string, ctype: AdsCtype, cid: string): Promise<SrcTree | null> {
  const today = mytToday();
  if (ctype === "MANUAL") {
    const all = await smartAccounts(bid, true);
    const idx = all.findIndex((a) => a.advertiser_id === adv);
    const c = demoManual(adv, idx < 0 ? 9 : idx, today).find((x) => x.campaign_id === cid);
    const d = c ? await loadManualDetail(bid, adv, cid) : null;
    if (!c || !d) return null;
    const lead = c.objective === "LEAD_GENERATION";
    const form = adv.endsWith("2") ? "DEMO-FORM-2" : "DEMO-FORM-1";
    // Traffic, ad group B: Pangle only, with the custom identity the second demo account lacks (Salin Iklan can make it there).
    const pangle = (gid: string) => c.objective === "TRAFFIC" && gid.endsWith("G2");
    return {
      ctype, adv,
      campaign: { campaign_id: cid, campaign_name: c.name, objective_type: c.objective, budget: c.budget ?? 0, budget_mode: c.budget_mode, operation_status: c.status, campaign_type: "REGULAR_CAMPAIGN" },
      adgroups: d.adgroups.map((g) => ({
        ...demoAdgroupRaw(g), promotion_type: g.info?.promotion_type ?? "WEBSITE",
        ...(lead ? { promotion_target_type: "INSTANT_PAGE" } : { pixel_id: "DEMO-PIXEL-1", optimization_event: "SHOPPING" }),
        ...(pangle(g.adgroup_id) ? { placement_type: "PLACEMENT_TYPE_NORMAL", placements: ["PLACEMENT_PANGLE"] } : {}),
        // Lead, ad group B: Smart Creative (ACO) — Salin Iklan skips it; "Salin sebagai Smart+" rebuilds it.
        ...(lead && g.adgroup_id.endsWith("G2") ? { creative_material_mode: "DYNAMIC" } : {}),
        schedule_start_time: `${addDays(today, -20)} 02:00:00`,
        ...(g.info?.end ? { schedule_end_time: `${addDays(today, 20)} 15:59:59` } : {}),
      })),
      ads: d.ads.map((a) => {
        const raw = demoAdRaw(a);
        const spark = !!raw.tiktok_item_id;
        return {
          ...raw, ...(spark ? { identity_type: "TT_USER", identity_id: "DEMO-TTUSER-1" } : {
            identity_type: "CUSTOMIZED_USER", identity_id: pangle(str(a.adgroup_id)) && !adv.endsWith("2") ? "DEMO-CUSTOM-2" : "DEMO-CUSTOM-1", image_ids: [`DEMO-IMG-${a.ad_id}`],
          }),
          ...(lead ? { page_id: form } : {}),
        };
      }),
    };
  }
  const t = (await demoAll(bid, today)).find((x) => x.campaign.campaign_id === cid && x.campaign.advertiser_id === adv);
  if (!t) return null;
  const c = t.campaign;
  return {
    ctype, adv,
    campaign: { campaign_id: cid, campaign_name: c.name, objective_type: c.objective, budget: c.budget ?? 0, budget_mode: c.budget_mode, budget_optimize_on: c.cbo, operation_status: c.status },
    adgroups: t.adgroups.map((g) => ({
      adgroup_id: g.adgroup_id, campaign_id: cid, adgroup_name: g.name, operation_status: g.status, budget: g.budget ?? 0,
      budget_mode: g.budget_mode, optimization_goal: g.optimization_goal, bid_type: g.bid_type, billing_event: "OCPM",
      promotion_type: c.objective === "LEAD_GENERATION" ? "LEAD_GENERATION" : "WEBSITE", placement_type: "PLACEMENT_TYPE_AUTOMATIC",
      schedule_type: "SCHEDULE_FROM_NOW", schedule_start_time: `${addDays(today, -12)} 02:00:00`, targeting_optimization_mode: "AUTOMATIC",
      targeting_spec: { location_ids: ["1733045"], age_groups: ["AGE_18_24", "AGE_25_34", "AGE_35_44"] },
    })),
    ads: t.ads.map((a) => ({
      smart_plus_ad_id: a.ad_id, adgroup_id: a.adgroup_id, campaign_id: cid, ad_name: a.name, operation_status: a.status,
      creative_list: a.creatives.map((cr) => ({
        creative_info: cr.tiktok_item_id
          ? { ad_format: "SINGLE_VIDEO", tiktok_item_id: cr.tiktok_item_id, identity_type: "TT_USER", identity_id: "DEMO-TTUSER-1" }
          : {
              ad_format: "SINGLE_VIDEO", video_info: { video_id: cr.video_id, file_name: cr.label }, image_info: [{ web_uri: `DEMO-IMG-${cr.material_id}` }],
              identity_type: "CUSTOMIZED_USER", identity_id: "DEMO-CUSTOM-1",
            },
      })),
      ad_text_list: (a.texts ?? []).map((x) => ({ ad_text: x })), call_to_action_list: (a.ctas ?? []).map((x) => ({ call_to_action: x })),
      landing_page_url_list: (a.landing ?? []).map((x) => ({ landing_page_url: x })),
      ...(a.page_ids?.length ? { page_list: [{ page_id: adv.endsWith("2") ? "DEMO-FORM-2" : "DEMO-FORM-1" }] } : {}),
      ad_configuration: {
        identity_type: "TT_USER", identity_id: "DEMO-TTUSER-1", ...(a.cta_dynamic ? { call_to_action_id: "DEMO-CTA-SET" } : {}),
        ...(a.utm?.length ? { utm_params: a.utm } : {}),
      },
    })),
  };
}

/** The source campaign with its (not deleted) ad groups and ads, as TikTok returns them. Cached 5 minutes. */
export async function readTree(bid: number, adv: string, ctype: AdsCtype, cid: string, fresh = false): Promise<SrcTree> {
  if (!/^[\w-]{3,40}$/.test(adv) || !/^[\w-]{3,40}$/.test(cid)) throw new Error("Kempen tidak sah.");
  const conn = await getConn(bid);
  if (!conn) throw new Error(NO_CONN);
  const accounts = await smartAccounts(bid, !!conn.demo);
  if (!accounts.some((a) => a.advertiser_id === adv)) throw new Error("Akaun iklan ini bukan milik brand ini.");
  if (conn.demo) {
    const d = await demoTree(bid, adv, ctype, cid);
    if (!d) throw new Error("Kempen tidak dijumpai dalam akaun iklan ini.");
    return d;
  }
  const key = `${adv}:copy:${ctype}:${cid}`;
  if (!fresh) {
    const hit = await cacheGet<SrcTree>(bid, key, TREE_TTL_MIN);
    if (hit) return hit;
  }
  const token = await liveToken(bid);
  const tree = await withTtContext(bid, "ui", 45_000, async () => {
    const pre = ctype === "SMART" ? "/smart_plus" : "";
    const c = await ttFetch(`${pre}/campaign/get/`, { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [cid] }, page_size: 1 } });
    const campaign = (c?.list ?? [])[0];
    if (!campaign) throw new Error("Kempen tidak dijumpai dalam akaun iklan ini.");
    if (ctype === "MANUAL" && str(campaign.campaign_automation_type) && str(campaign.campaign_automation_type) !== "MANUAL")
      throw new Error("Kempen ini bukan kempen Manual.");
    const adgroups = (await pages(`${pre}/adgroup/get/`, token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 2)).filter(notDeleted);
    const ads = (await pages(`${pre}/ad/get/`, token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 12)).filter(notDeleted);
    return { ctype, adv, campaign, adgroups, ads } as SrcTree;
  });
  await cachePut(bid, key, tree);
  return tree;
}

/** Campaigns of one account the page offers (TTAM: Manual + Smart+; GMV Max never listed). */
export async function copyCampaigns(bid: number, adv: string) {
  const p = await loadAdsCampaigns(bid, [adv]);
  return {
    error: p.accounts?.find((a) => a.advertiser_id === adv)?.error ?? null,
    campaigns: p.campaigns.filter((c) => c.advertiser_id === adv).map((c) => ({
      campaign_id: c.campaign_id, name: c.name, ctype: c.ctype, objective: c.objective, status: c.status,
      budget: c.budget, budget_mode: c.budget_mode, cbo: c.cbo, created: c.created,
    })),
  };
}

/** Ad groups of one campaign (Salin Ad Group's picker). */
export async function copyAdgroups(bid: number, adv: string, ctype: AdsCtype, cid: string) {
  const t = await readTree(bid, adv, ctype, cid);
  const count = new Map<string, number>();
  for (const a of t.ads) count.set(str(a.adgroup_id), (count.get(str(a.adgroup_id)) ?? 0) + 1);
  return t.adgroups.map((g) => ({
    adgroup_id: str(g.adgroup_id), name: str(g.adgroup_name), status: str(g.operation_status), ads: count.get(str(g.adgroup_id)) ?? 0,
    budget: posNum(g.budget) ? Number(g.budget) : null, budget_mode: g.budget_mode ? str(g.budget_mode) : null, aco: isAcoGroup(g),
  }));
}

/**
 * Salin Tersuai "which ads": one campaign's ad groups with their ads, the bid each group uses and (Smart+) its
 * targeting mode — so the page can show what the copy's bid and age / gender override will change.
 */
export async function copyAdList(bid: number, adv: string, ctype: AdsCtype, cid: string) {
  const t = await readTree(bid, adv, ctype, cid);
  return t.adgroups.map((g) => ({
    adgroup_id: str(g.adgroup_id), name: str(g.adgroup_name), aco: isAcoGroup(g), bid: bidOf(g),
    targeting: ctype === "SMART" ? (str(g.targeting_optimization_mode) === "MANUAL" ? "MANUAL" : "AUTOMATIC") : "MANUAL",
    ads: t.ads.filter((a) => str(a.adgroup_id) === str(g.adgroup_id)).map((a) => ({
      ad_id: adIdOf(a), name: str(a.ad_name) || adIdOf(a), status: str(a.operation_status), spark: isSparkAd(a),
    })),
  }));
}

/* ── Matching one target account ────────────────────────────────── */

type Ref = { identity_type: string; identity_id: string; identity_authorized_bc_id?: string };
type Acc = { assets: Map<string, BatchAsset>; ctas: Map<string, CtaCopy>; warnings: Set<string> };
type Mapper = {
  same: boolean; tgt: string; tgtName: string; srcAdv: string; src: WizContext; dst: WizContext;
  knownV: Map<string, string>; knownI: Map<string, string>; lib: Map<string, { lib: number; target: string | null }>;
  cur: string; pick: Record<string, string>; checks: Map<string, IdCheck>;
  /** The whole copy's asset list (an identity made in this account is one of its steps). */
  acc: Acc;
  /** Instant Page / form chosen per source page (page_map), and the checks shown before sending. */
  pagePick: Record<string, string>; pageChecks: Map<string, PageCheck>;
};

function identityLabel(ctx: WizContext, type: string, id: string) {
  const i = ctx.identities.find((x) => x.identity_id === id && x.identity_type === type) ?? ctx.identities.find((x) => x.identity_id === id);
  return i ? (i.username ? `@${i.username}` : i.name) : id;
}
type WizIdent = WizContext["identities"][number];
const identName = (i: WizIdent) => (i.username ? `@${i.username}` : i.name);
/** A TikTok account that can show a new (pushed) video as an ad. */
const pushable = (i: WizIdent) => (i.identity_type === "TT_USER" || i.identity_type === "BC_AUTH_TT") && i.can_push;
const ID_RANK: Record<IdCheck["status"], number> = { same: 0, matched: 0, replaced: 1, select: 2, missing: 3 };

/**
 * Delivers on TikTok (Automatic placement, or Select placement that includes TikTok). TikTok no longer accepts a custom
 * identity (CUSTOMIZED_USER, non-Spark) on new ads there — since 15 Jan 2026, for new and existing ad accounts.
 */
function onTiktok(g: Record<string, any>): boolean {
  const type = str(g.placement_type ?? g.targeting_spec?.placement_type);
  if (type !== "PLACEMENT_TYPE_NORMAL") return true;
  const pl = g.placements ?? g.targeting_spec?.placements;
  return Array.isArray(pl) ? pl.map(str).includes("PLACEMENT_TIKTOK") : true;
}

/**
 * The identity a copied ad uses in the target account. Never guesses: an identity that can't be matched (or a custom
 * identity TikTok no longer accepts) is recorded as a check that needs a choice, and the plan can't be sent until it has one.
 */
function mapIdentity(m: Mapper, type: string, id: string, bc: string | null, override: string | undefined, opt: { spark: boolean; tiktok: boolean }): Ref {
  const out = (i: { identity_type: string; identity_id: string; bc_id: string | null }): Ref => ({
    identity_type: i.identity_type, identity_id: i.identity_id, ...(i.identity_type === "BC_AUTH_TT" && i.bc_id ? { identity_authorized_bc_id: i.bc_id } : {}),
  });
  const key = `${type}|${id}`;
  const s = m.src.identities.find((i) => i.identity_id === id && i.identity_type === type) ?? m.src.identities.find((i) => i.identity_id === id);
  const source = s ? identName(s) : type === "CUSTOMIZED_USER" ? "Identiti tersuai" : id;
  const usable = (i: WizIdent) => pushable(i) || (!opt.tiktok && i.identity_type === "CUSTOMIZED_USER");
  const options = m.dst.identities.filter(usable).map((i) => ({ id: i.identity_id, name: i.username ? `${i.name} (@${i.username})` : i.name }));
  // A custom identity on placements without TikTok, readable in the source and in another account: it can be made there.
  const canCreate = type === "CUSTOMIZED_USER" && !opt.tiktok && !opt.spark && !m.same && !!s;
  const note = (status: IdCheck["status"], to: WizIdent | null, reason: string | null, ck = key, picked = false, made?: { name: string }) => {
    const prev = m.checks.get(ck);
    const pickable = status === "select" || picked;
    if (!prev || ID_RANK[status] > ID_RANK[prev.status])
      m.checks.set(ck, {
        key, source, source_type: type, status, to: made ? made.name : to ? identName(to) : null, reason, options: pickable ? options : [], spark: opt.spark,
        pickable, chosen: made ? CREATE_IDENTITY : picked && to ? to.identity_id : null, ...(pickable && canCreate ? { can_create: true } : {}),
      });
  };
  const hold: Ref = { identity_type: type, identity_id: id, ...(bc ? { identity_authorized_bc_id: bc } : {}) };

  if (override && !opt.spark) {
    const o = m.dst.identities.find((i) => i.identity_id === override);
    if (!o) throw new Error("Identiti yang dipilih tiada dalam akaun ini.");
    if (o.identity_type === "CUSTOMIZED_USER" && opt.tiktok) throw new Error("Identiti tersuai tidak lagi diterima TikTok untuk penempatan TikTok/Automatik — pilih akaun TikTok.");
    note("replaced", o, null, `${key}>${override}`);
    return out(o);
  }
  if (type === "CUSTOMIZED_USER" && opt.tiktok && !opt.spark) {
    const o = m.dst.identities.find((i) => i.identity_id === m.pick[key] && pushable(i));
    if (o) { note("replaced", o, "Identiti tersuai ditukar — TikTok tidak lagi menerimanya untuk penempatan TikTok/Automatik.", key, true); return out(o); }
    note(options.length ? "select" : "missing", null, options.length
      ? "Identiti tersuai tidak lagi diterima TikTok untuk penempatan TikTok/Automatik — pilih akaun TikTok."
      : "Identiti tersuai tidak lagi diterima TikTok, dan akaun ini tiada akaun TikTok yang boleh menyiarkan iklan — sambungkan akaun TikTok dahulu.");
    return hold;
  }
  if (m.same) { note("same", s ?? null, null); return hold; }
  if (!s) { note("missing", null, "Identiti iklan sumber tidak dapat dibaca — sambung semula akaun TikTok itu atau salin ke akaun yang sama."); return hold; }
  const d = type === "CUSTOMIZED_USER"
    ? m.dst.identities.find((i) => i.identity_type === "CUSTOMIZED_USER" && lc(i.name) === lc(s.name))
    : m.dst.identities.find((i) => i.identity_type === type && !!s.username && lc(i.username) === lc(s.username))
      ?? m.dst.identities.find((i) => i.identity_type !== "CUSTOMIZED_USER" && !!s.username && lc(i.username) === lc(s.username));
  if (d) { note("matched", d, null); return out(d); }
  if (opt.spark) {
    note("missing", null, "Iklan Spark guna siaran akaun TikTok ini — sambungkan akaun yang sama ke akaun iklan ini dahulu.");
    return hold;
  }
  if (canCreate && s && m.pick[key] === CREATE_IDENTITY) {
    // Made in the target as the account's first step (same name there = reused); its new ID replaces IDCOPY_<id>.
    const k = `${m.tgt}|identity|${id}`;
    if (!m.acc.assets.has(k))
      m.acc.assets.set(k, { adv: m.tgt, adv_name: m.tgtName, kind: "identity", src: id, src_adv: m.srcAdv, lib: null, name: s.name, avatar: s.avatar ?? null });
    note("replaced", null, "Identiti tersuai ini dicipta dalam akaun sasaran dahulu (nama dan avatar yang sama; nama yang sudah ada digunakan semula).", key, true, { name: s.name });
    return { identity_type: "CUSTOMIZED_USER", identity_id: `${DPH}${id}` };
  }
  const o = m.dst.identities.find((i) => i.identity_id === m.pick[key] && usable(i));
  if (o) { note("replaced", o, null, key, true); return out(o); }
  note(options.length || canCreate ? "select" : "missing", null, canCreate
    ? "Identiti tersuai ini tiada dalam akaun sasaran — pilih identiti lain, atau cipta identiti yang sama di sana."
    : options.length
      ? "Identiti ini tiada dalam akaun sasaran — pilih identiti lain."
      : "Tiada identiti yang boleh digunakan dalam akaun ini — sambungkan akaun TikTok dahulu.");
  return hold;
}
function mapPixel(m: Mapper, id: unknown, override?: string): string | null {
  if (!has(id) || id === 0 || id === "0") return null;
  const pid = str(id);
  if (override) {
    if (!m.dst.pixels.some((p) => p.pixel_id === override)) throw new Error("Pixel yang dipilih tiada dalam akaun ini.");
    return override;
  }
  if (m.same || m.dst.pixels.some((p) => p.pixel_id === pid)) return pid;
  const s = m.src.pixels.find((p) => p.pixel_id === pid);
  const d = s ? m.dst.pixels.find((p) => lc(p.name) === lc(s.name)) : null;
  if (!d) throw new Error(`Akaun ini tiada Pixel "${s?.name ?? pid}" — sediakan Pixel dalam akaun sasaran dahulu.`);
  return d.pixel_id;
}
function mapAudiences(m: Mapper, acc: Acc, ids: unknown): string[] {
  const list = (Array.isArray(ids) ? ids : []).map(str).filter(Boolean);
  if (m.same || !list.length) return list;
  const out: string[] = [], miss: string[] = [];
  for (const id of list) {
    if (m.dst.audiences.some((a) => a.id === id)) { out.push(id); continue; }
    const s = m.src.audiences.find((a) => a.id === id);
    const d = s ? m.dst.audiences.find((a) => lc(a.name) === lc(s.name)) : null;
    if (d) out.push(d.id); else miss.push(s?.name ?? id);
  }
  if (miss.length) acc.warnings.add(`${m.tgtName} · Audiens tiada: ${miss.join(", ")} — dibuang dari salinan.`);
  return out;
}
/**
 * An Instant Page / instant form in another account (WP-19): the page of the same name and kind there, else the one the
 * user picked (page_map); otherwise a check that needs a choice — the plan can't be sent until it has one.
 */
function mapPage(m: Mapper, id: unknown): string | null {
  if (!has(id) || id === 0 || id === "0") return null;
  const pid = str(id);
  if (m.same || m.dst.pages.some((p) => p.page_id === pid)) return pid;
  const s = m.src.pages.find((p) => p.page_id === pid);
  const kind = s?.kind ?? null;
  const pool = m.dst.pages.filter((p) => !kind || p.kind === kind);
  const options = pool.map((p) => ({ id: p.page_id, name: p.name }));
  const form = kind === "INSTANT_FORM";
  const set = (status: PageCheck["status"], to: WizContext["pages"][number] | null, reason: string | null) => {
    if (m.pageChecks.has(pid)) return;
    const pickable = status === "select" || status === "replaced";
    m.pageChecks.set(pid, {
      key: pid, source: s?.name ?? pid, kind, status, to: to?.name ?? null, reason, options: pickable ? options : [], pickable,
      chosen: status === "replaced" && to ? to.page_id : null,
    });
  };
  const chosen = pool.find((p) => p.page_id === m.pagePick[pid]);
  if (chosen) { set("replaced", chosen, null); return chosen.page_id; }
  const same = s ? pool.find((p) => lc(p.name) === lc(s.name)) : undefined;
  if (same) { set("matched", same, null); return same.page_id; }
  set(options.length ? "select" : "missing", null, options.length
    ? form ? "Borang segera ini tiada dalam akaun sasaran — pilih borang akaun ini, atau kongsi borang yang sama melalui Business Center."
      : kind ? "Instant Page ini tiada dalam akaun sasaran — pilih Instant Page akaun ini."
      : "Halaman ini tidak dijumpai dalam akaun sumber — pilih halaman akaun sasaran."
    : form ? "Akaun ini tiada borang segera — cipta borang atau kongsi borang melalui Business Center dahulu."
      : kind ? "Akaun ini tiada Instant Page — cipta Instant Page dalam akaun ini dahulu."
      : "Akaun ini tiada Instant Page atau borang segera — cipta dahulu.");
  return pid;
}
function mapApp(m: Mapper, id: unknown): string | null {
  if (!has(id) || id === 0 || id === "0") return null;
  const aid = str(id);
  if (m.same || m.dst.apps.some((a) => a.app_id === aid)) return aid;
  throw new Error("Aplikasi kempen ini tiada dalam akaun ini — tambah aplikasi yang sama dahulu.");
}
function mapVideo(m: Mapper, acc: Acc, id: unknown, name?: string): string | null {
  if (!has(id)) return null;
  const vid = str(id);
  if (m.same) return vid;
  const known = m.knownV.get(vid) ?? m.lib.get(vid)?.target ?? null;
  if (known) return known;
  const k = `${m.tgt}|video|${vid}`;
  if (!acc.assets.has(k))
    acc.assets.set(k, { adv: m.tgt, adv_name: m.tgtName, kind: "video", src: vid, src_adv: m.srcAdv, lib: m.lib.get(vid)?.lib ?? null, name: name || vid });
  return `${VPH}${vid}`;
}
function mapImage(m: Mapper, acc: Acc, id: unknown, name?: string, cover?: boolean): string | null {
  if (!has(id)) return null;
  const img = str(id);
  if (m.same) return img;
  const known = m.knownI.get(img);
  if (known) return known;
  const k = `${m.tgt}|image|${img}`;
  if (!acc.assets.has(k)) acc.assets.set(k, { adv: m.tgt, adv_name: m.tgtName, kind: "image", src: img, src_adv: m.srcAdv, lib: null, name: name || img, ...(cover ? { cover: true } : {}) });
  return `${IPH}${img}`;
}
function mapCta(m: Mapper, acc: Acc, id: unknown): string | null {
  if (!has(id) || id === 0 || id === "0") return null;
  const cid = str(id);
  if (m.same) return cid;
  const k = `${m.tgt}|${cid}`;
  if (!acc.ctas.has(k)) acc.ctas.set(k, { adv: m.tgt, adv_name: m.tgtName, src: cid, src_adv: m.srcAdv });
  return `${CTA_PH}${cid}`;
}
function local(m: Mapper, raw: Record<string, any>, fields: string[]) {
  if (m.same) return;
  for (const f of fields) {
    const v = raw?.[f];
    if (has(v) && v !== 0 && v !== "0" && v !== false) throw new Error(`Tetapan ${f} khusus akaun sumber — salin ke akaun yang sama sahaja.`);
  }
}

/* ── Building one copy ──────────────────────────────────────────── */

type Sched = { start: Date; end: Date | null } | null;
type UnitIn = {
  copy: number; tree: SrcTree; m: Mapper; acc: Acc; name: string; rid: string; status: CopyStatus; cleanup: boolean;
  sched: Sched; budget: number | null; pixel?: string; identity?: string;
  /** Salin Tersuai (WP-19): the bid, gender and age preset of this copy, and the source ads to copy (null = all). */
  bid?: number | null; gender?: string; age?: string; ads?: Set<string> | null;
  /** Salin Ad Group: the ad groups, copies of each, their status, and the target campaign (null = new). */
  groups?: string[]; groupCopies?: number; groupStatus?: CopyStatus; existing?: { id: string; name: string; cbo: boolean } | null; gsfx?: (n: number) => string;
};

function schedule(g: Record<string, any>, sched: Sched, lifetime: boolean, gname: string): Record<string, unknown> {
  const now = new Date();
  if (sched) {
    if (lifetime && !sched.end) throw new Error(`Ad group "${gname}" guna bajet sepanjang hayat — jadual tersuai perlukan tarikh tamat.`);
    const start = sched.start.getTime() < now.getTime() ? now : sched.start;
    if (sched.end && sched.end.getTime() <= start.getTime() + 3600_000) throw new Error("Tarikh tamat mesti sekurang-kurangnya sejam selepas tarikh mula.");
    return { schedule_type: sched.end ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW", schedule_start_time: utc(start), ...(sched.end ? { schedule_end_time: utc(sched.end) } : {}) };
  }
  const type = str(g.schedule_type) || "SCHEDULE_FROM_NOW";
  const rawStart = g.schedule_start_time ? fromUtc(str(g.schedule_start_time)) : now;
  const start = Number.isNaN(rawStart.getTime()) || rawStart.getTime() < now.getTime() ? now : rawStart;
  if (type === "SCHEDULE_START_END") {
    const end = g.schedule_end_time ? fromUtc(str(g.schedule_end_time)) : null;
    if (!end || Number.isNaN(end.getTime()) || end.getTime() <= now.getTime() + 3600_000)
      throw new Error(`Jadual ad group "${gname}" sudah tamat — guna Salin Tersuai dengan jadual sendiri.`);
    return { schedule_type: type, schedule_start_time: utc(start), schedule_end_time: utc(end) };
  }
  return { schedule_type: "SCHEDULE_FROM_NOW", schedule_start_time: utc(start) };
}

function buildUnit(u: UnitIn): CopyUnit {
  const { tree, m, acc } = u;
  const smart = tree.ctype === "SMART";
  const c = tree.campaign;
  const steps: CopyStep[] = [];
  const campLevel = campaignLevelBudget(c);
  const cbo = u.existing ? u.existing.cbo : isCboRaw(c);
  let n = 0;
  const rid = () => shiftRid(u.rid, n++);

  if (!u.existing) {
    const body: Record<string, unknown> = { advertiser_id: m.tgt, ...pick(c, smart ? S_CAMPAIGN : M_CAMPAIGN) };
    if (body.app_id) body.app_id = mapApp(m, body.app_id);
    if (smart && has(c.excluded_audience_ids)) body.excluded_audience_ids = mapAudiences(m, acc, c.excluded_audience_ids);
    if (!campLevel) delete body.budget;
    else if (u.budget != null) body.budget = u.budget;
    Object.assign(body, { campaign_name: u.name, operation_status: "DISABLE", request_id: rid() });
    steps.push({
      step: "campaign", kind: "campaign", name: u.name, path: smart ? "/smart_plus/campaign/create/" : "/campaign/create/", body,
      note: "Kempen baharu dicipta dalam keadaan dihentikan sementara dahulu.",
    });
  }

  const want = u.groups ? new Set(u.groups) : null;
  const picks = u.ads ?? null;
  const pickedIn = (g: Record<string, any>) => !picks || tree.ads.some((a) => str(a.adgroup_id) === str(g.adgroup_id) && picks.has(adIdOf(a)));
  const srcGroups = tree.adgroups.filter((g) => (!want || want.has(str(g.adgroup_id))) && pickedIn(g));
  const aco = srcGroups.filter(isAcoGroup);
  if (aco.length) acc.warnings.add(`${str(c.campaign_name)} · ${aco.length} ad group Smart Creative/ACO tidak disalin (TikTok membina iklannya sendiri) — guna "Salin sebagai Smart+" untuk membinanya semula.`);
  const groups = srcGroups.filter((g) => !isAcoGroup(g));
  if (!groups.length) throw new Error("Tiada ad group yang boleh disalin dalam kempen ini.");
  if (groups.length > COPY_LIMITS.adgroups) throw new Error(`Kempen ini ada ${groups.length} ad group — maksimum ${COPY_LIMITS.adgroups}.`);

  let adCount = 0, groupCount = 0;
  let firstIdentity = "", firstPixel: string | null = null;
  const per = Math.max(1, Math.min(COPY_LIMITS.copies, u.groupCopies ?? 1));
  for (const g of groups) {
    const gid = str(g.adgroup_id);
    const ads = tree.ads.filter((a) => str(a.adgroup_id) === gid && (!picks || picks.has(adIdOf(a))));
    if (!ads.length) { acc.warnings.add(`${str(c.campaign_name)} · Ad group "${str(g.adgroup_name)}" tiada iklan — tidak disalin.`); continue; }
    if (ads.length > COPY_LIMITS.ads) throw new Error(`Ad group "${str(g.adgroup_name)}" ada ${ads.length} iklan — maksimum ${COPY_LIMITS.ads}.`);
    local(m, g, smart ? S_ADGROUP_LOCAL : M_ADGROUP_LOCAL);
    if (smart) local(m, g.targeting_spec ?? {}, ["saved_audience_id"]);
    for (let k = 1; k <= per; k++) {
      const key = per > 1 ? `${gid}~${k}` : gid;
      const gname = u.gsfx ? nameWith(str(g.adgroup_name), u.gsfx(groupCount)) : str(g.adgroup_name);
      const lifetime = /TOTAL/.test(str(g.budget_mode));
      const b: Record<string, unknown> = {
        advertiser_id: m.tgt, campaign_id: u.existing ? u.existing.id : NEW_CAMPAIGN, ...pick(g, smart ? S_ADGROUP : M_ADGROUP),
        adgroup_name: gname, request_id: rid(),
      };
      // Budget: the campaign's when it optimises it (CBO); otherwise the ad group's (Salin Tersuai may set it).
      if (cbo) { delete b.budget; delete b.budget_mode; }
      else {
        if (!posNum(g.budget) && !(u.budget != null && !campLevel)) throw new Error(`Ad group "${str(g.adgroup_name)}" tiada bajet sendiri — salin ke kempen CBO atau Kempen baharu.`);
        if (u.budget != null && !campLevel) b.budget = u.budget;
        // TikTok: a campaign budget below an ad group's budget limits delivery (Ads Manager warns; it isn't rejected).
        const cb = campLevel && !u.existing ? (u.budget ?? Number(c.budget)) : 0;
        const gb = Number(b.budget);
        if (cb > 0 && gb > cb && /TOTAL/.test(str(c.budget_mode)) === /TOTAL/.test(str(g.budget_mode)))
          acc.warnings.add(`${m.tgtName} · ${u.existing ? u.existing.name : u.name} · Bajet ad group "${gname}" (${m.cur} ${gb}) melebihi bajet kempen (${m.cur} ${cb}) — TikTok menghadkan belanja kepada bajet kempen; penghantaran boleh terjejas.`);
      }
      if (b.app_id) b.app_id = mapApp(m, b.app_id);
      // Salin Tersuai bid: replaces the bid the source ad group uses (target ROAS / target cost / bid); lowest cost has none.
      if (u.bid != null) {
        const bk = bidOf(g).kind;
        if (bk === "none") acc.warnings.add(`${m.tgtName} · ${u.existing ? u.existing.name : u.name} · ${gname} · Ad group ini guna kos terendah (tiada bida) — bida salinan tidak digunakan.`);
        else b[BID_FIELD[bk]] = u.bid;
      }
      const px = mapPixel(m, g.pixel_id, u.pixel);
      if (px) { b.pixel_id = px; firstPixel ??= px; }
      const tt = onTiktok(g);
      if (has(g.identity_id)) Object.assign(b, mapIdentity(m, str(g.identity_type), str(g.identity_id), g.identity_authorized_bc_id ? str(g.identity_authorized_bc_id) : null, u.identity, { spark: false, tiktok: tt }));
      // deep funnel tracked by the same pixel follows it
      if (has(b.deep_funnel_event_source_id) && str(b.deep_funnel_event_source_id) === str(g.pixel_id) && px) b.deep_funnel_event_source_id = px;
      else if (has(b.deep_funnel_event_source_id)) local(m, g, ["deep_funnel_event_source_id"]);
      if (smart) {
        const ts: Record<string, unknown> = (clean(Object.fromEntries(S_TARGETING.map((f) => [f, g.targeting_spec?.[f]]))) as Record<string, unknown>) ?? {};
        const inc = mapAudiences(m, acc, g.targeting_spec?.audience_ids);
        const exc = mapAudiences(m, acc, g.targeting_spec?.excluded_audience_ids);
        if (inc.length) ts.audience_ids = inc;
        if (exc.length) ts.excluded_audience_ids = exc;
        b.targeting_spec = ts;
      } else {
        const inc = mapAudiences(m, acc, g.audience_ids);
        const exc = mapAudiences(m, acc, g.excluded_audience_ids);
        if (inc.length) b.audience_ids = inc;
        if (exc.length) b.excluded_audience_ids = exc;
      }
      // Salin Tersuai gender / age. Smart+ automatic targeting: age as 18+ / 25+ only, gender not at all (or as
      // suggestions when the source uses audience suggestions) — TikTok ignores the rest without an error, so say so.
      if (u.gender || u.age) {
        const ages = u.age ? COPY_AGE_SETS[u.age] : null;
        const tsp = (smart ? b.targeting_spec : b) as Record<string, unknown>;
        const auto = smart && str(g.targeting_optimization_mode) !== "MANUAL";
        const suggest = auto && (g.suggestion_audience_enabled === true || g.suggestion_audience_enabled === "true");
        if (!auto || suggest) {
          if (u.gender) tsp.gender = u.gender;
          if (ages) tsp.age_groups = ages;
          if (suggest) acc.warnings.add(`${m.tgtName} · ${u.existing ? u.existing.name : u.name} · ${gname} · Sasaran automatik Smart+ — jantina dan umur salinan dihantar sebagai cadangan audiens sahaja.`);
        } else {
          if (ages && SPC_AGE[u.age!]) { tsp.spc_audience_age = SPC_AGE[u.age!]; delete tsp.age_groups; }
          else if (ages) acc.warnings.add(`${m.tgtName} · ${u.existing ? u.existing.name : u.name} · ${gname} · Sasaran automatik Smart+ hanya menerima umur 18+ atau 25+ — umur salinan tidak digunakan.`);
          if (u.gender) acc.warnings.add(`${m.tgtName} · ${u.existing ? u.existing.name : u.name} · ${gname} · Sasaran automatik Smart+ tidak menerima jantina — jantina salinan tidak digunakan.`);
        }
      }
      Object.assign(b, schedule(g, u.sched, lifetime, str(g.adgroup_name)));
      b.operation_status = u.groupStatus ?? (str(g.operation_status) === "DISABLE" ? "DISABLE" : "ENABLE");
      steps.push({ step: `adgroup:${key}`, kind: "adgroup", name: gname, path: smart ? "/smart_plus/adgroup/create/" : "/adgroup/create/", body: b });
      groupCount++;

      const ph = `${NEW_ADGROUP}${key}`;
      if (smart) {
        for (const a of ads) {
          const ab = smartAd(m, acc, a, ph, u, px, tt);
          firstIdentity ||= identityLabel(m.dst, str((ab.ad_configuration as any)?.identity_type), str((ab.ad_configuration as any)?.identity_id));
          steps.push({ step: `ad:${key}:${str(a.smart_plus_ad_id)}`, kind: "ads", name: str(a.ad_name) || str(a.smart_plus_ad_id), path: "/smart_plus/ad/create/", body: ab, ads: 1 });
          adCount++;
        }
      } else {
        const creatives = ads.map((a) => manualCreative(m, acc, a, u, px, str(g.pixel_id), tt));
        if (!firstIdentity && creatives[0]) firstIdentity = identityLabel(m.dst, str(creatives[0].identity_type), str(creatives[0].identity_id));
        for (let i = 0; i < creatives.length; i += 20) {
          const part = creatives.slice(i, i + 20);
          steps.push({
            step: `ads:${key}:${i / 20}`, kind: "ads", name: `${gname} · ${part.length} iklan`, path: "/ad/create/",
            body: { advertiser_id: m.tgt, adgroup_id: ph, creatives: part }, ads: part.length,
          });
          adCount += part.length;
        }
      }
    }
  }
  if (!groupCount) throw new Error("Tiada ad group dengan iklan untuk disalin.");

  if (!u.existing && (u.status === "ENABLE" || u.cleanup)) {
    const on = u.status === "ENABLE";
    steps.push({
      step: "finish", kind: "finish", name: on ? "Hidupkan kempen" : "Padam jika tiada iklan", path: statusPath(tree.ctype),
      body: { advertiser_id: m.tgt, campaign_ids: [NEW_CAMPAIGN], operation_status: on ? "ENABLE" : "DELETE" },
      note: on
        ? u.cleanup ? "Dihantar selepas semua langkah. Jika tiada iklan berjaya dicipta, kempen dipadam (DELETE) dan tidak dihidupkan." : "Dihantar selepas semua langkah, jika sekurang-kurangnya satu iklan berjaya dicipta."
        : "Dihantar hanya jika tiada iklan berjaya dicipta — kempen kosong itu dipadam.",
    });
  }
  return {
    copy: u.copy, adv: m.tgt, adv_name: m.tgtName, ctype: tree.ctype, source_campaign_id: str(c.campaign_id), source_name: str(c.campaign_name),
    name: u.existing ? u.existing.name : u.name, existing: u.existing?.id ?? null, adgroups: groupCount, ads: adCount,
    identity: firstIdentity, pixel: firstPixel ? m.dst.pixels.find((p) => p.pixel_id === firstPixel)?.name ?? firstPixel : null, steps,
    sunset: !smart && isSunsetCampaign(c),
  };
}

function manualCreative(m: Mapper, acc: Acc, a: Record<string, any>, u: UnitIn, px: string | null, srcPixel: string, tt: boolean): Record<string, unknown> {
  local(m, a, M_AD_LOCAL);
  const cr = pick(a, M_AD);
  delete cr.avatar_icon_web_uri;
  const spark = has(a.tiktok_item_id);
  Object.assign(cr, mapIdentity(m, str(a.identity_type), str(a.identity_id), a.identity_authorized_bc_id ? str(a.identity_authorized_bc_id) : null, spark ? undefined : u.identity, { spark, tiktok: tt }));
  if (spark) {
    // Spark post (pull): the post is the creative — no video / images / music / text of our own.
    for (const k of ["video_id", "image_ids", "music_id", "ad_text"]) delete cr[k];
    cr.tiktok_item_id = str(a.tiktok_item_id);
  } else {
    const adName = str(a.ad_name) || undefined;
    const v = mapVideo(m, acc, a.video_id, adName);
    if (v) cr.video_id = v;
    const imgs = (Array.isArray(a.image_ids) ? a.image_ids : []).map((x: unknown) => mapImage(m, acc, x, adName, has(a.video_id))).filter(Boolean);
    if (imgs.length) cr.image_ids = imgs;
  }
  if (has(a.tracking_pixel_id) && a.tracking_pixel_id !== 0 && a.tracking_pixel_id !== "0")
    cr.tracking_pixel_id = str(a.tracking_pixel_id) === srcPixel && px ? px : mapPixel(m, a.tracking_pixel_id);
  const page = mapPage(m, a.page_id);
  if (page) cr.page_id = page;
  const cta = mapCta(m, acc, a.call_to_action_id);
  if (cta) cr.call_to_action_id = cta;
  if (has(a.tracking_app_id) && a.tracking_app_id !== "0") cr.tracking_app_id = mapApp(m, a.tracking_app_id);
  cr.operation_status = str(a.operation_status) === "DISABLE" ? "DISABLE" : "ENABLE";
  return cr;
}

function smartAd(m: Mapper, acc: Acc, a: Record<string, any>, ph: string, u: UnitIn, px: string | null, tt: boolean): Record<string, unknown> {
  local(m, a, S_AD_LOCAL);
  local(m, a.ad_configuration ?? {}, S_CONFIG_LOCAL);
  const b: Record<string, unknown> = { advertiser_id: m.tgt, adgroup_id: ph, ...pick(a, S_AD) };
  const pagesIn = Array.isArray(a.page_list) ? a.page_list : [];
  const pl = pagesIn.map((p: any) => mapPage(m, p?.page_id)).filter((x: string | null): x is string => !!x).map((page_id: string) => ({ page_id }));
  if (pl.length) b.page_list = pl;
  const ci = (Array.isArray(a.creative_list) ? a.creative_list : []).map((cr: any) => {
    const x = cr?.creative_info ?? {};
    const info: Record<string, unknown> = { ...pick(x, S_CREATIVE) };
    if (has(x.identity_id)) Object.assign(info, mapIdentity(m, str(x.identity_type), str(x.identity_id), x.identity_authorized_bc_id ? str(x.identity_authorized_bc_id) : null, has(x.tiktok_item_id) ? undefined : u.identity, { spark: has(x.tiktok_item_id), tiktok: tt }));
    if (!has(x.tiktok_item_id)) {
      if (x.video_info?.video_id) info.video_info = { ...(clean(x.video_info) as object), video_id: mapVideo(m, acc, x.video_info.video_id, str(x.video_info.file_name)) };
      const imgs = (Array.isArray(x.image_info) ? x.image_info : []).map((i: any) => mapImage(m, acc, i?.web_uri, str(a.ad_name) || undefined)).filter(Boolean).map((web_uri: string) => ({ web_uri }));
      if (imgs.length) info.image_info = imgs;
    } else delete info.music_info;
    return { creative_info: info };
  });
  if (!ci.length) throw new Error(`Iklan "${str(a.ad_name)}" tiada kreatif untuk disalin.`);
  b.creative_list = ci;
  const conf = a.ad_configuration ?? {};
  const cf: Record<string, unknown> = pick(conf, S_AD_CONFIG);
  if (!has(cf.utm_params) && has(a.utm_params)) cf.utm_params = clean(a.utm_params);
  if (has(conf.identity_id)) Object.assign(cf, mapIdentity(m, str(conf.identity_type), str(conf.identity_id), conf.identity_authorized_bc_id ? str(conf.identity_authorized_bc_id) : null, u.identity, { spark: false, tiktok: tt }));
  const cta = mapCta(m, acc, conf.call_to_action_id ?? a.call_to_action_id);
  if (cta) cf.call_to_action_id = cta;
  const ti = cf.tracking_info as Record<string, unknown> | undefined;
  if (ti?.tracking_pixel_id) ti.tracking_pixel_id = px ?? mapPixel(m, ti.tracking_pixel_id);
  if (ti) { local(m, ti, ["tracking_message_event_set_id", "tracking_offline_event_set_ids"]); if (ti.tracking_app_id) ti.tracking_app_id = mapApp(m, ti.tracking_app_id); }
  if (Object.keys(cf).length) b.ad_configuration = cf;
  b.operation_status = str(a.operation_status) === "DISABLE" ? "DISABLE" : "ENABLE";
  return b;
}

/* ── The whole copy ─────────────────────────────────────────────── */

const RID_STRIDE = 2000;

/** TikTok's advertiser status while it is still reviewing the account (anything else not ENABLE = blocked / refused). */
const ACC_REVIEW = /PENDING|WAIT|UNAUDIT|AUDIT/;
const ACC_REVIEW_MSG = "Akaun iklan ini masih dalam semakan TikTok — salinan ke akaun ini akan gagal sehingga diluluskan.";
const ACC_OFF_MSG = "Akaun iklan ini tidak aktif di TikTok (disekat atau ditolak) — salinan ke akaun ini akan gagal.";
const SPARK_LOOKUPS = 12;
const SPARK_SOON_MS = 3 * 86_400_000;

/**
 * Before sending (WP-19), live accounts only: target accounts TikTok has not approved (or has blocked), and Spark
 * posts whose authorization in a target account has ended. Shown as warnings with the account name; reads only,
 * at most SPARK_LOOKUPS post lookups. A read that fails is skipped (the copy itself then reports TikTok's reason).
 */
async function preSendChecks(bid: number, advs: { id: string; name: string }[], sparkIds: string[]): Promise<string[]> {
  const out: string[] = [];
  let tok: string;
  try { tok = await liveToken(bid); } catch { return out; }
  try {
    const d = await withTtContext(bid, "ui", 15_000, () =>
      ttFetch("/advertiser/info/", { token: tok, query: { advertiser_ids: advs.map((a) => a.id), fields: ["advertiser_id", "status"] } }));
    for (const x of Array.isArray(d?.list) ? d.list : []) {
      const st = str(x?.status);
      if (!st || st === "STATUS_ENABLE") continue;
      const name = advs.find((a) => a.id === str(x?.advertiser_id))?.name ?? str(x?.advertiser_id);
      out.push(`${name} · ${ACC_REVIEW.test(st) ? ACC_REVIEW_MSG : ACC_OFF_MSG}`);
    }
  } catch { /* reported by the copy */ }
  let left = SPARK_LOOKUPS;
  for (const a of advs) {
    for (const id of sparkIds) {
      if (left-- <= 0) return out;
      try {
        const post = (await sparkPosts(bid, a.id, id, 1)).posts.find((p) => p.item_id === id);
        if (!post?.auth_end) continue; // not authorized there: the identity check already says so
        // A plain "YYYY-MM-DD HH:MM:SS" is read as UTC: if TikTok means MYT the real end is 8 h earlier, so this never
        // warns too early (only up to 8 h late).
        const s = post.auth_end;
        const end = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(" ", "T")}Z` : s);
        if (!Number.isFinite(end)) continue;
        const dmy = new Date(end + 8 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/");
        if (end < Date.now())
          out.push(`${a.name} · Kebenaran Spark siaran ${id} tamat pada ${dmy} — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads).`);
        else if (end - Date.now() < SPARK_SOON_MS)
          out.push(`${a.name} · Kebenaran Spark siaran ${id} tamat pada ${dmy} (kurang 3 hari lagi) — iklan salinan akan berhenti selepas itu; minta kod kebenaran baharu lebih awal.`);
      } catch { /* skipped */ }
    }
  }
  return out;
}

export async function planCopy(bid: number, raw: any): Promise<CopyPlan> {
  const mode: CopyMode = raw?.mode === "custom" || raw?.mode === "adgroup" ? raw.mode : "quick";
  const srcAdv = String(raw?.source_advertiser_id ?? "");
  const base = String(raw?.base_rid ?? "");
  if (!/^\d{10,19}$/.test(base)) throw new Error("Permintaan tidak sah — muat semula halaman.");
  const status: CopyStatus = raw?.status === "ENABLE" ? "ENABLE" : "DISABLE";
  const cleanup = raw?.cleanup !== false;
  const conn = await getConn(bid);
  if (!conn) throw new Error(NO_CONN);
  const accounts = await smartAccounts(bid, !!conn.demo);
  const accOf = (id: string) => accounts.find((a) => a.advertiser_id === id);
  const src = accOf(srcAdv);
  if (!src) throw new Error("Pilih akaun iklan sumber.");

  const camps: { campaign_id: string; ctype: AdsCtype }[] = (Array.isArray(raw?.campaigns) ? raw.campaigns : [])
    .map((c: any) => ({ campaign_id: String(c?.campaign_id ?? ""), ctype: c?.ctype === "SMART" ? "SMART" : "MANUAL" }))
    .filter((c: { campaign_id: string }) => /^[\w-]{3,40}$/.test(c.campaign_id));
  const uniq = [...new Map(camps.map((c) => [c.campaign_id, c])).values()];
  if (!uniq.length) throw new Error("Pilih sekurang-kurangnya satu kempen.");
  if (mode !== "quick" && uniq.length > 1) throw new Error("Pilih satu kempen sumber sahaja.");
  if (uniq.length > COPY_LIMITS.campaigns) throw new Error(`Maksimum ${COPY_LIMITS.campaigns} kempen sekali gus.`);

  // Targets (Salin Ad Group: the source account only).
  const tIn: { advertiser_id: string; copies: number }[] = mode === "adgroup"
    ? [{ advertiser_id: srcAdv, copies: 1 }]
    : (Array.isArray(raw?.targets) ? raw.targets : []).map((x: any) => ({
        advertiser_id: String(x?.advertiser_id ?? ""), copies: Math.max(1, Math.min(COPY_LIMITS.copies, Math.floor(Number(x?.copies) || 1))),
      }));
  const targets = [...new Map(tIn.filter((x) => accOf(x.advertiser_id)).map((x) => [x.advertiser_id, x])).values()];
  if (!targets.length) throw new Error("Pilih sekurang-kurangnya satu akaun sasaran.");
  if (targets.length > COPY_LIMITS.targets) throw new Error(`Maksimum ${COPY_LIMITS.targets} akaun sasaran.`);
  const cur = src.currency || "MYR";
  for (const x of targets) {
    const a = accOf(x.advertiser_id)!;
    if ((a.currency || "MYR") !== cur) throw new Error(`${a.advertiser_name || x.advertiser_id} · Mata wang ${a.currency} — hanya akaun ${cur} boleh menerima salinan.`);
  }
  const total = mode === "adgroup" ? 1 : uniq.length * targets.reduce((s, x) => s + x.copies, 0);
  if (total > COPY_LIMITS.total) throw new Error(`Maksimum ${COPY_LIMITS.total} salinan sekali gus (sekarang ${total}).`);

  // Schedule (Salin Tersuai).
  let sched: Sched = null;
  if (mode === "custom" && raw?.schedule?.mode === "custom") {
    const s = String(raw.schedule.start ?? ""), e = String(raw.schedule.end ?? "");
    const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? fromMyt(s) : null;
    if (!start || Number.isNaN(start.getTime())) throw new Error("Pilih tarikh mula jadual tersuai.");
    const end = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(e) ? fromMyt(e) : null;
    sched = { start, end };
  }

  const srcCtx = await wizardContext(bid, srcAdv);
  if (!srcCtx) throw new Error("Akaun iklan sumber tidak dapat dibaca.");
  const trees = new Map<string, SrcTree>();
  for (const c of uniq) {
    try { trees.set(c.campaign_id, await readTree(bid, srcAdv, c.ctype, c.campaign_id)); }
    catch (e: any) { throw new Error(`${src.advertiser_name || srcAdv} · ${c.campaign_id} · ${String(e?.message || e)}`); }
  }
  // TikTok retires legacy Manual Sales / App / Lead (non-Search) on 1 Jan 2027: new campaigns, and new ad groups /
  // ads under existing ones. Blocked here (preview and commit), before anything is written.
  // Several picked: the refused ones are left out and the rest copied; all refused: the reason.
  const legacy = [...trees.entries()].filter(([, t]) => t.ctype === "MANUAL" && isSunsetCampaign(t.campaign));
  const sunset = legacy.length ? await manualSunset(bid, !!conn.demo) : null;
  const skipped: { campaign_id: string; name: string }[] = [];
  if (sunset?.passed) {
    const nm = (id: string, t: SrcTree) => str(t.campaign.campaign_name) || id;
    if (legacy.length === trees.size) throw new Error(`${nm(legacy[0][0], legacy[0][1])} · ${SUNSET_COPY_MSG}`);
    for (const [id, t] of legacy) { trees.delete(id); skipped.push({ campaign_id: id, name: nm(id, t) }); }
  }
  const picked = uniq.filter((c) => trees.has(c.campaign_id));
  // Salin Tersuai: only the ticked ads (one campaign). Absent = every ad.
  let adPick: Set<string> | null = null;
  if (mode === "custom" && Array.isArray(raw?.ads)) {
    adPick = new Set(raw.ads.map(String).filter((x: string) => /^[\w-]{1,40}$/.test(x)).slice(0, 2000));
    if (!adPick.size) throw new Error("Pilih sekurang-kurangnya satu iklan.");
    if (![...trees.values()].some((t) => t.ads.some((a) => adPick!.has(adIdOf(a)))))
      throw new Error("Iklan yang dipilih tiada lagi dalam kempen ini — muat semula senarai iklan.");
  }
  const allVideos = new Set<string>(), allImages = new Set<string>();
  for (const t of trees.values())
    for (const a of t.ads) {
      if (a.video_id) allVideos.add(str(a.video_id));
      for (const i of Array.isArray(a.image_ids) ? a.image_ids : []) allImages.add(str(i));
      for (const cr of Array.isArray(a.creative_list) ? a.creative_list : []) {
        if (cr?.creative_info?.video_info?.video_id) allVideos.add(str(cr.creative_info.video_info.video_id));
        for (const i of Array.isArray(cr?.creative_info?.image_info) ? cr.creative_info.image_info : []) if (i?.web_uri) allImages.add(str(i.web_uri));
      }
    }

  const acc: Acc = { assets: new Map(), ctas: new Map(), warnings: new Set() };
  for (const s of skipped) acc.warnings.add(`${s.name} · ${SUNSET_SKIP_MSG}`);
  if (!conn.demo) {
    const spark = new Set<string>();
    for (const t of trees.values())
      for (const a of t.ads) {
        if (a.tiktok_item_id) spark.add(str(a.tiktok_item_id));
        for (const cr of Array.isArray(a.creative_list) ? a.creative_list : []) if (cr?.creative_info?.tiktok_item_id) spark.add(str(cr.creative_info.tiktok_item_id));
      }
    const advs = targets.map((x) => ({ id: x.advertiser_id, name: accOf(x.advertiser_id)!.advertiser_name || x.advertiser_id }));
    for (const w of await preSendChecks(bid, advs, [...spark])) acc.warnings.add(w);
  }
  if (sunset && !sunset.passed) acc.warnings.add(`Kempen Manual Jualan/Prospek/Aplikasi: TikTok berhenti menerima salinan mulai 1 Jan 2027 (${sunset.days} hari lagi) — selepas itu cipta semula sebagai Smart+.`);
  const units: CopyUnit[] = [];
  const per: Record<string, PerCopy> = raw?.per_copy && typeof raw.per_copy === "object" ? raw.per_copy : {};
  const idIn = raw?.identity_map && typeof raw.identity_map === "object" ? raw.identity_map : {};
  const pageIn = raw?.page_map && typeof raw.page_map === "object" ? raw.page_map : {};
  const chosen = (x: unknown) => Object.fromEntries(Object.entries(x && typeof x === "object" ? x : {})
    .filter(([k, v]) => typeof v === "string" && /^[\w.-]{1,80}$/.test(v as string) && /^[\w.|-]{1,120}$/.test(k)).map(([k, v]) => [String(k), String(v)]));
  const identity: IdTarget[] = [];
  const pageOut: PageTarget[] = [];
  let copy = 0;
  for (const tg of targets) {
    const a = accOf(tg.advertiser_id)!;
    const tgtName = a.advertiser_name || tg.advertiser_id;
    const same = tg.advertiser_id === srcAdv;
    const dst = same ? srcCtx : await wizardContext(bid, tg.advertiser_id);
    if (!dst) throw new Error(`${tgtName} · Akaun iklan ini tidak dapat dibaca.`);
    const m: Mapper = {
      same, tgt: tg.advertiser_id, tgtName, srcAdv, src: srcCtx, dst,
      knownV: same ? new Map() : await knownCopies(bid, "video", srcAdv, [...allVideos], tg.advertiser_id),
      knownI: same ? new Map() : await knownCopies(bid, "image", srcAdv, [...allImages], tg.advertiser_id),
      lib: same ? new Map() : await libraryTargets(bid, srcAdv, [...allVideos], tg.advertiser_id),
      cur, checks: new Map(), acc,
      pick: chosen(idIn[tg.advertiser_id]),
      pagePick: chosen(pageIn[tg.advertiser_id]), pageChecks: new Map(),
    };
    for (const c of picked) {
      const tree = trees.get(c.campaign_id)!;
      const srcName = str(tree.campaign.campaign_name) || c.campaign_id;
      const copies = mode === "adgroup" ? 1 : tg.copies;
      for (let k = 1; k <= copies; k++) {
        const pc: PerCopy = mode === "custom" ? per[`${tg.advertiser_id}:${k}`] ?? {} : {};
        const rid = shiftRid(base, copy * RID_STRIDE);
        let existing: UnitIn["existing"] = null;
        let name = nameWith(srcName, suffix(base, copy));
        if (mode === "custom" && pc.name && pc.name.trim()) name = pc.name.trim().slice(0, NAME_MAX);
        let groups: string[] | undefined, groupCopies: number | undefined, gsfx: UnitIn["gsfx"];
        if (mode === "adgroup") {
          const picked: string[] = (Array.isArray(raw?.adgroups) ? raw.adgroups : []).map(String).filter(Boolean);
          if (!picked.length) throw new Error("Pilih sekurang-kurangnya satu ad group.");
          if (picked.length > COPY_LIMITS.adgroups) throw new Error(`Maksimum ${COPY_LIMITS.adgroups} ad group.`);
          groups = picked;
          groupCopies = Math.max(1, Math.min(COPY_LIMITS.copies, Math.floor(Number(raw?.adgroup_copies) || 1)));
          gsfx = (i: number) => suffix(base, 500 + i);
          const tc = String(raw?.target_campaign ?? "new");
          if (tc !== "new") {
            const camp = (await copyCampaigns(bid, srcAdv)).campaigns.find((x) => x.campaign_id === tc);
            if (!camp) throw new Error("Kempen sasaran tidak dijumpai dalam akaun ini.");
            if (camp.ctype !== tree.ctype) throw new Error("Kempen sasaran mesti jenis yang sama (Manual / Smart+).");
            if (camp.objective !== str(tree.campaign.objective_type)) throw new Error("Kempen sasaran mesti objektif yang sama.");
            existing = { id: tc, name: camp.name, cbo: camp.cbo };
          }
        }
        const budget = pc.budget != null && Number.isFinite(Number(pc.budget)) && Number(pc.budget) > 0 ? Math.round(Number(pc.budget) * 100) / 100 : null;
        const bidV = pc.bid != null && Number.isFinite(Number(pc.bid)) && Number(pc.bid) > 0 ? Math.round(Number(pc.bid) * 100) / 100 : null;
        const gender = typeof pc.gender === "string" && GENDERS.has(pc.gender) ? pc.gender : undefined;
        const age = typeof pc.age === "string" && Object.prototype.hasOwnProperty.call(COPY_AGE_SETS, pc.age) ? pc.age : undefined;
        try {
          units.push(buildUnit({
            copy, tree, m, acc, name, rid, status, cleanup, sched, budget,
            pixel: pc.pixel_id || undefined, identity: pc.identity_id || undefined, bid: bidV, gender, age, ads: adPick,
            groups, groupCopies, groupStatus: mode === "adgroup" ? status : undefined, existing, gsfx,
          }));
        } catch (e: any) {
          throw new Error(`${tgtName} · ${srcName} · ${String(e?.message || e)}`);
        }
        copy++;
      }
    }
    if (m.checks.size) identity.push({ adv: tg.advertiser_id, adv_name: tgtName, items: [...m.checks.values()] });
    if (m.pageChecks.size) pageOut.push({ adv: tg.advertiser_id, adv_name: tgtName, items: [...m.pageChecks.values()] });
  }
  // Smart+ active-campaign quota per target account (new Smart+ campaigns only; read only, never blocks).
  if (!conn.demo)
    for (const w of await smartQuotaWarnings(bid, units.filter((u) => u.ctype === "SMART" && !u.existing)
      .map((u) => ({ adv: u.adv, name: u.adv_name, on: status === "ENABLE" })))) acc.warnings.add(w);
  const assets = [...acc.assets.values()];
  const ctas = [...acc.ctas.values()];
  const items = assets.length + ctas.length + units.reduce((s, x) => s + x.steps.length, 0);
  if (items > COPY_LIMITS.items) throw new Error(`Terlalu banyak langkah (${items}) — kurangkan kempen, akaun atau salinan (maksimum ${COPY_LIMITS.items}).`);
  const budgets = [...trees.values()].map((t) => (campaignLevelBudget(t.campaign) ? Number(t.campaign.budget) : 0));
  return {
    units, assets, ctas, warnings: [...acc.warnings], items, currency: cur,
    source: { advertiser_id: srcAdv, name: src.advertiser_name || srcAdv },
    budget: budgets.length ? Math.max(...budgets) || null : null,
    lifetime: [...trees.values()].some((t) => /TOTAL/.test(str(t.campaign.budget_mode))),
    identity, pages: pageOut, skipped,
    blocked: [...identity, ...pageOut].reduce((n, x) => n + (x.items as { status: string }[]).filter((i) => i.status === "select" || i.status === "missing").length, 0),
  };
}

/* ── Running (lib/adsBatch.ts) ──────────────────────────────────── */

export type CopyChain = { campaign_id: string | null; adgroups: Record<string, string>; assets: Record<string, string>; ctas: Record<string, string>; ads: number; rehearsal: boolean };

/** Placeholders → the IDs made earlier in the task. Live: a placeholder left over stops the step. */
export function swapCopyIds(body: unknown, ch: CopyChain, live: boolean): unknown {
  const sw = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v === NEW_CAMPAIGN) return ch.campaign_id ?? v;
      if (v.startsWith(NEW_ADGROUP)) return ch.adgroups[v.slice(NEW_ADGROUP.length)] ?? v;
      if (v.startsWith(VPH) || v.startsWith(IPH) || v.startsWith(DPH)) return ch.assets[v] ?? v;
      if (v.startsWith(CTA_PH)) return ch.ctas[v.slice(CTA_PH.length)] ?? v;
      return v;
    }
    if (Array.isArray(v)) return v.map(sw);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sw(x)]));
    return v;
  };
  const out = sw(body);
  if (live) {
    const left = JSON.stringify(out).match(/"(NEW_CAMPAIGN_ID|NEW_ADGROUP_[^"]+|VCOPY_[^"]+|ICOPY_[^"]+|IDCOPY_[^"]+|CTACOPY_[^"]+)"/);
    if (left) throw new Error("Langkah sebelumnya tidak memulangkan ID yang diperlukan — langkah ini tidak dihantar.");
  }
  return out;
}

/** The ID a create answered with (and how many ads it made). */
export function copyMadeId(path: string, data: any): { id: string | null; ads: number } {
  if (path.endsWith("/campaign/create/")) return { id: data?.campaign_id ? str(data.campaign_id) : null, ads: 0 };
  if (path.endsWith("/adgroup/create/")) return { id: data?.adgroup_id ? str(data.adgroup_id) : null, ads: 0 };
  if (path === "/smart_plus/ad/create/") return { id: data?.smart_plus_ad_id ? str(data.smart_plus_ad_id) : null, ads: data?.smart_plus_ad_id ? 1 : 0 };
  if (path === "/ad/create/") {
    const ids = Array.isArray(data?.ad_ids) ? data.ad_ids.map(str) : [];
    return { id: ids[0] ?? null, ads: ids.length };
  }
  if (path === "/creative/portfolio/create/") return { id: data?.creative_portfolio_id ? str(data.creative_portfolio_id) : null, ads: 0 };
  return { id: null, ads: 0 };
}

/** Re-create a dynamic CTA portfolio in the target: read the source's content first (live only). */
export async function ctaStepRequest(bid: number, c: CtaCopy, live: boolean): Promise<{ path: string; body: Record<string, unknown>; name: string }> {
  const name = `Dynamic CTA ${c.src}`;
  if (!live)
    return { path: "/creative/portfolio/create/", name, body: { advertiser_id: c.adv, creative_portfolio_type: "CTA", portfolio_content: `(kandungan portfolio CTA ${c.src} dari akaun sumber — dibaca semasa langkah ini dijalankan)` } };
  const token = await liveToken(bid);
  const d = await withTtContext(bid, "ui", 15_000, () =>
    ttFetch("/creative/portfolio/get/", { token, bigIntSafe: true, query: { advertiser_id: c.src_adv, creative_portfolio_id: c.src } }));
  const content = d?.portfolio_content ?? d?.creative_portfolio_info?.portfolio_content ?? d?.list?.[0]?.portfolio_content;
  if (!Array.isArray(content) || !content.length) throw new Error("Portfolio CTA sumber tidak dapat dibaca — salinan ini tidak boleh guna CTA dinamik yang sama.");
  return { path: "/creative/portfolio/create/", name, body: { advertiser_id: c.adv, creative_portfolio_type: "CTA", portfolio_content: content } };
}

/** A step before an account's copies: video / image upload (vcopy / icopy) or a custom identity made there (idcopy). */
export const isCopyAssetStep = (step: string) => step.startsWith("vcopy:") || step.startsWith("icopy:") || step.startsWith("idcopy:");
export const copyAssetPlaceholder = (step: string) =>
  step.startsWith("idcopy:") ? DPH + step.slice(7) : (step.startsWith("vcopy:") ? VPH : IPH) + step.slice(6);
/** The item step of one Salin Iklan asset. */
export const copyAssetStep = (a: BatchAsset) => `${a.kind === "identity" ? "idcopy" : a.kind === "video" ? "vcopy" : "icopy"}:${a.src}`;
export { statusPath as copyStatusPath };

/**
 * A retry after a lost answer (live): the object may already exist at TikTok — find it instead of making a second one.
 * Campaign by its (suffixed) name, ad group by name in the new campaign, ads by every name of the request.
 */
export async function existingCopyObject(bid: number, adv: string, path: string, body: Record<string, any>): Promise<{ id: string; ads: number } | null> {
  const conn = await getConn(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return null;
  const token = decryptToken(conn.access_token_enc);
  const smart = path.startsWith("/smart_plus/");
  const pre = smart ? "/smart_plus" : "";
  return withTtContext(bid, "ui", 15_000, async () => {
    if (path.endsWith("/campaign/create/")) {
      const name = str(body.campaign_name);
      const d = await ttFetch(`${pre}/campaign/get/`, { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_name: name }, page_size: 50 } });
      const hit = (d?.list ?? []).find((x: any) => str(x?.campaign_name) === name && notDeleted(x));
      return hit ? { id: str(hit.campaign_id), ads: 0 } : null;
    }
    if (path.endsWith("/adgroup/create/")) {
      const cid = str(body.campaign_id);
      if (!cid || cid === NEW_CAMPAIGN) return null;
      const list = await pages(`${pre}/adgroup/get/`, token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 2);
      const hit = list.find((x: any) => str(x?.adgroup_name) === str(body.adgroup_name) && notDeleted(x));
      return hit ? { id: str(hit.adgroup_id), ads: 0 } : null;
    }
    const gid = str(body.adgroup_id);
    if (!gid || gid.startsWith(NEW_ADGROUP)) return null;
    const ads = (await pages(`${pre}/ad/get/`, token, { advertiser_id: adv, filtering: { adgroup_ids: [gid] } }, 100, 3)).filter(notDeleted);
    const have = new Map(ads.map((x: any) => [str(x.ad_name), str(smart ? x.smart_plus_ad_id : x.ad_id)]));
    const want: string[] = smart ? [str(body.ad_name)] : ((body.creatives as any[]) ?? []).map((c) => str(c?.ad_name));
    return want.length && want.every((n) => n && have.has(n)) ? { id: have.get(want[0])!, ads: want.length } : null;
  }).catch(() => null);
}

/** The task's config (ads_batch_jobs.config) for a Salin Iklan task. */
export type AdsCopyConfig = {
  ads_copy: true; mode: CopyMode; live: boolean; base_rid: string; status: CopyStatus; cleanup: boolean;
  source: { advertiser_id: string; name: string }; source_name: string; new_name: string;
  units: Omit<CopyUnit, "steps">[]; assets: BatchAsset[]; ctas: CtaCopy[];
};
