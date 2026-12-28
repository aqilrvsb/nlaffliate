import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import {
  NO_CONN, NO_SCOPE, ZERO, addDays, cacheGet, cachePut, collectReasons, demoMetric, getConn, identityOf, lastChanges, mytToday,
  nOrNull, ownsAccount, pages, reportBy, reviewOf, smartAccounts, str,
  type SpAd, type SpAdgroup, type SpAdgroupInfo, type SpDetail, type SpMetric, type SpPlan, type SpReview, type SpState,
} from "@/lib/adsSmart";
import { demoManual, gmvIds, readManual, toMyt, type AdsCampaign, type RawManual } from "@/lib/adsCampaigns";
import { CTAS, adUpdate, adgroupUpdate, cleanAdText, cleanLanding, cleanName, demoAdRaw, demoAdgroupRaw, verifyEdit, type AdChange, type Expect } from "@/lib/adsManualEdit";
import { dailyBudgetError, lifetimeBudgetError, scheduleDays } from "@/lib/adsBudgetMin";
import {
  BASE_METRICS, BUNDLE_TTL_MIN, FULL_METRICS, PREVIEW_TTL_MIN, demoExtra, httpsOrNull, metricRow,
  readForms, readIdentities, readImages, readVideos, splitWeek, type SpCreativeExtra, type SpCrMetric,
} from "@/lib/adsSmartCreative";

/**
 * IKLAN → Ads → Campaigns: a Manual (regular auction) campaign opened in the drawer — the same drill-down Smart+ has,
 * so nobody has to open TikTok Ads Manager to see or run it.
 *
 * Reads (token's ads-management scope; demo brands get generated data):
 *   GET  /adgroup/get/          ad groups: budget, goal, bid, placement, schedule, targeting summary
 *   GET  /ad/get/               ads: format, text, CTA, landing URL (+UTM), identity, video / images / Spark post
 *   GET  /report/integrated/get/ AUCTION_ADGROUP / AUCTION_AD — today + 7 days (filtered to the campaign)
 *   GET  /file/video/ad/info/ · /file/image/ad/info/ · /identity/get/ · /page/get/ (Instant Form NAME only)
 *   GET  /ad/review_info/       why an ad was rejected
 *   POST /creative/ads_preview/create/ (preview_type AD)  TikTok's official preview link — on click only
 * Writes (human click → preview → confirm; lib/adsWrite.ts runs or, in dry_run, rehearses them):
 *   ad group status  /adgroup/status/update/
 *   ad group budget  /adgroup/budget/update/  — lifetime: `budget` (now); daily: `scheduled_budget` (from 00:00 tomorrow)
 *   ad status        /ad/status/update/
 *   ad group name    /adgroup/update/        full body copied from TikTok's object (lib/adsManualEdit.ts)
 *   ad name / text / CTA / landing URL  /ad/update/  patch_update + every full-update field copied
 *   appeal           /adgroup/appeal/        a rejected ad group, or one rejected ad in it
 *   GET /adgroup/review_info/  why an ad group was rejected
 * No lead (PII) data anywhere.
 */

export type ManualLevel = "adgroup" | "ad";
/** "bid" is used by Auto Rules only (not offered by the Ads → Campaigns action route). */
export type ManualAction = "status" | "budget" | "rename" | "ad_edit" | "appeal" | "bid";
export const MANUAL_LEVELS: ManualLevel[] = ["adgroup", "ad"];
export const MANUAL_ACTIONS: ManualAction[] = ["status", "budget", "rename", "ad_edit", "appeal"];

const DETAIL_TTL_MIN = 3;

/* ── Parsing ────────────────────────────────────────────────────── */

const strs = (v: unknown, k?: string) =>
  (Array.isArray(v) ? v : []).map((x: any) => (typeof x === "string" || typeof x === "number" ? String(x) : k ? str(x?.[k]) : "").trim()).filter(Boolean);
const pos = (v: unknown) => { const n = nOrNull(v); return n != null && n > 0 ? n : null; };

/** A day-parting string (48×7 of 0/1) limits delivery only when it mixes 0s and 1s. */
const limitedDays = (v: unknown) => typeof v === "string" && v.includes("0") && v.includes("1");

