import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { getConn, str } from "@/lib/adsSmart";
import { isAcoGroup, readTree } from "@/lib/adsCopy";
import { wizardContext } from "@/lib/adsWizard";
import {
  AG_BUDGET_DEFAULT, ALL_HOURS, CLICK_WINDOWS, DEFAULT_AGES, LIMITS, NAME_MAX, PLACEMENTS, VIEW_WINDOWS,
  goalOptions, type IdentityMode, type Landing, type ObjKey, type WizValue,
} from "@/lib/adsWizardSpec";

/**
 * WP-19 "Salin sebagai Smart+": a legacy Manual Sales / Web conversions / Lead / App campaign (TikTok stops creating
 * those on 1 Jan 2027) turned into a filled Cipta Iklan (Smart+) form. Nothing is sent here: the page opens Cipta Iklan
 * with this form, the user reviews every step and creates it the usual way (lib/adsWizard.ts → lib/adsWrite.ts).
 * One ad group is the base (the one picked, else the first with ads); a Smart Creative (ACO) group is rebuilt from its
 * ACO materials (/ad/aco/get/: videos, posts, texts, CTAs, landing page). What can't be carried is listed as notes.
 */

export type SmartDraftNote = {
  code: "groups" | "roas" | "auth_code" | "images" | "schedule_end" | "aco" | "custom_identity" | "no_media" | "aco_unread" | "camp_cap";
  n?: number; name?: string;
};
export type SmartDraft = {
  value: Omit<WizValue, "advertiser_id" | "rid">; notes: SmartDraftNote[];
  source: { campaign_id: string; name: string; adgroup_id: string; adgroup: string };
};
/** A legacy Manual campaign's ad groups the page can pick as the base (Smart Creative ones marked). */
export type SmartBase = { adgroup_id: string; name: string; ads: number; aco: boolean };

const posNum = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0;
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const notDisabled = (x: any) => str(x?.operation_status) !== "DISABLE";

/** The Cipta Iklan objective of a Manual campaign — only the ones Smart+ (and this form) can make. */
function objectiveOf(c: Record<string, any>): ObjKey {
  if (c.is_search_campaign === true || str(c.is_search_campaign).toLowerCase() === "true") throw new Error("Kempen Carian tidak boleh disalin sebagai Smart+.");
  const o = str(c.objective_type);
  if (o === "WEB_CONVERSIONS") return str(c.virtual_objective_type) === "SALES" ? "SALES_WEB" : "WEB_CONV";
  if (o === "LEAD_GENERATION") return "LEAD";
  if (o === "APP_PROMOTION") return "APP";
  if (o === "PRODUCT_SALES") throw new Error("Kempen Jualan Produk (katalog / kedai) belum boleh disalin sebagai Smart+ di sini.");
  throw new Error("Hanya kempen Manual Jualan, Penukaran laman web, Prospek atau Aplikasi boleh disalin sebagai Smart+.");
}

function landingOf(obj: ObjKey, g: Record<string, any>): Landing {
  if (obj === "APP") return "APP";
  if (obj === "LEAD") return str(g.promotion_target_type) === "EXTERNAL_WEBSITE" || str(g.promotion_type) === "WEBSITE" ? "WEBSITE" : "INSTANT_FORM";
  return str(g.promotion_website_type) === "TIKTOK_NATIVE_PAGE" ? "INSTANT_PAGE" : "WEBSITE";
}

type Media = {
  videos: { video_id: string; name: string }[]; posts: { item_id: string; text: string }[];
  texts: string[]; ctas: string[]; dynamicCta: boolean; landing: string; display: string; page: string; adName: string;
  identity: { type: string; id: string; bc: string | null } | null; images: number; authCode: number;
};

/** One Manual ad group's ads as one Smart+ creative set. */
function mediaFromAds(ads: Record<string, any>[]): Media {
  const live = ads.filter(notDisabled).length ? ads.filter(notDisabled) : ads;
  const m: Media = { videos: [], posts: [], texts: [], ctas: [], dynamicCta: false, landing: "", display: "", page: "", adName: "", identity: null, images: 0, authCode: 0 };
  for (const a of live) {
    const type = str(a.identity_type);
    m.identity ??= a.identity_id ? { type, id: str(a.identity_id), bc: a.identity_authorized_bc_id ? str(a.identity_authorized_bc_id) : null } : null;
    if (a.tiktok_item_id) {
      if (type === "AUTH_CODE") m.authCode++;
      else m.posts.push({ item_id: str(a.tiktok_item_id), text: str(a.ad_text) || str(a.ad_name) });
    } else if (a.video_id) m.videos.push({ video_id: str(a.video_id), name: str(a.ad_name) || str(a.video_id) });
    else if (strs(a.image_ids).length) m.images++;
    if (str(a.ad_text)) m.texts.push(str(a.ad_text));
    if (str(a.call_to_action)) m.ctas.push(str(a.call_to_action));
    if (a.call_to_action_id && str(a.call_to_action_id) !== "0") m.dynamicCta = true;
    m.landing ||= str(a.landing_page_url);
    m.display ||= str(a.display_name);
    m.page ||= a.page_id && str(a.page_id) !== "0" ? str(a.page_id) : "";
    m.adName ||= str(a.ad_name);
  }
  return m;
}