export function parseManualAdgroup(x: any): Omit<SpAdgroup, "today" | "d7"> {
  const info: SpAdgroupInfo = {
    promotion_type: x.promotion_type ? str(x.promotion_type) : null,
    placement_type: x.placement_type ? str(x.placement_type) : null, placements: strs(x.placements),
    schedule_type: x.schedule_type ? str(x.schedule_type) : null,
    start: toMyt(x.schedule_start_time ? str(x.schedule_start_time) : null), end: toMyt(x.schedule_end_time ? str(x.schedule_end_time) : null),
    bid: pos(x.bid_price) ?? pos(x.conversion_bid_price), billing_event: x.billing_event ? str(x.billing_event) : null,
    pacing: x.pacing ? str(x.pacing) : null, dayparting: limitedDays(x.dayparting),
    locations: strs(x.location_ids), age_groups: strs(x.age_groups), gender: x.gender ? str(x.gender) : null, languages: strs(x.languages),
    audiences: strs(x.audience_ids).length, excluded_audiences: strs(x.excluded_audience_ids).length,
    interests: strs(x.interest_category_ids).length + strs(x.interest_keyword_ids).length,
    auto_targeting: x.auto_targeting_enabled == null ? null : x.auto_targeting_enabled === true || x.auto_targeting_enabled === "true",
    scheduled_budget: pos(x.scheduled_budget),
  };
  const secondary = x.secondary_status ? str(x.secondary_status) : null;
  return {
    adgroup_id: str(x.adgroup_id), campaign_id: str(x.campaign_id), name: str(x.adgroup_name) || str(x.adgroup_id),
    status: str(x.operation_status) || "UNKNOWN", secondary_status: secondary,
    budget: pos(x.budget), budget_mode: x.budget_mode ? str(x.budget_mode) : null,
    optimization_goal: x.optimization_goal ? str(x.optimization_goal) : null, bid_type: x.bid_type ? str(x.bid_type) : null,
    info, review: reviewOf(secondary),
  };
}

/** One regular ad = one creative (video, image(s) or a TikTok post via Spark Ads). */
export function parseManualAd(x: any, leadGroups: Set<string>): SpAd {
  const id = str(x.ad_id);
  const gid = str(x.adgroup_id);
  const status = str(x.operation_status) || "UNKNOWN";
  const secondary = x.secondary_status ? str(x.secondary_status) : null;
  const vid = x.video_id ? str(x.video_id) : null;
  const item = x.tiktok_item_id ? str(x.tiktok_item_id) : null;
  const imgs = strs(x.image_ids);
  const identity = identityOf(x);
  const texts = strs(x.ad_texts, "ad_text");
  if (!texts.length && x.ad_text) texts.push(str(x.ad_text));
  const landing = strs(x.landing_page_urls, "landing_page_url");
  if (!landing.length && x.landing_page_url) landing.push(str(x.landing_page_url));
  const name = str(x.ad_name) || id;
  return {
    ad_id: id, adgroup_id: gid, campaign_id: str(x.campaign_id), name, status, secondary_status: secondary,
    review: reviewOf(secondary),
    creatives: [{
      material_id: id, status, format: str(x.ad_format), label: name, tiktok_item_id: item, video_id: item ? null : vid,
      // A video's image_ids is its cover (the video info gives that); images matter for image / carousel ads.
      images: vid || item ? [] : imgs, identity,
    }],
    texts, ctas: x.call_to_action ? [str(x.call_to_action)] : [], cta_dynamic: !x.call_to_action && !!x.call_to_action_id,
    identity, landing,
    utm: (Array.isArray(x.utm_params) ? x.utm_params : [])
      .map((u: any) => ({ key: str(u?.key).trim(), value: str(u?.value) })).filter((u: { key: string }) => u.key),
    page_ids: x.page_id && leadGroups.has(gid) ? [str(x.page_id)] : [],
    disclaimer: str(x.disclaimer_text?.text).trim() || null,
    manual: true,
  };
}

/* ── Demo (made-up ids; nothing goes to TikTok) ─────────────────── */

const GOAL: Record<string, string> = {
  TRAFFIC: "CLICK", LEAD_GENERATION: "LEAD_GENERATION", VIDEO_VIEWS: "ENGAGED_VIEW", REACH: "REACH",
};

function demoTree(c: AdsCampaign): { adgroups: SpAdgroup[]; ads: SpAd[] } {
  const on = c.status === "ENABLE";
  const lifetime = /TOTAL/.test(c.budget_mode ?? "");
  const lead = c.objective === "LEAD_GENERATION";
  const tail = c.campaign_id.slice(-5);
  const adgroups: SpAdgroup[] = [1, 2].map((g) => {
    const gid = `${c.campaign_id}G${g}`;
    const gOn = on && !(g === 2 && lead);
    return {
      adgroup_id: gid, campaign_id: c.campaign_id,
      name: g === 1 ? "Ad group A — Malaysia, 18–34" : "Ad group B — Minat kecantikan & gaya hidup",
      status: gOn ? "ENABLE" : "DISABLE", secondary_status: null,
      budget: lifetime ? (g === 1 ? 400 : 300) : g === 1 ? 60 : 35, budget_mode: lifetime ? "BUDGET_MODE_TOTAL" : "BUDGET_MODE_DAY",
      optimization_goal: GOAL[c.objective] ?? "CLICK", bid_type: g === 1 ? "BID_TYPE_NO_BID" : "BID_TYPE_CUSTOM",
      today: demoMetric(`${gid}t`, 1, gOn, c.objective), d7: demoMetric(gid, 7, gOn, c.objective),
      review: "approved",
      info: {
        promotion_type: lead ? "LEAD_GENERATION" : "WEBSITE", placement_type: g === 1 ? "PLACEMENT_TYPE_AUTOMATIC" : "PLACEMENT_TYPE_NORMAL",
        placements: g === 1 ? [] : ["PLACEMENT_TIKTOK"], schedule_type: lifetime ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW",
        start: c.created, end: lifetime ? `${addDays(mytToday(), 20)} 23:59` : null,
        bid: g === 1 ? null : 0.45, billing_event: "OCPM", pacing: "PACING_MODE_SMOOTH", dayparting: g === 2,
        locations: ["1733045"], age_groups: g === 1 ? ["AGE_18_24", "AGE_25_34"] : ["AGE_25_34", "AGE_35_44"],
        gender: g === 1 ? "GENDER_UNLIMITED" : "GENDER_FEMALE", languages: [], audiences: g === 2 ? 1 : 0, excluded_audiences: 0,
        interests: g === 2 ? 3 : 0, auto_targeting: g === 1, scheduled_budget: null,
      },
    };
  });
  const ads: SpAd[] = adgroups.flatMap((g, gi) =>
    [1, 2].slice(0, gi === 0 ? 2 : 1).map((a) => {
      const aid = `${g.adgroup_id}A${a}`;
      const rejected = c.objective === "TRAFFIC" && gi === 0 && a === 2;
      const status = rejected ? "ENABLE" : g.status;
      const identity = { type: "CUSTOMIZED_USER", id: `DEMO-ID-${tail}`, bc: null };
      const name = `${["Testimoni pelanggan", "Demo produk 15s", "Promosi hujung tahun"][(gi + a) % 3]} — ${aid.slice(-4)}`;
      const ad: SpAd = {
        ad_id: aid, adgroup_id: g.adgroup_id, campaign_id: c.campaign_id, name, status,
        secondary_status: rejected ? "AD_STATUS_AUDIT_DENY" : "AD_STATUS_DELIVERY_OK", review: rejected ? "rejected" : "approved",
        creatives: [{ material_id: aid, status, format: "SINGLE_VIDEO", label: name, tiktok_item_id: null, video_id: `DEMO-V-${aid}`, images: [], identity }],
        texts: [a === 1 ? "Ramai tak tahu cara ni boleh jimat sampai 40% setiap bulan!" : "Harga istimewa untuk 100 orang terawal — tengok sampai habis!"],
        ctas: lead ? [] : [c.objective === "VIDEO_VIEWS" ? "WATCH_NOW" : a === 1 ? "LEARN_MORE" : "SHOP_NOW"], cta_dynamic: lead,
        identity, landing: lead ? [] : ["https://www.contoh-kedai.my/promo-hujung-tahun"],
        utm: lead ? [] : [{ key: "utm_source", value: "tiktok" }, { key: "utm_campaign", value: "__CAMPAIGN_NAME__" }],
        page_ids: lead ? [`DEMO-FORM-${tail}`] : [], disclaimer: null, manual: true,
        today: demoMetric(`${aid}t`, 1, status === "ENABLE" && !rejected && g.status === "ENABLE", c.objective),
        d7: demoMetric(aid, 7, status === "ENABLE" && g.status === "ENABLE", c.objective),
      };
      return ad;
    }));
  return { adgroups, ads };
}

async function demoCampaign(bid: number, adv: string, cid: string): Promise<AdsCampaign | null> {
  const all = await smartAccounts(bid, true);
  const idx = all.findIndex((a) => a.advertiser_id === adv);
  return demoManual(adv, idx < 0 ? 9 : idx, mytToday()).find((x) => x.campaign_id === cid) ?? null;
}

/* ── Detail (ad groups + ads) ───────────────────────────────────── */

const EMPTY_REP = () => ({ today: new Map<string, SpMetric>(), d7: new Map<string, SpMetric>() });

export async function loadManualDetail(bid: number, adv: string, cid: string): Promise<SpDetail | null> {
  const today = mytToday();
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  const changes = Object.fromEntries(await lastChanges(bid));
  if (demo) {
    const c = await demoCampaign(bid, adv, cid);
    return c ? { ...demoTree(c), error: null, last_changes: changes } : null;
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) return { adgroups: [], ads: [], error: conn.access_token_enc ? NO_SCOPE : NO_CONN, last_changes: changes };
  if ((await gmvIds(bid, adv)).has(cid)) return null;
  const key = `${adv}:sp:m:${cid}`;
  const cached = await cacheGet<Omit<SpDetail, "last_changes">>(bid, key, DETAIL_TTL_MIN);
  if (cached) return { ...cached, last_changes: changes };
  const token = decryptToken(conn.access_token_enc);
  try {
    const d = await withTtContext(bid, "ui", 35_000, async () => {
      const groups = (await pages("/adgroup/get/", token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 2))
        .map(parseManualAdgroup).filter((g) => g.status !== "DELETE" && g.adgroup_id);
      const lead = new Set(groups.filter((g) => /LEAD_GEN|INSTANT_FORM/.test(g.info?.promotion_type ?? "")).map((g) => g.adgroup_id));
      const ads = (await pages("/ad/get/", token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 3))
        .map((x) => parseManualAd(x, lead)).filter((a) => a.status !== "DELETE" && a.ad_id);
      const gr = groups.length ? await reportBy(token, adv, "adgroup", today, [cid]) : EMPTY_REP();
      const ar = ads.length ? await reportBy(token, adv, "ad", today, [cid]) : EMPTY_REP();
      return {
        adgroups: groups.map((g) => ({ ...g, today: gr.today.get(g.adgroup_id) ?? ZERO, d7: gr.d7.get(g.adgroup_id) ?? ZERO })),
        ads: ads.map((a) => ({ ...a, today: ar.today.get(a.ad_id) ?? ZERO, d7: ar.d7.get(a.ad_id) ?? ZERO })),
        error: null,
      };
    });
    await cachePut(bid, key, d);
    return { ...d, last_changes: changes };
  } catch (e: any) {
    return { adgroups: [], ads: [], error: String(e?.message || e).slice(0, 200), last_changes: changes };
  }
}