/** A Smart Creative (ACO) ad group's materials, as TikTok's /ad/aco/get/ returns them (the SDK's AdAcoBody shape). */
function mediaFromAco(x: Record<string, any>): Media {
  const cm = x.common_material ?? {};
  const m: Media = {
    videos: [], posts: [], texts: [], ctas: [], dynamicCta: !!cm.call_to_action_id && str(cm.call_to_action_id) !== "0",
    landing: str(x.landing_page_urls?.[0]?.landing_page_url), display: str(x.display_name_list?.[0]?.landing_page_name),
    page: str(x.page_list?.[0]?.page_id), adName: str(cm.ad_name), identity: null, images: 0, authCode: 0,
  };
  if (cm.identity_id) m.identity = { type: str(cm.identity_type), id: str(cm.identity_id), bc: cm.identity_authorized_bc_id ? str(cm.identity_authorized_bc_id) : null };
  for (const it of Array.isArray(x.media_info_list) ? x.media_info_list : []) {
    const mi = it?.media_info ?? it ?? {};
    if (!m.identity && mi.identity_id) m.identity = { type: str(mi.identity_type), id: str(mi.identity_id), bc: null };
    if (mi.tiktok_item_id) {
      if (str(cm.identity_type) === "AUTH_CODE") m.authCode++;
      else m.posts.push({ item_id: str(mi.tiktok_item_id), text: "" });
    } else if (mi.video_info?.video_id) m.videos.push({ video_id: str(mi.video_info.video_id), name: str(mi.video_info.file_name) || str(mi.video_info.video_id) });
    else if (Array.isArray(mi.image_info) && mi.image_info.length) m.images++;
  }
  m.texts = (Array.isArray(x.title_list) ? x.title_list : []).map((t: any) => str(t?.title)).filter(Boolean);
  m.ctas = (Array.isArray(x.call_to_action_list) ? x.call_to_action_list : []).map((t: any) => str(t?.call_to_action)).filter(Boolean);
  return m;
}

async function readAco(bid: number, adv: string, gid: string): Promise<Record<string, any> | null> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) return null;
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 15_000, () =>
    ttFetch("/ad/aco/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, adgroup_ids: [gid] } })).catch(() => null);
  const list = Array.isArray(d?.list) ? d.list : d ? [d] : [];
  return list.find((x: any) => !x?.adgroup_id || str(x.adgroup_id) === gid) ?? null;
}

/** The ad groups of a legacy Manual campaign (the page's base picker). */
export async function smartBases(bid: number, adv: string, cid: string): Promise<SmartBase[]> {
  const t = await readTree(bid, adv, "MANUAL", cid);
  objectiveOf(t.campaign);
  return t.adgroups.map((g) => ({
    adgroup_id: str(g.adgroup_id), name: str(g.adgroup_name), aco: isAcoGroup(g),
    ads: t.ads.filter((a) => str(a.adgroup_id) === str(g.adgroup_id)).length,
  }));
}