/* ── Creatives (videos / images / identity / form names / 7-day per-ad metrics) ── */

async function readAdMetrics(token: string, adv: string, cid: string, from: string, to: string, out: SpCreativeExtra) {
  const run = (metrics: string[], filtered: boolean) => splitWeek(from, to, (s, e) => runRange(metrics, filtered, s, e));
  const runRange = async (metrics: string[], filtered: boolean, start: string, end: string) => {
    const d = await ttFetch("/report/integrated/get/", {
      token, bigIntSafe: true,
      query: {
        advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_AD", dimensions: ["ad_id"], metrics,
        start_date: start, end_date: end, page_size: 1000,
        ...(filtered ? { filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify([cid]) }] } : {}),
      },
    });
    const rows: SpCrMetric[] = [];
    for (const r of (Array.isArray(d?.list) ? d.list : [])) {
      const ad = str(r?.dimensions?.ad_id);
      if (ad) rows.push(metricRow(ad, ad, null, r?.metrics ?? {}));
    }
    return rows;
  };
  const tries: [string[], boolean][] = [[FULL_METRICS, true], [BASE_METRICS, true], [FULL_METRICS, false], [BASE_METRICS, false]];
  let last: unknown = null;
  for (const [m, f] of tries) {
    try { out.metrics = await run(m, f); return; } catch (e) { last = e; }
  }
  throw last;
}

export async function loadManualCreatives(bid: number, adv: string, cid: string): Promise<SpCreativeExtra | null> {
  const today = mytToday();
  const from = addDays(today, -6);
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  if (demo) {
    const c = await demoCampaign(bid, adv, cid);
    return c ? demoExtra(demoTree(c).ads, from, today) : null;
  }
  const empty: SpCreativeExtra = { demo: false, from, to: today, videos: {}, images: {}, identities: {}, forms: {}, metrics: [], notes: [] };
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) return { ...empty, notes: [conn.access_token_enc ? NO_SCOPE : NO_CONN] };
  const key = `${adv}:spc:m:${cid}`;
  const cached = await cacheGet<SpCreativeExtra>(bid, key, BUNDLE_TTL_MIN);
  if (cached) return cached;
  const detail = await loadManualDetail(bid, adv, cid);
  if (!detail) return null;
  if (detail.error) return { ...empty, notes: [detail.error] };
  const ads = detail.ads;
  const token = decryptToken(conn.access_token_enc);
  const out = empty;
  const crs = ads.flatMap((a) => a.creatives);
  const videoIds = [...new Set(crs.filter((c) => c.video_id).map((c) => c.video_id!))];
  const imageIds = [...new Set(crs.flatMap((c) => c.images ?? []))];
  const refs = new Map<string, { type: string; bc: string | null }>();
  for (const r of ads.map((a) => a.identity)) if (r?.type) refs.set(`${r.type}:${r.bc ?? ""}`, { type: r.type, bc: r.bc });
  const formIds = new Set(ads.flatMap((a) => a.page_ids ?? []));
  const part = async (label: string, f: () => Promise<void>) => {
    try { await f(); } catch { out.notes.push(label); }
  };
  await withTtContext(bid, "ui", 45_000, async () => {
    if (videoIds.length) await part("Pratonton video tidak dapat dibaca dari TikTok.", () => readVideos(token, adv, videoIds, out));
    if (imageIds.length) await part("Gambar iklan tidak dapat dibaca dari TikTok.", () => readImages(token, adv, imageIds, out));
    if (refs.size) await part("Nama identiti iklan tidak dapat dibaca dari TikTok.", () => readIdentities(token, adv, [...refs.values()], out));
    if (formIds.size) await part("Nama borang (Instant Form) tidak dapat dibaca dari TikTok.", () => readForms(token, adv, formIds, out));
    if (ads.length) await part("Metrik setiap iklan tidak dapat dibaca dari TikTok.", () => readAdMetrics(token, adv, cid, from, today, out));
  }).catch(() => { out.notes.push("TikTok sibuk — sebahagian maklumat kreatif tidak dimuatkan. Cuba lagi sebentar."); });
  if (!out.notes.length) await cachePut(bid, key, out);
  return out;
}

/* ── TikTok's official preview of an existing regular ad (on click) ── */

export async function manualAdPreview(bid: number, adv: string, adId: string): Promise<{ link: string | null; note: string | null } | null> {
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  if (demo) return { link: null, note: "Pratonton rasmi tidak tersedia untuk akaun demo." };
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) return { link: null, note: conn.access_token_enc ? NO_SCOPE : NO_CONN };
  const key = `${adv}:spp:m:${adId}`;
  const cached = await cacheGet<{ link: string | null; note: string | null }>(bid, key, PREVIEW_TTL_MIN);
  if (cached?.link) return cached;
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/creative/ads_preview/create/", { token, bigIntSafe: true, method: "POST", body: { advertiser_id: adv, preview_type: "AD", ad_id: adId } }));
  const fromIframe = typeof d?.iframe === "string" ? (d.iframe.match(/src=["']([^"']+)["']/)?.[1] ?? null) : null;
  const raw = httpsOrNull(d?.preview_link) ?? httpsOrNull(d?.preview_url) ?? httpsOrNull(fromIframe);
  let link: string | null = null;
  try {
    if (raw && /(^|\.)tiktok\.com$/i.test(new URL(raw).hostname)) link = raw;
  } catch { /* not a URL */ }
  const out = link ? { link, note: null } : { link: null, note: "TikTok tidak memberi pautan pratonton untuk iklan ini." };
  if (link) await cachePut(bid, key, out);
  return out;
}

/* ── One ad group / ad, fresh (the "before" of a change) ────────── */