export async function smartDraft(bid: number, adv: string, cid: string, gid?: string | null): Promise<SmartDraft> {
  const demo = !!(await getConn(bid))?.demo;
  const tree = await readTree(bid, adv, "MANUAL", cid, true);
  const c = tree.campaign;
  const objective = objectiveOf(c);
  const adsOf = (g: Record<string, any>) => tree.ads.filter((a) => str(a.adgroup_id) === str(g.adgroup_id));
  const g = gid
    ? tree.adgroups.find((x) => str(x.adgroup_id) === gid)
    : tree.adgroups.find((x) => adsOf(x).length && notDisabled(x)) ?? tree.adgroups.find((x) => adsOf(x).length || isAcoGroup(x));
  if (!g) throw new Error(gid ? "Ad group ini tiada lagi dalam kempen ini." : "Kempen ini tiada ad group dengan iklan untuk disalin.");
  const notes: SmartDraftNote[] = [];
  if (tree.adgroups.length > 1) notes.push({ code: "groups", n: tree.adgroups.length, name: str(g.adgroup_name) });

  // Creatives: the group's ads, or (Smart Creative) its ACO materials.
  let media: Media;
  if (isAcoGroup(g)) {
    notes.push({ code: "aco" });
    const aco = demo ? null : await readAco(bid, adv, str(g.adgroup_id));
    if (aco) media = mediaFromAco(aco);
    else {
      media = mediaFromAds(adsOf(g));
      if (!demo) notes.push({ code: "aco_unread" });
    }
  } else media = mediaFromAds(adsOf(g));
  if (media.authCode) notes.push({ code: "auth_code", n: media.authCode });
  if (media.images) notes.push({ code: "images", n: media.images });
  if (!media.videos.length && !media.posts.length) notes.push({ code: "no_media" });

  if (str(g.schedule_type) === "SCHEDULE_START_END") notes.push({ code: "schedule_end" });

  const landing = landingOf(objective, g);
  const goals = goalOptions(objective, landing, "SMART_PLUS");
  const goal = goals.some((x) => x.goal === str(g.optimization_goal)) ? str(g.optimization_goal) : goals[0]?.goal ?? "";
  // Value optimization (Sales-Website) carries with its strategy and ROAS target; elsewhere a ROAS target can't.
  const valueGoal = goal === "VALUE";
  if (posNum(g.roas_bid) && !valueGoal) notes.push({ code: "roas" });
  // Bid: the form sends it as conversion_bid_price for an OCPM goal, bid_price otherwise — carry the same kind only
  // (a CPC bid is not a cost per result).
  const ocpm = (goals.find((x) => x.goal === goal)?.billing ?? "OCPM") === "OCPM";
  const cost = ocpm
    ? posNum(g.conversion_bid_price) ? Number(g.conversion_bid_price) : null
    : str(g.bid_type) === "BID_TYPE_CUSTOM" && posNum(g.bid_price) ? Number(g.bid_price) : null;
  const manualPl = str(g.placement_type) === "PLACEMENT_TYPE_NORMAL";
  const pl = strs(g.placements).filter((p) => PLACEMENTS.some((x) => x.key === p));
  const ages = strs(g.age_groups);
  const gender = ["GENDER_MALE", "GENDER_FEMALE"].includes(str(g.gender)) ? str(g.gender) : "GENDER_UNLIMITED";
  const aud = strs(g.audience_ids), exc = strs(g.excluded_audience_ids), interests = strs(g.interest_category_ids);
  const os = strs(g.operating_systems);
  const network = strs(g.network_types);
  const spending: "ALL" | "HIGH" = str(g.spending_power) === "HIGH" ? "HIGH" : "ALL";
  const agesOut = ages.length ? ages : [...DEFAULT_AGES];
  // Smart+ automatic targeting keeps region / language / OS / excluded audiences only: a source with its own audience
  // (audiences, interests, gender, age, spending power, network) keeps it as Smart+ manual targeting.
  const detailed = aud.length > 0 || interests.length > 0 || gender !== "GENDER_UNLIMITED" || spending === "HIGH" || network.length > 0
    || agesOut.slice().sort().join() !== [...DEFAULT_AGES].sort().join();
  const day = typeof g.dayparting === "string" && /^[01]{336}$/.test(g.dayparting) && g.dayparting.includes("0") ? g.dayparting : null;
  // CBO only when the source says budget_optimize_on: a non-CBO campaign with a campaign-level cap stays ad-group
  // budgeted (its cap is not carried — noted below).
  const capSet = !!c.budget_mode && str(c.budget_mode) !== "BUDGET_MODE_INFINITE" && posNum(c.budget);
  const campBudget = capSet && (c.budget_optimize_on === true || c.budget_optimize_on === "ON" || c.budget_optimize_on === "true");
  if (capSet && !campBudget) notes.push({ code: "camp_cap" });
  const total = (mode: unknown) => /TOTAL/.test(str(mode));

  // Identity: the source's TikTok account (BC-authorized or business account) when this account still has it. A custom
  // identity (Smart+ shows ads as a TikTok account) or a creator's code post can't be: the first TikTok account here
  // that can post videos takes the videos, and the code posts are left for the user to add again.
  const wctx = await wizardContext(bid, adv);
  let ident = media.identity && ["BC_AUTH_TT", "TT_USER"].includes(media.identity.type)
    && (!wctx || wctx.identities.some((i) => i.identity_id === media.identity!.id && i.identity_type === media.identity!.type)) ? media.identity : null;
  if (!ident) {
    if (media.identity) notes.push({ code: "custom_identity" });
    const f = wctx?.identities.find((i) => (i.identity_type === "BC_AUTH_TT" || i.identity_type === "TT_USER") && i.can_push);
    ident = f ? { type: f.identity_type, id: f.identity_id, bc: f.bc_id } : null;
    media.posts = [];
  }
  const idType = (ident?.type ?? "TT_USER") as IdentityMode;
  const srcName = str(c.campaign_name) || cid;
  const suffix = " · Smart+";

  const value: SmartDraft["value"] = {
    ad_type: "SMART_PLUS", objective,
    campaign: {
      name: `${srcName.slice(0, NAME_MAX - suffix.length)}${suffix}`, enable: false,
      cbo: campBudget, budget_mode: (["BUDGET_MODE_DAY", "BUDGET_MODE_TOTAL"].includes(str(c.budget_mode)) ? str(c.budget_mode) : "BUDGET_MODE_INFINITE") as WizValue["campaign"]["budget_mode"],
      budget: campBudget ? Number(c.budget) : null, special_industries: strs(c.special_industries),
      sp_strategy: campBudget ? "CAMPAIGN" : "ADGROUP", sp_budget_mode: total(c.budget_mode) ? "BUDGET_MODE_TOTAL" : "BUDGET_MODE_DYNAMIC_DAILY_BUDGET",
    },
    adgroup: {
      name: str(g.adgroup_name) || "Ad group", enable: true, landing,
      goal,
      pixel_id: str(g.pixel_id), event: str(g.optimization_event) || "SHOPPING", app_id: str(g.app_id), app_platform: "",
      bid: cost != null && !valueGoal ? "MANUAL" : "AUTO", bid_price: valueGoal ? null : cost,
      pacing: str(g.pacing) === "PACING_MODE_FAST" ? "PACING_MODE_FAST" : "PACING_MODE_SMOOTH",
      deep_bid: valueGoal && str(g.deep_bid_type) === "VO_MIN_ROAS" ? "VO_MIN_ROAS" : "VO_HIGHEST_VALUE",
      roas_bid: valueGoal && posNum(g.roas_bid) ? Number(g.roas_bid) : null,
      placement: manualPl ? "MANUAL" : "AUTO", placements: manualPl && pl.length ? pl : ["PLACEMENT_TIKTOK"],
      locations: strs(g.location_ids), languages: strs(g.languages), gender, ages: agesOut, spending_power: spending,
      os: os.length === 1 ? os[0] : "", network, price_min: null, price_max: null, aud_include: aud, aud_exclude: exc, interests,
      auto_targeting: !detailed,
      budget_mode: total(g.budget_mode) ? "BUDGET_MODE_TOTAL" : "BUDGET_MODE_DYNAMIC_DAILY_BUDGET",
      budget: posNum(g.budget) ? Number(g.budget) : AG_BUDGET_DEFAULT,
      schedule: "SCHEDULE_FROM_NOW", tz: "Asia/Kuala_Lumpur", start: "", end: "", dayparting: !!day, hours: day ?? ALL_HOURS,
      click_window: CLICK_WINDOWS.some((x) => x.key === str(g.click_attribution_window)) ? str(g.click_attribution_window) : "",
      view_window: VIEW_WINDOWS.some((x) => x.key === str(g.view_attribution_window)) ? str(g.view_attribution_window) : "",
      comments: g.comment_disabled !== true, download: g.video_download_disabled !== true, share: g.share_disabled !== true, search: g.search_result_enabled !== false,
    },
    creative: {
      mode: "STANDARD", identity_mode: idType, identity_id: ident?.id ?? "", identity_bc_id: ident?.bc ?? null, identity_name: "",
      posts: uniq(media.posts.map((p) => p.item_id)).slice(0, LIMITS.smartCreatives).map((id) => ({ item_id: id, text: media.posts.find((p) => p.item_id === id)?.text ?? "", poster: null })),
      auth_items: [],
      videos: uniq(media.videos.map((v) => v.video_id)).slice(0, LIMITS.smartCreatives).map((id) => ({ video_id: id, name: media.videos.find((v) => v.video_id === id)?.name ?? id, poster: null })),
      also_post: false, carousels: [],
      ad_name: media.adName || `${srcName} · Smart+`.slice(0, NAME_MAX),
      texts: uniq(media.texts).slice(0, LIMITS.smartTexts).length ? uniq(media.texts).slice(0, LIMITS.smartTexts) : [""],
      dynamic_cta: media.dynamicCta || !media.ctas.length, ctas: uniq(media.ctas).slice(0, LIMITS.acoCtas).length ? uniq(media.ctas).slice(0, LIMITS.acoCtas) : ["LEARN_MORE"],
      landing_url: media.landing, display_name: media.display, page_id: media.page,
    },
    cleanup: true,
  };
  return { value, notes, source: { campaign_id: cid, name: srcName, adgroup_id: str(g.adgroup_id), adgroup: str(g.adgroup_name) } };
}