export async function readAdgroupRaw(token: string, adv: string, gid: string): Promise<any | null> {
  const d = await ttFetch("/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [gid] }, page_size: 1 } });
  return d.list?.[0] ?? null;
}
export async function readAdRaw(token: string, adv: string, aid: string): Promise<any | null> {
  const d = await ttFetch("/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { ad_ids: [aid] }, page_size: 1 } });
  return d.list?.[0] ?? null;
}
const notManual = (x: any) => !!x?.campaign_automation_type && str(x.campaign_automation_type) !== "MANUAL";

export async function manualState(bid: number, adv: string, level: ManualLevel, id: string): Promise<SpState> {
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const notFound = new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
  if (demo) {
    const m = id.match(/^(MN\d+)G\d/);
    const c = m ? await demoCampaign(bid, adv, m[1]) : null;
    if (!c) throw notFound;
    const tree = demoTree(c);
    const raw: RawManual = { campaign_id: c.campaign_id, name: c.name, objective: c.objective, status: c.status, secondary_status: null,
      budget: c.budget, budget_mode: c.budget_mode, cbo: c.cbo, modify_time: null, create_time: null };
    if (level === "adgroup") {
      const g = tree.adgroups.find((x) => x.adgroup_id === id);
      if (!g) throw notFound;
      return { level, source: "demo", currency: acc.currency, g, campaign: raw, raw: demoAdgroupRaw(g) };
    }
    const a = tree.ads.find((x) => x.ad_id === id);
    if (!a) throw notFound;
    return { level, source: "demo", currency: acc.currency, a, raw: demoAdRaw(a) };
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn.access_token_enc ? NO_SCOPE : NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  const gmv = await gmvIds(bid, adv);
  return withTtContext(bid, "ui", 20_000, async (): Promise<SpState> => {
    if (level === "adgroup") {
      const x = await readAdgroupRaw(token, adv, id);
      if (!x) throw notFound;
      if (notManual(x) || gmv.has(str(x.campaign_id))) throw new Error("Ad group ini bukan dalam kempen Manual.");
      const g = parseManualAdgroup(x);
      const campaign = g.campaign_id ? await readManual(token, adv, g.campaign_id) : null;
      return { level, source: "tiktok", currency: acc.currency, g, campaign, raw: x };
    }
    const x = await readAdRaw(token, adv, id);
    if (!x) throw notFound;
    if (notManual(x) || gmv.has(str(x.campaign_id))) throw new Error("Iklan ini bukan dalam kempen Manual.");
    return { level, source: "tiktok", currency: acc.currency, a: parseManualAd(x, new Set()), raw: x };
  });
}

/* ── Planning ───────────────────────────────────────────────────── */

export async function planManualAction(bid: number, adv: string, level: ManualLevel, id: string, action: ManualAction, value: any,
  pre?: SpState): Promise<SpPlan> {
  const s = pre && pre.level === level ? pre : await manualState(bid, adv, level, id);
  if (s.level === "campaign") throw new Error("Tindakan tidak dikenali.");
  const name = s.level === "adgroup" ? s.g.name : s.a.name;
  const status = s.level === "adgroup" ? s.g.status : s.a.status;
  if (status === "DELETE") throw new Error("Objek ini sudah dipadam.");
  const warnings: string[] = [];
  const base = { objectType: level, objectName: name, state: s };

  if (action === "status") {
    const op = String(value?.operation_status ?? "");
    if (op !== "ENABLE" && op !== "DISABLE") throw new Error("Status tidak sah.");
    if (op === status) {
      throw new Error(level === "adgroup" ? (op === "ENABLE" ? "Ad group ini sudah aktif." : "Ad group ini sudah dihentikan sementara.")
        : op === "ENABLE" ? "Iklan ini sudah aktif." : "Iklan ini sudah dihentikan sementara.");
    }
    const parentOff = (s.level === "adgroup" && s.campaign != null && s.campaign.status !== "ENABLE") || value?.parent_active === false;
    if (op === "ENABLE") warnings.push(parentOff ? "Kempen atau ad group induknya masih dihentikan sementara — ia tidak berbelanja sehingga induknya diaktifkan." : "Iklan akan mula berbelanja serta-merta selepas diaktifkan.");
    if (op === "DISABLE" && level === "adgroup") warnings.push("Semua iklan di bawahnya berhenti dihantar selagi ia dihentikan sementara.");
    if (op === "ENABLE" && s.level === "ad" && s.a.review === "rejected") warnings.push("Iklan ini ditolak oleh TikTok — ia tidak akan ditayang walaupun diaktifkan.");
    const path = level === "adgroup" ? "/adgroup/status/update/" : "/ad/status/update/";
    const ids = level === "adgroup" ? { adgroup_ids: [id] } : { ad_ids: [id] };
    return { before: { operation_status: status }, after: { operation_status: op }, warnings, path,
      body: { advertiser_id: adv, ...ids, operation_status: op }, ...base };
  }

  if (action === "budget") {
    if (s.level !== "adgroup") throw new Error("Bajet tiada di peringkat iklan.");
    if (s.campaign?.cbo) throw new Error("Bajet ditetapkan di peringkat kempen (pengoptimuman bajet kempen hidup).");
    const cur = s.g.budget;
    if (cur == null) throw new Error("Ad group ini tiada bajet sendiri.");
    const b = Number(value?.budget);
    if (!(b > 0)) throw new Error("Bajet mesti lebih daripada 0.");
    const nb = Math.round(b * 100) / 100;
    const lifetime = /TOTAL/i.test(s.g.budget_mode ?? "");
    // A daily budget already changed for tomorrow: compare with that (TikTok keeps one scheduled budget per ad group).
    const sched = lifetime ? null : s.g.info?.scheduled_budget ?? null;
    if (sched != null && Math.abs(nb - sched) < 0.005) throw new Error("Bajet ini sudah dijadualkan mulai esok.");
    if (sched == null && Math.abs(nb - cur) < 0.005) throw new Error("Bajet sama seperti sekarang.");
    const ccy = s.currency || "MYR";
    const low = lifetime
      ? lifetimeBudgetError(ccy, nb, scheduleDays(s.raw?.schedule_start_time, s.raw?.schedule_end_time))
      : dailyBudgetError(ccy, nb);
    if (low) throw new Error(low);
    if (nb > cur * 2) warnings.push("Bajet dinaikkan lebih daripada 2× — pastikan baki akaun mencukupi.");
    if (nb > cur * 1.5 || nb < cur * 0.5) warnings.push("Perubahan bajet yang besar boleh mengganggu fasa pembelajaran iklan.");
    const m = { budget_mode: s.g.budget_mode };
    if (lifetime) {
      warnings.push("Ini bajet sepanjang hayat ad group, bukan bajet harian.");
      return { before: { budget: cur, ...m }, after: { budget: nb, ...m }, warnings, path: "/adgroup/budget/update/",
        body: { advertiser_id: adv, budget: [{ adgroup_id: id, budget: nb }] }, ...base };
    }
    // TikTok changes a DAILY ad group budget through a scheduled budget: it applies from 00:00 tomorrow.
    warnings.push("Bajet harian baharu berkuat kuasa esok jam 00:00 (zon waktu akaun iklan); bajet hari ini tidak berubah.");
    if (s.level === "adgroup" && s.g.info?.scheduled_budget != null)
      warnings.push("Ad group ini sudah ada perubahan bajet yang dijadualkan — yang baharu akan menggantikannya.");
    warnings.push("TikTok tidak menerima perubahan bajet antara 23:55 dan 00:00.");
    // Shown as "Bajet mulai esok" (today's budget stays); the read-back checks scheduled_budget, not budget.
    return { before: { budget: cur, budget_tomorrow: sched ?? cur, ...m }, after: { budget: nb, budget_tomorrow: nb, ...m }, warnings,
      path: "/adgroup/budget/update/",
      body: { advertiser_id: adv, scheduled_budget: [{ adgroup_id: id, scheduled_budget: nb }] },
      expect: { set: Math.abs(nb - cur) < 0.005 ? {} : { scheduled_budget: nb }, keep: { budget: cur } }, ...base };
  }
  if (action === "bid") {
    if (s.level !== "adgroup") throw new Error("Bida hanya ada di peringkat ad group.");
    const raw = s.raw;
    if (!raw) throw new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
    if (str(raw.bid_type) !== "BID_TYPE_CUSTOM") throw new Error("Ad group ini guna bida automatik — tiada bida untuk diubah.");
    if (!s.campaign) throw new Error("Kempen ad group ini tidak dapat dibaca — cuba lagi sebentar.");
    // The bid follows the billing event: oCPM bids sit in conversion_bid_price, CPC / CPM / CPV bids in bid_price.
    const field: "bid_price" | "conversion_bid_price" = pos(raw.conversion_bid_price) != null ? "conversion_bid_price" : "bid_price";
    const cur = pos(raw[field]);
    if (cur == null) throw new Error("Ad group ini tiada bida untuk diubah.");
    const v = Number(value?.bid);
    if (!(v > 0)) throw new Error("Bida mesti lebih daripada 0.");
    const nb = Math.round(v * 100) / 100;
    if (Math.abs(nb - cur) < 0.005) throw new Error("Bida sama seperti sekarang.");
    const { body, expect } = adgroupUpdate(adv, raw, !!s.campaign.cbo, name, { field, value: nb });
    if (nb > cur * 1.5 || nb < cur * 0.5) warnings.push("Perubahan bida yang besar boleh mengganggu fasa pembelajaran iklan.");
    warnings.push("TikTok menggantikan seluruh tetapan ad group pada setiap kemas kini — semua tetapan semasa dihantar semula tanpa berubah; hanya bida ditukar.");
    warnings.push("Selepas dihantar, ad group dibaca semula untuk memastikan tiada tetapan lain berubah.");
    return { before: { [field]: cur }, after: { [field]: nb }, warnings, path: "/adgroup/update/", body, expect, ...base };
  }

  if (action === "rename") {
    const raw = s.raw;
    if (!raw) throw new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
    const n = cleanName(value?.name, name);
    if (s.level === "adgroup") {
      if (!s.campaign) throw new Error("Kempen ad group ini tidak dapat dibaca — cuba lagi sebentar.");
      const { body, expect } = adgroupUpdate(adv, raw, !!s.campaign.cbo, n);
      warnings.push("TikTok menggantikan seluruh tetapan ad group pada setiap kemas kini — semua tetapan semasa dihantar semula tanpa berubah; hanya nama ditukar.");
      warnings.push("Selepas dihantar, ad group dibaca semula untuk memastikan tiada tetapan lain berubah.");
      return { before: { adgroup_name: name }, after: { adgroup_name: n }, warnings, path: "/adgroup/update/", body, expect, ...base };
    }
    const { body, expect } = adUpdate(adv, raw, { ad_name: n });
    warnings.push("Selepas dihantar, iklan dibaca semula untuk memastikan tiada tetapan lain berubah.");
    return { before: { ad_name: name }, after: { ad_name: n }, warnings, path: "/ad/update/", body, expect, ...base };
  }

  if (action === "ad_edit") {
    if (s.level !== "ad") throw new Error("Teks, CTA dan laman destinasi hanya ada di peringkat iklan.");
    const raw = s.raw;
    if (!raw) throw new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
    const spark = !!str(raw.tiktok_item_id);
    const curText = str(raw.ad_text);
    const curCta = str(raw.call_to_action);
    const curLanding = str(raw.landing_page_url);
    const change: AdChange = {};
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    if (value?.text != null && String(value.text).trim() !== curText) {
      if (spark) throw new Error("Teks iklan Spark ialah kapsyen siaran TikTok itu sendiri — ia tidak boleh diubah melalui iklan.");
      if (Array.isArray(raw.ad_texts) && raw.ad_texts.length) throw new Error("Iklan ini guna beberapa teks (Iklan Carian) — teksnya belum boleh diubah di sini.");
      change.ad_text = cleanAdText(value.text);
      before.ad_text = curText || null; after.ad_text = change.ad_text;
    }
    if (value?.cta != null && String(value.cta) !== "" && String(value.cta) !== curCta) {
      const c = String(value.cta);
      if (!CTAS.includes(c)) throw new Error("Butang tindakan (CTA) tidak sah.");
      if (!curCta && !str(raw.call_to_action_id)) throw new Error("Iklan ini tiada butang tindakan (CTA) — ia tidak boleh ditambah di sini.");
      if (!curCta) warnings.push("CTA dinamik (dipilih automatik oleh TikTok) akan diganti dengan CTA tetap ini.");
      change.call_to_action = c;
      before.call_to_action = curCta || (str(raw.call_to_action_id) ? "DYNAMIC" : null); after.call_to_action = c;
    }
    if (value?.landing != null && String(value.landing).trim() !== curLanding) {
      if (!curLanding) throw new Error("Iklan ini tiada laman destinasi (contohnya borang atau profil) — ia tidak boleh ditambah di sini.");
      change.landing_page_url = cleanLanding(value.landing);
      before.landing_page_url = curLanding; after.landing_page_url = change.landing_page_url;
      if (Array.isArray(raw.utm_params) && raw.utm_params.length)
        warnings.push("Parameter URL (UTM) yang disimpan diambil semula daripada URL baharu.");
    }
    if (!Object.keys(change).length) throw new Error("Tiada perubahan.");
    const { body, expect } = adUpdate(adv, raw, change);
    warnings.push("TikTok akan menyemak semula iklan ini selepas teks, CTA atau laman destinasi berubah — ia mungkin berhenti ditayang sehingga diluluskan.");
    warnings.push("Selepas dihantar, iklan dibaca semula untuk memastikan tiada tetapan lain berubah.");
    return { before, after, warnings, path: "/ad/update/", body, expect, ...base };
  }

  if (action === "appeal") {
    const review = s.level === "adgroup" ? s.g.review : s.a.review;
    if (review !== "rejected") throw new Error(level === "adgroup" ? "Hanya ad group yang ditolak boleh dirayu." : "Hanya iklan yang ditolak boleh dirayu.");
    const reason = String(value?.reason ?? "").trim();
    if (reason.length < 10) throw new Error("Tulis sebab rayuan (sekurang-kurangnya 10 aksara).");
    if (reason.length > 1000) throw new Error("Sebab rayuan terlalu panjang (maksimum 1000 aksara).");
    warnings.push("TikTok menerima satu rayuan bagi setiap penolakan; semakan semula mengambil masa — semak status kemudian.");
    const gid = s.level === "adgroup" ? id : s.a.adgroup_id;
    return { before: { review: "rejected" }, after: { appeal_reason: reason }, warnings, path: "/adgroup/appeal/",
      body: { advertiser_id: adv, adgroup_id: gid, ...(s.level === "ad" ? { ad_id: id } : {}), appeal_reason: reason }, ...base };
  }
  throw new Error("Tindakan tidak dikenali.");
}

/** Live only: re-read what the write changed (an edit: compared with what was meant to change and stay). */
export async function verifyManual(token: string, adv: string, level: ManualLevel, id: string, expect?: Expect): Promise<unknown> {
  if (expect) return verifyEdit(level === "adgroup" ? await readAdgroupRaw(token, adv, id) : await readAdRaw(token, adv, id), expect);
  if (level === "adgroup") {
    const x = await readAdgroupRaw(token, adv, id);
    if (!x) return { found: false };
    const g = parseManualAdgroup(x);
    return { operation_status: g.status, adgroup_name: g.name, budget: g.budget, scheduled_budget: g.info?.scheduled_budget ?? null, secondary_status: g.secondary_status };
  }
  const x = await readAdRaw(token, adv, id);
  if (!x) return { found: false };
  const a = parseManualAd(x, new Set());
  return { operation_status: a.status, ad_name: a.name, secondary_status: a.secondary_status, review: a.review };
}

/* ── Why was an ad rejected (read) ──────────────────────────────── */

export async function manualReviewInfo(bid: number, adv: string, adId: string, lang: "ms" | "en"): Promise<{ reasons: string[]; suggestions: string[]; source: string }> {
  const s = await manualState(bid, adv, "ad", adId);
  if (s.level !== "ad") throw new Error("Iklan tidak dijumpai.");
  if (s.source === "demo")
    return {
      reasons: [lang === "en" ? "Landing page does not match the product shown in the video." : "Laman destinasi tidak sepadan dengan produk dalam video."],
      suggestions: [lang === "en" ? "Use a landing page that shows the same product and price, then re-submit." : "Guna laman destinasi yang menunjukkan produk dan harga yang sama, kemudian hantar semula."],
      source: "demo",
    };
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) throw new Error(NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/ad/review_info/", { token, bigIntSafe: true, query: { advertiser_id: adv, ad_ids: [adId], lang } }));
  const out = { reasons: [] as string[], suggestions: [] as string[] };
  collectReasons(d, out);
  return { ...out, source: "tiktok" };
}

/** Why was an ad group rejected (read). */
export async function manualAdgroupReviewInfo(bid: number, adv: string, gid: string, lang: "ms" | "en"): Promise<{ reasons: string[]; suggestions: string[]; source: string }> {
  const s = await manualState(bid, adv, "adgroup", gid);
  if (s.level !== "adgroup") throw new Error("Ad group tidak dijumpai.");
  if (s.source === "demo")
    return {
      reasons: [lang === "en" ? "Targeting includes an age group not allowed for this product category." : "Sasaran merangkumi kumpulan umur yang tidak dibenarkan untuk kategori produk ini."],
      suggestions: [lang === "en" ? "Target 18+ only, then appeal." : "Sasarkan 18 tahun ke atas sahaja, kemudian buat rayuan."],
      source: "demo",
    };
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) throw new Error(NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/adgroup/review_info/", { token, bigIntSafe: true, query: { advertiser_id: adv, adgroup_ids: [gid], lang } }));
  const out = { reasons: [] as string[], suggestions: [] as string[] };
  collectReasons(d, out);
  return { ...out, source: "tiktok" };
}

export type { SpReview };
