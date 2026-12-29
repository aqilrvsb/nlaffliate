import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { SUNSET_CREATE_MSG, manualSunset } from "@/lib/adsSunset";
import { EMOJI, NO_CONN, NO_SCOPE, cacheGet, cachePut, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { newRequestId } from "@/lib/adsCreate";
import { ownerBcPixels } from "@/lib/adsBc";
import { readManual } from "@/lib/adsCampaigns";
import { readAdRaw, readAdgroupRaw } from "@/lib/adsManual";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { LIB_PH, libraryForPicker, type VideoRow } from "@/lib/adsVideos";
import { LOCAL_RX, accountTz, localToDate, utcString } from "@/lib/adsSession";
import { type MinBudget, dailyBudgetError, lifetimeBudgetError, minDailyBudget, scheduleDays } from "@/lib/adsBudgetMin";
import {
  AGE_GROUPS, ALL_HOURS, CAMP_BUDGET_MODES, DEFAULT_AGES, GENDERS, LANDINGS, LIMITS, NAME_MAX, NETWORKS, OBJ, OSES,
  PLACEMENTS, pixelEvents, PRICE_MAX, PRICE_MIN, PRICE_TOP, PURCHASE_EVENTS, ROAS_MAX, ROAS_MIN, SPECIAL_INDUSTRIES, SP_BUDGET_MODES, TIKTOK_OPTIONAL,
  VALUE_STRATEGIES, WIZ_CTAS, WIZ_TIMEZONES, displayNameOk, goalOptions, manualDynamicOk, minRoasBudgetError, ttLen,
  type AdType, type AgBudgetMode, type CampBudgetMode, type IdentityMode, type ObjKey, type ValueStrategy, type VboCheck, type WizCarousel,
  type WizPost, type WizValue, type WizVideo,
  SEARCH_OBJ, searchOk,
} from "@/lib/adsWizardSpec";

/**
 * IKLAN → Ads → Create Ad (key ads-create): AdRate's 5-step wizard, built as ONE confirmed task.
 *
 * Reads (only while a person uses the wizard; cached 15 min / 24 h):
 *   /advertiser/info/ · /identity/get/ (TT_USER, BC_AUTH_TT, AUTH_CODE, CUSTOMIZED_USER) · /pixel/list/
 *   (no Pixel → the owner BC's /bc/get/ + /bc/asset/admin/get/ PIXEL, BC admins only) · /page/get/
 *   (TIKTOK_INSTANT_PAGE + LEAD_GEN, names only) · /app/list/ · /dmp/custom_audience/list/ (names only)
 *   /tool/region/ · /tool/language/ · /tool/interest_category/ · /identity/video/get/ · /file/video/ad/search/
 *   /file/image/ad/search/ · /file/music/get/ (CAROUSEL_ADS)
 * Writes — ONE confirm, then a chain run as a task (lib/adsBatch.ts → lib/adsWrite.ts; dry_run = audited only):
 *   1. campaign   POST /campaign/create/ | /smart_plus/campaign/create/    created PAUSED (DISABLE), request_id
 *   2. adgroup    POST /adgroup/create/  | /smart_plus/adgroup/create/     request_id
 *   3. cta        POST /creative/portfolio/create/ (Dynamic CTA; the CTA is read from /creative/cta/recommend/ when it runs)
 *   4. cover:<v>  POST /file/image/ad/upload/ UPLOAD_BY_URL — one cover image per pushed video (its own cover frame)
 *   5. ad:<n>     POST /ad/create/ (≤20 creatives a call) | aco: /ad/aco/create/ | Smart+: /smart_plus/ad/create/
 *   6. (Enable after creation) start the campaign;  cleanup (when ticked): delete the campaign if 2–5 fails (live only).
 * A failed step stops the chain; the campaign was created paused, so nothing half-built spends.
 */

export const NEW_CAMPAIGN = "NEW_CAMPAIGN_ID";
export const NEW_ADGROUP = "NEW_ADGROUP_ID";
export const NEW_CTA = "NEW_CTA_ID";
export const coverRef = (vid: string) => `COVER_${vid}`;

const ID_RX = /^[\w.:\/-]{2,200}$/;
const NUM_RX = /^\d{5,25}$/;
const RID_RX = /^\d{10,19}$/;
const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const URL_RX = /^https?:\/\/[^\s/$.?#][^\s]*$/i;
const CTX_TTL_MIN = 15;
const TOOL_TTL_MIN = 24 * 60;
const LIST_TTL_MIN = 10;

/* ── Context (the wizard's first read) ──────────────────────────── */

export type WizIdentity = {
  identity_id: string; identity_type: IdentityMode; bc_id: string | null;
  name: string; username: string | null; avatar: string | null; can_pull: boolean; can_push: boolean;
};
export type WizPixel = { pixel_id: string; name: string; events: string[]; code?: string | null };
export type WizPage = { page_id: string; name: string; kind: "INSTANT_PAGE" | "INSTANT_FORM" };
export type WizApp = { app_id: string; name: string; platform: string };
export type WizAudience = { id: string; name: string; size: number | null };
export type WizContext = {
  source: "demo" | "tiktok"; advertiser_name: string | null; currency: string; tz: string; min_budget: MinBudget | null;
  identities: WizIdentity[]; pixels: WizPixel[]; pages: WizPage[]; apps: WizApp[]; audiences: WizAudience[];
  /** No Pixel on the account: Pixels its owner BC owns but hasn't shared to it (BC admins only; lib/adsBc.ts ownerBcPixels). */
  bc_pixels?: { pixel_id: string; name: string }[];
  /** Parts TikTok did not answer (the rest still loads). */
  errors: string[];
};

/**
 * Demo context. The second demo account (ID ends in 2) lacks a few things the first has, so Batch Cipta can show its
 * fallbacks: the Spark code (own videos instead), the Business Center pixel (link it), a custom audience (share it),
 * a custom identity (recreate it) and its own instant form (Salin Iklan asks which form to use).
 */
const DEMO_CTX = (adv = ""): Omit<WizContext, "advertiser_name" | "currency" | "tz" | "min_budget"> => {
  const two = adv.endsWith("2");
  return {
  source: "demo",
  identities: ([
    { identity_id: "DEMO-TTUSER-1", identity_type: "TT_USER", bc_id: null, name: "Akaun Demo", username: "brand.demo", avatar: null, can_pull: true, can_push: true },
    { identity_id: "DEMO-BCAUTH-1", identity_type: "BC_AUTH_TT", bc_id: "7000000000000000001", name: "Akaun Demo BC", username: "brand.demo.bc", avatar: null, can_pull: true, can_push: true },
    { identity_id: "DEMO-AUTH-1", identity_type: "AUTH_CODE", bc_id: null, name: "Kreator Demo (kod)", username: "kreator.demo", avatar: null, can_pull: true, can_push: false },
    { identity_id: "DEMO-CUSTOM-1", identity_type: "CUSTOMIZED_USER", bc_id: null, name: "Brand Demo", username: null, avatar: null, can_pull: false, can_push: true },
    { identity_id: "DEMO-CUSTOM-2", identity_type: "CUSTOMIZED_USER", bc_id: null, name: "Kedai Demo Rasmi", username: null, avatar: null, can_pull: false, can_push: true },
  ] as WizIdentity[]).filter((i) => !(two && (i.identity_type === "AUTH_CODE" || i.identity_id === "DEMO-CUSTOM-2"))),
  pixels: [
    { pixel_id: "DEMO-PIXEL-1", name: "Pixel Demo", events: ["SHOPPING", "ON_WEB_CART", "INITIATE_ORDER", "ON_WEB_DETAIL", "FORM"] },
    ...(two ? [] : [{ pixel_id: "DEMO-PX-1", name: "Pixel Kedai Demo", code: "CDEMO1PIXEL0001", events: ["SHOPPING", "ON_WEB_CART", "INITIATE_ORDER", "ON_WEB_DETAIL"] }]),
  ],
  pages: [
    { page_id: "DEMO-PAGE-1", name: "Instant Page Demo", kind: "INSTANT_PAGE" },
    two ? { page_id: "DEMO-FORM-2", name: "Borang Prospek Kedai", kind: "INSTANT_FORM" } : { page_id: "DEMO-FORM-1", name: "Borang Demo", kind: "INSTANT_FORM" },
  ],
  apps: [{ app_id: "DEMO-APP-1", name: "Aplikasi Demo", platform: "ANDROID" }],
  audiences: [
    { id: "DEMO-AUD-1", name: "Pembeli 180 hari", size: 12000 },
    { id: "DEMO-AUD-2", name: "Pelawat laman 30 hari", size: 48000 },
    ...(two ? [] : [{ id: "DEMO-AUD-3", name: "Pembeli VIP 365 hari", size: 3200 }]),
  ],
  errors: [],
  };
};

async function liveToken(bid: number): Promise<string> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn?.access_token_enc ? NO_SCOPE : NO_CONN);
  return decryptToken(conn.access_token_enc);
}

const listOf = (d: any, ...keys: string[]): any[] => {
  for (const k of keys) if (Array.isArray(d?.[k])) return d[k];
  return [];
};

async function readIdentities(token: string, adv: string, ownerBc?: (bc: string) => void): Promise<WizIdentity[]> {
  const info = await ttFetch("/advertiser/info/", { token, bigIntSafe: true, query: { advertiser_ids: [adv], fields: ["advertiser_id", "owner_bc_id"] } });
  const bc = str(info?.list?.[0]?.owner_bc_id);
  ownerBc?.(bc);
  const refs: { type: IdentityMode; bc: string | null }[] = [{ type: "TT_USER", bc: null }];
  if (NUM_RX.test(bc)) refs.push({ type: "BC_AUTH_TT", bc });
  refs.push({ type: "AUTH_CODE", bc: null }, { type: "CUSTOMIZED_USER", bc: null });
  const out: WizIdentity[] = [];
  for (const r of refs) {
    const d = await ttFetch("/identity/get/", {
      token, bigIntSafe: true,
      query: { advertiser_id: adv, identity_type: r.type, page_size: 100, ...(r.bc ? { identity_authorized_bc_id: r.bc } : {}) },
    });
    for (const x of listOf(d, "identity_list", "list")) {
      const id = str(x?.identity_id);
      if (!id) continue;
      const ok = str(x.available_status || "AVAILABLE") === "AVAILABLE";
      out.push({
        identity_id: id, identity_type: r.type, bc_id: r.bc,
        name: str(x.display_name) || str(x.username) || id,
        username: x.username ? str(x.username).replace(/^@/, "") : null,
        avatar: httpsOrNull(x.profile_image) ?? httpsOrNull(x.profile_image_url),
        can_pull: r.type !== "CUSTOMIZED_USER" && ok && x.can_pull_video !== false,
        can_push: r.type === "CUSTOMIZED_USER" || (ok && x.can_push_video !== false && r.type !== "AUTH_CODE"),
      });
    }
  }
  return out;
}

async function readPixels(token: string, adv: string): Promise<WizPixel[]> {
  const out: WizPixel[] = [];
  for (let page = 1; page <= 3; page++) {
    const d = await ttFetch("/pixel/list/", { token, bigIntSafe: true, query: { advertiser_id: adv, page, page_size: 20 } });
    for (const p of listOf(d, "pixels", "list")) {
      const id = str(p?.pixel_id);
      if (!id) continue;
      const events = [...new Set(listOf(p, "events").map((e: any) => str(e?.optimization_event)).filter(Boolean))] as string[];
      out.push({ pixel_id: id, name: str(p.pixel_name) || str(p.pixel_code) || id, events, code: str(p.pixel_code).trim() || null });
    }
    if (Number(d?.page_info?.total_page ?? 1) <= page) break;
  }
  return out;
}

async function readPages(token: string, adv: string): Promise<WizPage[]> {
  const out: WizPage[] = [];
  for (const [type, kind] of [["TIKTOK_INSTANT_PAGE", "INSTANT_PAGE"], ["LEAD_GEN", "INSTANT_FORM"]] as const) {
    for (let page = 1; page <= 2; page++) {
      const d = await ttFetch("/page/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, business_types: [type], status: "PUBLISHED", page, page_size: 100 } });
      for (const p of listOf(d, "list")) {
        const id = str(p?.page_id);
        if (id) out.push({ page_id: id, name: str(p.title) || id, kind });
      }
      if (Number(d?.page_info?.total_page ?? 1) <= page) break;
    }
  }
  return out;
}

async function readApps(token: string, adv: string): Promise<WizApp[]> {
  const d = await ttFetch("/app/list/", { token, bigIntSafe: true, query: { advertiser_id: adv } });
  return listOf(d, "apps", "list").map((a: any) => ({ app_id: str(a?.app_id), name: str(a?.app_name) || str(a?.app_id), platform: str(a?.platform).toUpperCase() }))
    .filter((a: WizApp) => a.app_id);
}

async function readAudiences(token: string, adv: string): Promise<WizAudience[]> {
  const out: WizAudience[] = [];
  for (let page = 1; page <= 3; page++) {
    const d = await ttFetch("/dmp/custom_audience/list/", { token, bigIntSafe: true, query: { advertiser_id: adv, page, page_size: 100 } });
    for (const a of listOf(d, "list")) {
      const id = str(a?.audience_id);
      if (!id || a?.is_expired === true) continue;
      const n = Number(a?.cover_num);
      out.push({ id, name: str(a.name) || id, size: Number.isFinite(n) && n > 0 ? n : null });
    }
    if (Number(d?.page_info?.total_page ?? 1) <= page) break;
  }
  return out;
}

async function ownAccount(bid: number, adv: string) {
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  return { conn, demo, acc };
}

/** Account, currency, time zone, identities, pixels, pages, apps and audiences (one read per part; a failed part is listed). */
/** Forget one account's cached context (a Batch task just linked a pixel / shared audiences / made an identity there). */
export async function dropWizardContext(bid: number, adv: string) {
  await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, `${adv}:wiz:ctx`).catch(() => null);
}

export async function wizardContext(bid: number, adv: string, fresh = false): Promise<WizContext | null> {
  if (!ADV_RX.test(adv)) return null;
  const got = await ownAccount(bid, adv).catch(() => null);
  if (!got) return null;
  const cur = got.acc.currency || "MYR";
  const base = { advertiser_name: got.acc.advertiser_name ?? null, currency: cur, tz: await accountTz(bid, adv), min_budget: minDailyBudget(cur) };
  if (got.demo) return { ...base, ...DEMO_CTX(adv) };
  const key = `${adv}:wiz:ctx`;
  if (!fresh) {
    const hit = await cacheGet<Omit<WizContext, keyof typeof base>>(bid, key, CTX_TTL_MIN);
    if (hit) return { ...base, ...hit };
  }
  const token = await liveToken(bid);
  const errors: string[] = [];
  const part = async <T,>(label: string, fn: () => Promise<T>, empty: T): Promise<T> => {
    try { return await fn(); } catch (e: any) { errors.push(`${label}: ${String(e?.message || e).slice(0, 160)}`); return empty; }
  };
  // The owner BC comes with the identity read (/advertiser/info/ owner_bc_id) — no extra call to find it.
  let ownerBc = "";
  let pixelsRead = false;
  const res = await withTtContext(bid, "ui", 40_000, async () => {
    const r = {
      identities: await part("Identiti", () => readIdentities(token, adv, (bc) => { ownerBc = bc; }), [] as WizIdentity[]),
      pixels: await part("Pixel", async () => { const p = await readPixels(token, adv); pixelsRead = true; return p; }, [] as WizPixel[]),
      pages: await part("Instant Page / Instant Form", () => readPages(token, adv), [] as WizPage[]),
      apps: await part("Aplikasi", () => readApps(token, adv), [] as WizApp[]),
      audiences: await part("Audiens", () => readAudiences(token, adv), [] as WizAudience[]),
    };
    // Only when TikTok answered "no Pixel" (a failed read proves nothing) and the account has an owner BC; cached
    // with the rest of the context. ownerBcPixels never throws: a non-admin or a refusal just adds nothing.
    const bc_pixels = pixelsRead && !r.pixels.length && NUM_RX.test(ownerBc) ? await ownerBcPixels(bid, ownerBc) : [];
    return { ...r, bc_pixels };
  });
  const out = { source: "tiktok" as const, ...res, errors };
  if (!errors.length) await cachePut(bid, key, out);
  return { ...base, ...out };
}

/* ── Lookups (pickers) ──────────────────────────────────────────── */

export type WizRegion = { id: string; name: string };
export type WizLanguage = { code: string; name: string };
export type WizInterest = { id: string; name: string; level: number; parent: string | null };
export type WizPostRow = { item_id: string; text: string; poster: string | null; duration: number | null; created: string | null; organic: boolean };
export type WizVideoRow = {
  video_id: string; name: string; poster: string | null; duration: number | null; width: number | null; height: number | null; created: string | null;
  /** Pustaka Video only: not in this ad account yet (uploaded first when the ad is created); our spec check. */
  pending?: boolean; compliance?: VideoRow["compliance"]; compliance_note?: string | null;
};
export type WizImageRow = { image_id: string; url: string | null; width: number | null; height: number | null; carousel: boolean };
export type WizMusicRow = { music_id: string; name: string; author: string | null; duration: number | null; cover: string | null };

const DEMO_REGIONS: WizRegion[] = [
  { id: "1733045", name: "Malaysia" }, { id: "1880251", name: "Singapore" }, { id: "1643084", name: "Indonesia" },
  { id: "1605651", name: "Thailand" }, { id: "1694008", name: "Philippines" }, { id: "1562822", name: "Vietnam" }, { id: "1820814", name: "Brunei" },
];
const DEMO_LANGS: WizLanguage[] = [{ code: "ms", name: "Malay" }, { code: "en", name: "English" }, { code: "zh-Hans", name: "Chinese (Simplified)" }, { code: "ta", name: "Tamil" }];
const DEMO_INTERESTS: WizInterest[] = [
  { id: "15000000000", name: "Beauty & Personal Care", level: 1, parent: null },
  { id: "15001000000", name: "Skincare", level: 2, parent: "15000000000" },
  { id: "20000000000", name: "Apparel & Accessories", level: 1, parent: null },
  { id: "25000000000", name: "Food & Beverage", level: 1, parent: null },
];
const demoPosts = (iid: string): WizPostRow[] =>
  ["Cara guna serum 3 langkah", "Unboxing set hadiah hujung tahun", "Review jujur selepas 30 hari", "Promo payday: beli 2 percuma 1", "Rutin pagi 60 saat"]
    .map((text, i) => ({ item_id: `DEMO-POST-${iid.slice(-1)}${i + 1}`, text, poster: null, duration: 15 + i * 7, created: `2026-12-${String(10 + i).padStart(2, "0")}`, organic: i !== 2 }));
const demoVideos = (): WizVideoRow[] =>
  Array.from({ length: 6 }, (_, i) => ({ video_id: `DEMO-VID-${i + 1}`, name: `video_demo_${i + 1}.mp4`, poster: null, duration: 12 + i * 5, width: 1080, height: 1920, created: `2026-12-${String(16 - i).padStart(2, "0")} 10:00` }));
const demoImages = (): WizImageRow[] => Array.from({ length: 8 }, (_, i) => ({ image_id: `DEMO-IMG-${i + 1}`, url: null, width: 1080, height: 1920, carousel: true }));
const demoMusic = (): WizMusicRow[] => [
  { music_id: "DEMO-MUSIC-1", name: "Upbeat Day", author: "TikTok Library", duration: 30, cover: null },
  { music_id: "DEMO-MUSIC-2", name: "Soft Morning", author: "TikTok Library", duration: 45, cover: null },
];

export type LookupPart = "regions" | "languages" | "interests" | "posts" | "videos" | "images" | "music" | "library" | "vbo";

const VBO_NO_DATA = "Pixel ini belum layak untuk Nilai (ROAS) — TikTok perlukan sekurang-kurangnya 20 pembelian yang menghantar nilai & mata wang dalam 7 hari berturut-turut.";
const VBO_NOT_PURCHASE = "Nilai (ROAS) perlukan acara pembelian (Shopping Complete / Complete Payment) — tukar Acara Penukaran.";
const STRATS: ValueStrategy[] = VALUE_STRATEGIES.map((s) => s.key);
/** Not eligible with a non-purchase event: say that, not "the pixel lacks data". */
const vboReason = (r: VboCheck, event: string): VboCheck =>
  !r.eligible && r.reason === VBO_NO_DATA && !PURCHASE_EVENTS.includes(event) ? { ...r, reason: VBO_NOT_PURCHASE } : r;

/**
 * /tool/vbo_status/ answer → eligible + strategies. Its response fields are not documented to us, so this reads it
 * defensively: vo_status NOT_SUPPORT (or any "NOT"/"UN" status) = not eligible; a strategy named anywhere next to a
 * negative value is dropped; a supported status that names none allows both (TikTok checks again on create).
 */
export function parseVbo(d: any): VboCheck {
  const status = str(d?.vo_status ?? d?.status).toUpperCase();
  const ok = new Set<ValueStrategy>(), bad = new Set<ValueStrategy>();
  const negative = (x: unknown) => x === false || (typeof x === "string" && /NOT|UNSUPPORT|UNAVAILABLE|DISABLE|INELIGIBLE/i.test(x));
  const walk = (x: any, depth: number) => {
    if (x == null || depth > 6) return;
    if (Array.isArray(x)) {
      for (const y of x) if (typeof y === "string") { if ((STRATS as string[]).includes(y)) ok.add(y as ValueStrategy); } else walk(y, depth + 1);
      return;
    }
    if (typeof x !== "object") return;
    const vals = Object.values(x);
    const neg = vals.some(negative);
    for (const v of vals) if (typeof v === "string" && (STRATS as string[]).includes(v)) (neg ? bad : ok).add(v as ValueStrategy);
    for (const [k, v] of Object.entries(x)) {
      const key = k.toUpperCase();
      if (v === null || typeof v !== "object")
        for (const s of STRATS) if (key.includes(s.slice(3))) (negative(v) ? bad : ok).add(s);
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };
  walk(d, 0);
  const strategies = (ok.size ? [...ok] : STRATS).filter((s) => !bad.has(s));
  const notSupported = /NOT|^UN/.test(status);
  const supported = !notSupported && (/SUPPORT|AVAILABLE|ENABLE|ELIGIBLE/.test(status) || ok.size > 0);
  const eligible = supported && strategies.length > 0;
  return { eligible, strategies: eligible ? STRATS.filter((s) => strategies.includes(s)) : [], reason: eligible ? null : VBO_NO_DATA };
}

/**
 * WP-22: may this Pixel + event use Value optimization (Sales-Website)? Read only (/tool/vbo_status/), cached 15 min.
 * A failed read is not cached and says why. Demo: "Pixel Demo" with Shopping / Complete Payment qualifies.
 */
export async function vboCheck(bid: number, adv: string, q: { pixel_id: string; event: string; smart: boolean; cbo: boolean }): Promise<VboCheck> {
  const { demo } = await ownAccount(bid, adv);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(q.pixel_id) || !/^[A-Z_]{2,40}$/.test(q.event)) return { eligible: false, strategies: [], reason: "Pilih Pixel dan acara penukaran dahulu." };
  if (demo)
    return vboReason(q.pixel_id === "DEMO-PIXEL-1" && PURCHASE_EVENTS.includes(q.event)
      ? { eligible: true, strategies: [...STRATS], reason: null }
      : { eligible: false, strategies: [], reason: VBO_NO_DATA }, q.event);
  const key = `${adv}:wiz:vbo:${q.pixel_id}:${q.event}:${q.smart ? "sp" : "m"}:${q.cbo ? 1 : 0}`;
  const hit = await cacheGet<VboCheck>(bid, key, CTX_TTL_MIN);
  if (hit) return vboReason(hit, q.event);
  try {
    const token = await liveToken(bid);
    const d = await withTtContext(bid, "ui", 20_000, () => ttFetch("/tool/vbo_status/", {
      token, bigIntSafe: true,
      query: {
        advertiser_id: adv, objective_type: "WEB_CONVERSIONS", promotion_type: "WEBSITE", placements: ["PLACEMENT_TIKTOK"],
        pixel_id: q.pixel_id, optimization_event: q.event, campaign_automation_type: q.smart ? "UPGRADED_SMART_PLUS" : "MANUAL",
        budget_optimize_on: q.cbo,
      },
    }));
    const res = parseVbo(d);
    await cachePut(bid, key, res);
    return vboReason(res, q.event);
  } catch (e: any) {
    if (e?.message === NO_SCOPE || e?.message === NO_CONN) throw e;
    return { eligible: false, strategies: [], reason: `Tidak dapat menyemak kelayakan Nilai (ROAS) dengan TikTok: ${String(e?.message || e).slice(0, 200)}` };
  }
}

/** One picker page. q: identity (posts), cursor/page, keyword, objective (regions), pixel_id/event/smart/cbo (vbo). */
export async function wizardLookup(bid: number, adv: string, part: LookupPart, q: Record<string, string>): Promise<any> {
  if (part === "vbo")
    return vboCheck(bid, adv, { pixel_id: (q.pixel_id ?? "").trim(), event: (q.event ?? "").trim(), smart: q.smart === "1", cbo: q.cbo === "1" });
  const { demo } = await ownAccount(bid, adv);
  const page = Math.max(1, Math.min(200, Number(q.page) || 1));
  const kw = (q.keyword ?? "").trim().slice(0, 100);
  if (part === "library") {
    // Aset → Pustaka Video: every ready library video. One already in this ad account uses its TikTok video ID; one that
    // isn't gets the placeholder VCOPY_LIB<id> and the Create Ad task uploads it first (asset step), then makes the ad.
    const lib = await libraryForPicker(bid, adv);
    const pushed = lib.map((r) => r.tiktok_id).filter((x): x is string => !!x);
    const info = new Map<string, any>();
    if (!demo && pushed.length) {
      try {
        const token = await liveToken(bid);
        const d = await withTtContext(bid, "ui", 20_000, () => ttFetch("/file/video/ad/info/", {
          token, bigIntSafe: true, query: { advertiser_id: adv, video_ids: pushed.slice(0, 60) },
        }));
        for (const v of listOf(d, "list")) info.set(str(v?.video_id), v);
      } catch { /* posters are optional — the list still works */ }
    }
    const videos: WizVideoRow[] = lib.map((r) => {
      const v = r.tiktok_id ? info.get(r.tiktok_id) : null;
      return {
        video_id: r.tiktok_id ?? `${LIB_PH}${r.id}`, name: r.name, poster: httpsOrNull(v?.video_cover_url) ?? httpsOrNull(v?.poster_url) ?? r.poster_url,
        duration: Number(v?.duration) ? Math.round(Number(v.duration)) : r.duration_s != null ? Math.round(r.duration_s) : null,
        width: Number(v?.width) || r.width || null, height: Number(v?.height) || r.height || null, created: r.at,
        pending: !r.tiktok_id, compliance: r.compliance, compliance_note: r.compliance_note,
      };
    }).filter((v) => !kw || v.name.toLowerCase().includes(kw.toLowerCase()));
    return { videos, has_more: false };
  }
  if (demo) {
    if (part === "regions") return { regions: DEMO_REGIONS };
    if (part === "languages") return { languages: DEMO_LANGS };
    if (part === "interests") return { interests: DEMO_INTERESTS };
    if (part === "posts") return { posts: demoPosts(q.identity_id || "1"), cursor: null, has_more: false };
    if (part === "videos") return { videos: demoVideos().filter((v) => !kw || v.name.includes(kw)), has_more: false };
    if (part === "images") return { images: demoImages(), has_more: false };
    return { music: demoMusic() };
  }
  const token = await liveToken(bid);
  const cached = async <T,>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> => {
    const hit = await cacheGet<T>(bid, key, ttl);
    if (hit) return hit;
    const v = await withTtContext(bid, "ui", 25_000, fn);
    await cachePut(bid, key, v);
    return v;
  };
  if (part === "regions") {
    const obj = /^[A-Z_]{3,30}$/.test(q.objective ?? "") ? q.objective : "TRAFFIC";
    return cached(`${adv}:wiz:reg:${obj}`, TOOL_TTL_MIN, async () => {
      const d = await ttFetch("/tool/region/", {
        token, bigIntSafe: true,
        query: { advertiser_id: adv, placements: ["PLACEMENT_TIKTOK"], objective_type: obj, level_range: "TO_COUNTRY",
          ...(obj === "APP_PROMOTION" ? { app_promotion_type: "APP_INSTALL" } : {}) },
      });
      const regions = listOf(d, "region_info", "list").map((r: any) => ({ id: str(r?.location_id), name: str(r?.name) }))
        .filter((r: WizRegion) => r.id && r.name).sort((a: WizRegion, b: WizRegion) => a.name.localeCompare(b.name));
      return { regions };
    });
  }
  if (part === "languages")
    return cached(`${adv}:wiz:lang`, TOOL_TTL_MIN, async () => {
      const d = await ttFetch("/tool/language/", { token, bigIntSafe: true, query: { advertiser_id: adv } });
      return { languages: listOf(d, "languages", "list").map((l: any) => ({ code: str(l?.code), name: str(l?.name) })).filter((l: WizLanguage) => l.code) };
    });
  if (part === "interests")
    return cached(`${adv}:wiz:int`, TOOL_TTL_MIN, async () => {
      const d = await ttFetch("/tool/interest_category/", { token, bigIntSafe: true, query: { advertiser_id: adv, version: 2, placements: ["PLACEMENT_TIKTOK"] } });
      const rows = listOf(d, "interest_categories", "list");
      const parent = new Map<string, string>();
      for (const r of rows) for (const c of (Array.isArray(r?.sub_category_ids) ? r.sub_category_ids : [])) parent.set(str(c), str(r.interest_category_id));
      return {
        interests: rows.map((r: any) => ({
          id: str(r?.interest_category_id), name: str(r?.interest_category_name), level: Number(r?.level) || 1,
          parent: parent.get(str(r?.interest_category_id)) ?? null,
        })).filter((r: WizInterest) => r.id && r.name),
      };
    });
  if (part === "posts") {
    const ctx = await wizardContext(bid, adv);
    const ident = ctx?.identities.find((i) => i.identity_id === q.identity_id && i.identity_type === q.identity_type);
    if (!ident || ident.identity_type === "CUSTOMIZED_USER") throw new Error("Identiti ini tiada dalam akaun iklan ini.");
    const cursor = /^\d{1,20}$/.test(q.cursor ?? "") ? q.cursor : null;
    const organic = q.organic === "1";
    return cached(`${adv}:wiz:p:${ident.identity_id}:${cursor ?? "0"}:${organic ? 1 : 0}:${kw}`, LIST_TTL_MIN, async () => {
      const d = await ttFetch("/identity/video/get/", {
        token, bigIntSafe: true,
        query: {
          advertiser_id: adv, identity_id: ident.identity_id, identity_type: ident.identity_type, count: 20, item_type: "VIDEO",
          ...(ident.identity_type === "BC_AUTH_TT" ? { identity_authorized_bc_id: ident.bc_id } : {}),
          ...(cursor ? { cursor } : {}), ...(organic ? { exclude_adsonly: true } : {}),
          ...(ident.identity_type === "AUTH_CODE" && kw ? { keyword: kw } : {}),
        },
      });
      const posts: WizPostRow[] = listOf(d, "video_list").map((x: any) => {
        const vi = x?.video_info ?? {};
        const dur = Number(vi.duration);
        const ct = Number(x?.item_info?.create_time ?? x?.create_time);
        return {
          item_id: str(x?.item_id), text: str(x?.text).slice(0, 300),
          poster: httpsOrNull(vi.poster_url) ?? httpsOrNull(vi.preview_url) ?? null,
          duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : null,
          created: Number.isFinite(ct) && ct > 0 ? new Date(ct * 1000).toISOString().slice(0, 10) : null,
          organic: x?.item_info?.is_ads_only !== true && x?.is_ads_only !== true,
        };
      }).filter((p: WizPostRow) => p.item_id);
      return { posts, cursor: d?.cursor != null ? str(d.cursor) : null, has_more: d?.has_more === true };
    });
  }
  if (part === "videos")
    return cached(`${adv}:wiz:v:${page}:${kw}:${q.sort === "MODIFY_TIME" ? "m" : "c"}`, LIST_TTL_MIN, async () => {
      const d = await ttFetch("/file/video/ad/search/", {
        token, bigIntSafe: true,
        query: { advertiser_id: adv, page, page_size: 20, sort_field: q.sort === "MODIFY_TIME" ? "MODIFY_TIME" : "CREATE_TIME", ...(kw ? { filtering: { video_name: kw } } : {}) },
      });
      const videos: WizVideoRow[] = listOf(d, "list").map((v: any) => ({
        video_id: str(v?.video_id), name: str(v?.file_name) || str(v?.video_id),
        poster: httpsOrNull(v?.video_cover_url) ?? httpsOrNull(v?.poster_url), duration: Number(v?.duration) ? Math.round(Number(v.duration)) : null,
        width: Number(v?.width) || null, height: Number(v?.height) || null, created: v?.create_time ? str(v.create_time).slice(0, 16) : null,
      })).filter((v: WizVideoRow) => v.video_id);
      return { videos, has_more: Number(d?.page_info?.total_page ?? 1) > page };
    });
  if (part === "images")
    return cached(`${adv}:wiz:i:${page}`, LIST_TTL_MIN, async () => {
      const d = await ttFetch("/file/image/ad/search/", { token, bigIntSafe: true, query: { advertiser_id: adv, page, page_size: 40 } });
      const images: WizImageRow[] = listOf(d, "list").map((x: any) => ({
        image_id: str(x?.image_id), url: httpsOrNull(x?.image_url), width: Number(x?.width) || null, height: Number(x?.height) || null,
        carousel: x?.is_carousel_usable !== false,
      })).filter((x: WizImageRow) => x.image_id);
      return { images, has_more: Number(d?.page_info?.total_page ?? 1) > page };
    });
  // music (carousel): keyword search, else the account's history.
  return cached(`${adv}:wiz:m:${kw}`, LIST_TTL_MIN, async () => {
    const d = await ttFetch("/file/music/get/", {
      token, bigIntSafe: true,
      query: kw
        ? { advertiser_id: adv, music_scene: "CAROUSEL_ADS", search_type: "SEARCH_BY_KEYWORD", filtering: { keyword: kw }, page: 1, page_size: 50 }
        : { advertiser_id: adv, music_scene: "CAROUSEL_ADS", search_type: "SEARCH_BY_HISTORY", page: 1, page_size: 50 },
    });
    const music: WizMusicRow[] = listOf(d, "musics", "music_list", "list").map((m: any) => ({
      music_id: str(m?.music_id), name: str(m?.name ?? m?.title ?? m?.file_name) || str(m?.music_id), author: m?.author ? str(m.author) : null,
      duration: Number(m?.duration) || null, cover: httpsOrNull(m?.cover_url),
    })).filter((m: WizMusicRow) => m.music_id);
    return { music };
  });
}

/* ── Value (the wizard's form) ──────────────────────────────────── */

const pick = <T extends string>(v: unknown, list: readonly { key: T }[], dflt: T): T => (list.some((x) => x.key === v) ? (v as T) : dflt);
const strs = (v: unknown, max: number, rx = ID_RX) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x).trim()).filter((x) => rx.test(x)))].slice(0, max) : []);
const numOrNull = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);
const cleanName = (v: unknown) => str(v).trim().replace(/\s+/g, " ");

function checkName(n: string, what: string, required: boolean) {
  if (!n) { if (required) throw new Error(`${what} tidak boleh kosong.`); return; }
  if (n.length > NAME_MAX) throw new Error(`${what} terlalu panjang (maksimum ${NAME_MAX} aksara).`);
  if (EMOJI.test(n)) throw new Error(`${what} tidak boleh mengandungi emoji.`);
}

export function cleanWiz(v: any): WizValue {
  const adv = str(v?.advertiser_id).trim();
  if (!ADV_RX.test(adv)) throw new Error("Pilih akaun iklan.");
  const ad_type: AdType = v?.ad_type === "SMART_PLUS" ? "SMART_PLUS" : "MANUAL";
  const objective = (Object.keys(OBJ) as ObjKey[]).includes(v?.objective) ? (v.objective as ObjKey) : "SALES_WEB";
  const o = OBJ[objective];
  if (o.blocked) throw new Error(o.blocked);
  if (ad_type === "SMART_PLUS" && !o.smart) throw new Error("Objektif ini tiada dalam Smart+ — pilih Manual.");
  if (ad_type === "MANUAL" && !o.manual) throw new Error("Objektif ini tidak boleh dicipta sebagai iklan Manual.");

  const c = v?.campaign ?? {};
  const campaign: WizValue["campaign"] = {
    name: cleanName(c.name), enable: c.enable !== false, cbo: c.cbo === true,
    budget_mode: pick<CampBudgetMode>(c.budget_mode, CAMP_BUDGET_MODES, "BUDGET_MODE_DAY"), budget: numOrNull(c.budget),
    special_industries: strs(c.special_industries, 3, /^(HOUSING|EMPLOYMENT|CREDIT)$/),
    sp_strategy: c.sp_strategy === "ADGROUP" ? "ADGROUP" : "CAMPAIGN",
    sp_budget_mode: pick(c.sp_budget_mode, SP_BUDGET_MODES, "BUDGET_MODE_DYNAMIC_DAILY_BUDGET"),
  };
  checkName(campaign.name, "Nama kempen", true);

  const g = v?.adgroup ?? {};
  const landings = LANDINGS[objective];
  const landing = landings.some((l) => l.key === g.landing) ? g.landing : landings[0].key;
  const goals = goalOptions(objective, landing, ad_type);
  const goal = goals.some((x) => x.goal === g.goal) ? str(g.goal) : goals[0].goal;
  const ages = strs(g.ages, 6, /^AGE_\d+_\d+$/).filter((a) => AGE_GROUPS.some((x) => x.key === a));
  const pmin = numOrNull(g.price_min), pmax = numOrNull(g.price_max);
  const hours = typeof g.hours === "string" && /^[01]{336}$/.test(g.hours) ? g.hours : ALL_HOURS;
  const adgroup: WizValue["adgroup"] = {
    name: cleanName(g.name), enable: g.enable !== false,
    landing, goal, pixel_id: str(g.pixel_id).trim(), event: str(g.event).trim(), app_id: str(g.app_id).trim(), app_platform: str(g.app_platform).toUpperCase(),
    bid: g.bid === "MANUAL" ? "MANUAL" : "AUTO", bid_price: numOrNull(g.bid_price),
    deep_bid: g.deep_bid === "VO_MIN_ROAS" ? "VO_MIN_ROAS" : "VO_HIGHEST_VALUE", roas_bid: numOrNull(g.roas_bid),
    pacing: g.pacing === "PACING_MODE_FAST" ? "PACING_MODE_FAST" : "PACING_MODE_SMOOTH",
    placement: g.placement === "AUTO" ? "AUTO" : "MANUAL",
    placements: strs(g.placements, 3, /^PLACEMENT_[A-Z_]+$/).filter((p) => PLACEMENTS.some((x) => x.key === p)),
    locations: strs(g.locations, 50, /^\d{3,12}$/), languages: strs(g.languages, 30, /^[A-Za-z-]{2,12}$/),
    gender: pick(g.gender, GENDERS, "GENDER_UNLIMITED"), ages: ages.length ? ages : DEFAULT_AGES,
    spending_power: g.spending_power === "HIGH" ? "HIGH" : "ALL",
    os: OSES.some((x) => x.key === g.os) ? str(g.os) : "", network: strs(g.network, 5, /^[A-Z0-9]{2,5}$/).filter((n) => NETWORKS.some((x) => x.key === n)),
    price_min: pmin != null && PRICE_MIN.includes(pmin) ? pmin : null,
    price_max: pmax != null && (PRICE_MAX.includes(pmax) || pmax === PRICE_TOP) ? pmax : null,
    aud_include: strs(g.aud_include, 50), aud_exclude: strs(g.aud_exclude, 50), interests: strs(g.interests, 100, /^\d{3,20}$/),
    auto_targeting: g.auto_targeting !== false,
    frequency: numOrNull(g.frequency), frequency_days: numOrNull(g.frequency_days),
    budget_mode: (["BUDGET_MODE_DAY", "BUDGET_MODE_TOTAL", "BUDGET_MODE_DYNAMIC_DAILY_BUDGET"] as AgBudgetMode[]).includes(g.budget_mode) ? g.budget_mode : "BUDGET_MODE_DAY",
    budget: numOrNull(g.budget),
    schedule: g.schedule === "SCHEDULE_START_END" ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW",
    tz: WIZ_TIMEZONES.some((x) => x.key === g.tz) ? str(g.tz) : "",
    start: LOCAL_RX.test(str(g.start)) ? str(g.start) : "", end: LOCAL_RX.test(str(g.end)) ? str(g.end) : "",
    dayparting: g.dayparting === true, hours,
    click_window: ["OFF", "ONE_DAY", "SEVEN_DAYS", "FOURTEEN_DAYS", "TWENTY_EIGHT_DAYS"].includes(g.click_window) ? g.click_window : "",
    view_window: ["OFF", "ONE_DAY", "SEVEN_DAYS"].includes(g.view_window) ? g.view_window : "",
    comments: g.comments !== false, download: g.download !== false, share: g.share !== false,
    search: g.search !== false,
  };
  checkName(adgroup.name, "Nama ad group", true);

  const k = v?.creative ?? {};
  const mode = k.mode === "ACO" && ad_type === "MANUAL" ? "ACO" : "STANDARD";
  const idModes: IdentityMode[] = mode === "ACO" ? ["CUSTOMIZED_USER", "TT_USER", "AUTH_CODE"] : ["BC_AUTH_TT", "TT_USER", "AUTH_CODE"];
  const identity_mode: IdentityMode = idModes.includes(k.identity_mode) ? k.identity_mode : idModes[mode === "ACO" ? 1 : 0];
  const posts: WizPost[] = (Array.isArray(k.posts) ? k.posts : []).map((p: any) => ({ item_id: str(p?.item_id).trim(), text: str(p?.text).slice(0, 160), poster: httpsOrNull(p?.poster) }))
    .filter((p: WizPost) => ID_RX.test(p.item_id)).slice(0, LIMITS.posts);
  const videos: WizVideo[] = (Array.isArray(k.videos) ? k.videos : []).map((p: any) => ({ video_id: str(p?.video_id).trim(), name: str(p?.name).slice(0, 200), poster: httpsOrNull(p?.poster) }))
    .filter((p: WizVideo) => ID_RX.test(p.video_id)).slice(0, LIMITS.videos);
  const carousels: WizCarousel[] = (Array.isArray(k.carousels) ? k.carousels : []).slice(0, LIMITS.carousels).map((cr: any) => ({
    images: (Array.isArray(cr?.images) ? cr.images : []).map((i: any) => ({ image_id: str(i?.image_id).trim(), url: httpsOrNull(i?.url) }))
      .filter((i: { image_id: string }) => ID_RX.test(i.image_id)).slice(0, LIMITS.carouselImages),
    music_id: ID_RX.test(str(cr?.music_id)) ? str(cr.music_id) : null, music_name: cr?.music_name ? str(cr.music_name).slice(0, 120) : null,
  }));
  // Spark post IDs: a bad line is an error, never silently dropped (the summary must equal the request).
  if (identity_mode === "AUTH_CODE" && Array.isArray(k.auth_items)) {
    const raw = k.auth_items.map((x: unknown) => str(x).trim()).filter(Boolean);
    const bad = raw.filter((x: string) => !/^\d{10,25}$/.test(x));
    if (bad.length) throw new Error(`ID siaran mesti nombor sahaja: ${bad.slice(0, 5).join(", ")}`);
    if (new Set(raw).size > LIMITS.posts) throw new Error(`Maksimum ${LIMITS.posts} siaran.`);
  }
  const creative: WizValue["creative"] = {
    mode, identity_mode, identity_id: str(k.identity_id).trim(), identity_bc_id: k.identity_bc_id ? str(k.identity_bc_id).trim() : null,
    identity_name: str(k.identity_name).slice(0, 80),
    posts: identity_mode === "AUTH_CODE" || identity_mode === "CUSTOMIZED_USER" ? [] : posts,
    auth_items: identity_mode === "AUTH_CODE" ? strs(k.auth_items, LIMITS.posts, /^\d{10,25}$/) : [],
    videos: identity_mode === "AUTH_CODE" ? [] : videos, also_post: k.also_post === true,
    carousels: mode === "ACO" || identity_mode === "AUTH_CODE" ? [] : carousels,
    ad_name: cleanName(k.ad_name),
    texts: (Array.isArray(k.texts) ? k.texts : []).map((x: unknown) => str(x).trim().replace(/\s+/g, " ")).filter(Boolean).slice(0, mode === "ACO" || ad_type === "SMART_PLUS" ? LIMITS.acoTexts : 1),
    dynamic_cta: ad_type === "SMART_PLUS" ? true : k.dynamic_cta === true,
    ctas: strs(k.ctas, LIMITS.acoCtas, /^[A-Z_]{3,30}$/).filter((x) => WIZ_CTAS.some((w) => w.key === x)).slice(0, mode === "ACO" ? LIMITS.acoCtas : 1),
    landing_url: str(k.landing_url).trim(), display_name: str(k.display_name).trim(), page_id: str(k.page_id).trim(),
  };
  checkName(creative.ad_name, "Nama iklan", false);
  for (const t of creative.texts) {
    if (EMOJI.test(t)) throw new Error("Teks iklan tidak boleh mengandungi emoji.");
    if (ttLen(t) > LIMITS.adText) throw new Error(`Teks iklan melebihi ${LIMITS.adText} aksara (aksara CJK dikira 2).`);
  }
  if (!displayNameOk(creative.display_name)) throw new Error("Nama paparan: 1–40 aksara Inggeris atau 1–20 aksara CJK.");
  const rid = {
    campaign: RID_RX.test(str(v?.rid?.campaign)) ? str(v.rid.campaign) : newRequestId(),
    adgroup: RID_RX.test(str(v?.rid?.adgroup)) ? str(v.rid.adgroup) : newRequestId(),
  };
  return { advertiser_id: adv, ad_type, objective, campaign, adgroup, creative, cleanup: v?.cleanup !== false, rid };
}

/* ── Planning ───────────────────────────────────────────────────── */

export type WizStepPlan = { step: string; kind: "campaign" | "adgroup" | "cta" | "cover" | "ad"; name: string; path: string; body: Record<string, unknown>; note?: string };
export type WizPlan = {
  value: WizValue; objectName: string; currency: string; tz: string; source: "demo" | "tiktok";
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[]; steps: WizStepPlan[];
  /** Budget the access rules check (ad group daily budget, or the campaign's under CBO); lifetime = no daily cap. */
  access: { budget: number | null; lifetime: boolean };
};

export const isCbo = (v: WizValue) => (v.ad_type === "SMART_PLUS" ? v.campaign.sp_strategy === "CAMPAIGN" : v.campaign.cbo);
const pushVideos = (v: WizValue) => v.creative.videos;
const SPARK: IdentityMode[] = ["TT_USER", "BC_AUTH_TT", "AUTH_CODE"];

function identityFields(v: WizValue): Record<string, unknown> {
  const k = v.creative;
  return { identity_type: k.identity_mode, identity_id: k.identity_id, ...(k.identity_mode === "BC_AUTH_TT" ? { identity_authorized_bc_id: k.identity_bc_id } : {}) };
}

/** What the ad sends people to (URL / Instant Page / form / app / profile) + its CTA. */
function destination(v: WizValue, opts: { carousel?: boolean } = {}): Record<string, unknown> {
  const k = v.creative, g = v.adgroup;
  const out: Record<string, unknown> = {};
  if (g.landing === "PROFILE") {
    if (g.goal === "PAGE_VISIT") out.tiktok_page_category = "PROFILE_PAGE";
    return out;
  }
  if (g.landing === "WEBSITE") out.landing_page_url = k.landing_url;
  if (g.landing === "INSTANT_PAGE" || g.landing === "INSTANT_FORM") out.page_id = k.page_id;
  if (k.dynamic_cta && !opts.carousel) out.call_to_action_id = NEW_CTA;
  else out.call_to_action = k.ctas[0] ?? (g.landing === "APP" ? "DOWNLOAD_NOW" : g.landing === "INSTANT_FORM" ? "SIGN_UP" : "LEARN_MORE");
  return out;
}

/** The manual creatives, one ad each (posts → videos → carousels), in the order the person chose them. */
function manualCreatives(v: WizValue): Record<string, unknown>[] {
  const k = v.creative;
  const id = identityFields(v);
  const dark = k.also_post ? "OFF" : "ON";
  const text = k.texts[0] ?? "";
  const list: Record<string, unknown>[] = [];
  for (const p of k.posts) list.push({ ad_format: "SINGLE_VIDEO", ...id, tiktok_item_id: p.item_id, ...destination(v) });
  for (const item of k.auth_items) list.push({ ad_format: "SINGLE_VIDEO", ...id, tiktok_item_id: item, ...destination(v) });
  for (const vd of k.videos)
    list.push({ ad_format: "SINGLE_VIDEO", ...id, video_id: vd.video_id, image_ids: [coverRef(vd.video_id)], ad_text: text, dark_post_status: dark, ...destination(v) });
  for (const cr of k.carousels)
    list.push({ ad_format: "CAROUSEL_ADS", ...id, image_ids: cr.images.map((i) => i.image_id), music_id: cr.music_id, ad_text: text, dark_post_status: dark, ...destination(v, { carousel: true }) });
  const base = k.ad_name || v.campaign.name;
  return list.map((c, i) => ({
    ad_name: (list.length > 1 ? `${base} #${i + 1}` : base).slice(0, NAME_MAX),
    ...c,
    ...(k.display_name ? { display_name: k.display_name } : {}),
    operation_status: "ENABLE",
  }));
}

function campaignStep(v: WizValue): WizStepPlan {
  const c = v.campaign;
  const o = OBJ[v.objective];
  if (v.ad_type === "SMART_PLUS") {
    const cbo = c.sp_strategy === "CAMPAIGN";
    return {
      step: "campaign", kind: "campaign", name: c.name, path: "/smart_plus/campaign/create/",
      body: {
        advertiser_id: v.advertiser_id, campaign_name: c.name, ...o.smart, request_id: v.rid.campaign,
        budget_optimize_on: cbo, budget_mode: cbo ? c.sp_budget_mode : "BUDGET_MODE_INFINITE", ...(cbo ? { budget: c.budget } : {}),
        ...(c.special_industries.length ? { special_industries: c.special_industries } : {}), operation_status: "DISABLE",
      },
    };
  }
  const mode = c.cbo && c.budget_mode === "BUDGET_MODE_DAY" && manualDynamicOk(v.objective) ? "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" : c.budget_mode;
  return {
    step: "campaign", kind: "campaign", name: c.name, path: "/campaign/create/",
    body: {
      advertiser_id: v.advertiser_id, campaign_name: c.name, ...o.manual,
      ...(c.cbo ? { budget_optimize_on: true } : {}), budget_mode: mode, ...(mode !== "BUDGET_MODE_INFINITE" ? { budget: c.budget } : {}),
      ...(c.special_industries.length ? { special_industries: c.special_industries } : {}),
      operation_status: "DISABLE", request_id: v.rid.campaign,
    },
  };
}

function promotion(v: WizValue): Record<string, unknown> {
  const g = v.adgroup;
  switch (v.objective) {
    case "SALES_WEB": case "WEB_CONV": case "TRAFFIC":
      return { promotion_type: "WEBSITE", ...(g.landing === "INSTANT_PAGE" ? { promotion_website_type: "TIKTOK_NATIVE_PAGE" } : {}) };
    case "LEAD":
      return { promotion_type: "LEAD_GENERATION", promotion_target_type: g.landing === "INSTANT_FORM" ? "INSTANT_PAGE" : "EXTERNAL_WEBSITE" };
    case "APP":
      return { promotion_type: g.app_platform === "IOS" ? "APP_IOS" : "APP_ANDROID", app_id: g.app_id };
    default:
      return {};
  }
}

/** Reach frequency cap: 1–1000 times every 1–30 days; empty = TikTok's default 3 / 7. */
export function freqOf(g: WizValue["adgroup"]): { times: number; days: number } {
  const t = Number(g.frequency), d = Number(g.frequency_days);
  return {
    times: Number.isInteger(t) && t >= 1 && t <= 1000 ? t : 3,
    days: Number.isInteger(d) && d >= 1 && d <= 30 ? d : 7,
  };
}

function adgroupStep(v: WizValue, tz: string): WizStepPlan {
  const g = v.adgroup;
  const smart = v.ad_type === "SMART_PLUS";
  const cbo = isCbo(v);
  const goal = goalOptions(v.objective, g.landing, v.ad_type).find((x) => x.goal === g.goal)!;
  const start = g.start ? localToDate(g.start, g.tz || tz) : new Date();
  const startUtc = utcString(start.getTime() < Date.now() ? new Date() : start);
  const endUtc = g.schedule === "SCHEDULE_START_END" && g.end ? utcString(localToDate(g.end, g.tz || tz)) : null;
  const tiktokOnly = g.landing === "INSTANT_FORM" || g.landing === "PROFILE" || (smart && (g.landing === "WEBSITE" || g.landing === "INSTANT_PAGE"));
  const placement = g.placement === "AUTO" && !tiktokOnly
    ? { placement_type: "PLACEMENT_TYPE_AUTOMATIC" }
    : { placement_type: "PLACEMENT_TYPE_NORMAL", placements: tiktokOnly ? ["PLACEMENT_TIKTOK"] : g.placements };
  // Value optimization: no cost bid (BID_TYPE_NO_BID, so pacing stays Standard); the strategy is deep_bid_type — Highest
  // Value, or Minimum ROAS with its target in roas_bid. vbo_window is left to TikTok's default (Day 7); other windows are
  // allowlist-only.
  const value = goal.goal === "VALUE";
  const bid = value
    ? { bid_type: "BID_TYPE_NO_BID", deep_bid_type: g.deep_bid, ...(g.deep_bid === "VO_MIN_ROAS" ? { roas_bid: g.roas_bid } : {}) }
    : g.bid === "MANUAL"
      ? { bid_type: "BID_TYPE_CUSTOM", ...(goal.billing === "OCPM" ? { conversion_bid_price: g.bid_price } : { bid_price: g.bid_price }) }
      : { bid_type: "BID_TYPE_NO_BID" };
  const pixel = goal.pixel ? { pixel_id: g.pixel_id, optimization_event: g.event } : {};
  const os = v.objective === "APP" ? [g.app_platform === "IOS" ? "IOS" : "ANDROID"] : g.os ? [g.os] : [];
  const price = g.price_min != null || g.price_max != null ? [g.price_min ?? 0, g.price_max ?? PRICE_TOP] : null;
  const audience: Record<string, unknown> = {
    location_ids: g.locations,
    ...(g.languages.length ? { languages: g.languages } : {}),
    ...(os.length ? { operating_systems: os } : {}),
    ...(g.aud_exclude.length ? { excluded_audience_ids: g.aud_exclude } : {}),
  };
  const detail: Record<string, unknown> = {
    age_groups: g.ages, gender: g.gender,
    ...(g.spending_power === "HIGH" ? { spending_power: "HIGH" } : {}),
    ...(g.network.length ? { network_types: g.network } : {}),
    ...(price ? { device_price_ranges: price } : {}),
    ...(g.aud_include.length ? { audience_ids: g.aud_include } : {}),
    ...(g.interests.length ? { interest_category_ids: g.interests } : {}),
  };
  const attribution = g.click_window && g.view_window ? { click_attribution_window: g.click_window, view_attribution_window: g.view_window } : {};
  const dayparting = g.dayparting && g.hours !== ALL_HOURS && /1/.test(g.hours) ? { dayparting: g.hours } : {};
  const budget = cbo ? {} : { budget_mode: g.budget_mode, budget: g.budget };
  const schedule = { schedule_type: g.schedule, schedule_start_time: startUtc, ...(endUtc ? { schedule_end_time: endUtc } : {}) };
  const controls = { comment_disabled: !g.comments, share_disabled: !g.share, video_download_disabled: !g.download };
  // Reach: frequency cap (TikTok default 3 every 7 days). Video views: CPV shown as CPV (as Run Iklan Video Views).
  const freq = goal.goal === "REACH" ? { frequency: freqOf(g).times, frequency_schedule: freqOf(g).days } : {};
  const cpv = goal.billing === "CPV" ? { bid_display_mode: "CPV" } : {};
  const common = {
    advertiser_id: v.advertiser_id, campaign_id: NEW_CAMPAIGN, adgroup_name: g.name, request_id: v.rid.adgroup,
    ...promotion(v), ...placement, optimization_goal: goal.goal, billing_event: goal.billing, ...cpv, ...freq, ...bid, ...pixel,
    ...budget, ...schedule, ...dayparting, ...attribution, ...controls, operation_status: g.enable ? "ENABLE" : "DISABLE",
  };
  if (smart) {
    return {
      step: "adgroup", kind: "adgroup", name: g.name, path: "/smart_plus/adgroup/create/",
      body: {
        ...common,
        targeting_optimization_mode: g.auto_targeting ? "AUTOMATIC" : "MANUAL",
        targeting_spec: g.auto_targeting ? audience : { ...audience, ...detail },
      },
    };
  }
  return {
    step: "adgroup", kind: "adgroup", name: g.name, path: "/adgroup/create/",
    body: {
      ...common, ...audience, ...detail,
      ...(searchOk(v) || (tiktokOnly && SEARCH_OBJ.includes(v.objective)) ? { search_result_enabled: g.search !== false } : {}),
      ...(g.bid === "AUTO" || cbo || value ? { pacing: "PACING_MODE_SMOOTH" } : { pacing: g.pacing }),
      ...(v.creative.mode === "ACO" ? { creative_material_mode: "SMART_CREATIVE" } : {}),
    },
  };
}

function ctaStep(v: WizValue): WizStepPlan {
  return {
    step: "cta", kind: "cta", name: "Dynamic CTA", path: "/creative/portfolio/create/",
    body: { advertiser_id: v.advertiser_id, creative_portfolio_type: "CTA", portfolio_content: "(CTA cadangan TikTok dari /creative/cta/recommend/ — dibaca semasa langkah ini dijalankan)" },
    note: "CTA dinamik: TikTok mencadangkan butang, kemudian ia disimpan sebagai portfolio CTA untuk iklan ini.",
  };
}

function coverStep(v: WizValue, vd: WizVideo): WizStepPlan {
  return {
    step: `cover:${vd.video_id}`, kind: "cover", name: `Kulit video ${vd.name || vd.video_id}`.slice(0, 200), path: "/file/image/ad/upload/",
    body: { advertiser_id: v.advertiser_id, upload_type: "UPLOAD_BY_URL", image_url: "(URL kulit video dari /file/video/ad/info/ — dibaca semasa langkah ini dijalankan)", file_name: `cover_${vd.video_id}` },
    note: "Kulit video (gambar pertama) dimuat naik sebagai imej iklan — TikTok mewajibkan satu kulit untuk setiap video.",
  };
}

function adSteps(v: WizValue): WizStepPlan[] {
  const k = v.creative;
  if (v.ad_type === "SMART_PLUS") {
    const id = identityFields(v);
    const creative_list: Record<string, unknown>[] = [
      ...k.posts.map((p) => ({ creative_info: { ad_format: "SINGLE_VIDEO", tiktok_item_id: p.item_id, ...id } })),
      ...k.auth_items.map((item) => ({ creative_info: { ad_format: "SINGLE_VIDEO", tiktok_item_id: item, ...id } })),
      ...k.videos.map((vd) => ({ creative_info: { ad_format: "SINGLE_VIDEO", video_info: { video_id: vd.video_id, file_name: vd.name || vd.video_id }, image_info: [{ web_uri: coverRef(vd.video_id) }], ...id } })),
      ...k.carousels.map((cr) => ({ creative_info: { ad_format: "CAROUSEL_ADS", image_info: cr.images.map((i) => ({ web_uri: i.image_id })), music_info: { music_id: cr.music_id }, ...id } })),
    ];
    const g = v.adgroup;
    const name = (k.ad_name || v.campaign.name).slice(0, NAME_MAX);
    return [{
      step: "ad:1", kind: "ad", name, path: "/smart_plus/ad/create/",
      body: {
        advertiser_id: v.advertiser_id, adgroup_id: NEW_ADGROUP, ad_name: name, creative_list,
        ...(k.texts.length ? { ad_text_list: k.texts.map((t) => ({ ad_text: t })) } : {}),
        ...(g.landing === "WEBSITE" ? { landing_page_url_list: [{ landing_page_url: k.landing_url }] } : {}),
        ...(g.landing === "INSTANT_PAGE" || g.landing === "INSTANT_FORM" ? { page_list: [{ page_id: k.page_id }] } : {}),
        ad_configuration: { call_to_action_id: NEW_CTA, dark_post_status: k.also_post ? "OFF" : "ON" },
        operation_status: "ENABLE",
      },
    }];
  }
  if (k.mode === "ACO") {
    const id = identityFields(v);
    const media = [
      ...k.posts.map((p) => ({ media_info: { tiktok_item_id: p.item_id, ...id } })),
      ...k.auth_items.map((item) => ({ media_info: { tiktok_item_id: item, ...id } })),
      ...k.videos.map((vd) => ({ media_info: { video_info: { video_id: vd.video_id, file_name: vd.name || vd.video_id }, image_info: [{ web_uri: coverRef(vd.video_id) }] } })),
    ];
    const g = v.adgroup;
    const name = (k.ad_name || v.campaign.name).slice(0, NAME_MAX);
    return [{
      step: "aco", kind: "ad", name, path: "/ad/aco/create/",
      body: {
        advertiser_id: v.advertiser_id, adgroup_id: NEW_ADGROUP, media_info_list: media,
        title_list: k.texts.map((t) => ({ title: t })),
        ...(k.dynamic_cta ? {} : { call_to_action_list: (k.ctas.length ? k.ctas : ["LEARN_MORE"]).map((x) => ({ call_to_action: x })) }),
        ...(g.landing === "WEBSITE" ? { landing_page_urls: [{ landing_page_url: k.landing_url }] } : {}),
        ...(g.landing === "INSTANT_PAGE" || g.landing === "INSTANT_FORM" ? { page_list: [{ page_id: k.page_id }] } : {}),
        ...(k.display_name ? { display_name_list: [{ landing_page_name: k.display_name }] } : {}),
        common_material: {
          ad_name: name, is_smart_creative: true, ...id,
          ...(k.dynamic_cta ? { call_to_action_id: NEW_CTA } : {}),
        },
      },
      note: "Smart Creative: TikTok menggabungkan aset, teks dan CTA ini menjadi iklan yang dioptimumkan.",
    }];
  }
  const creatives = manualCreatives(v);
  const out: WizStepPlan[] = [];
  for (let i = 0; i < creatives.length; i += LIMITS.adsPerCall) {
    const part = creatives.slice(i, i + LIMITS.adsPerCall);
    const n = out.length + 1;
    out.push({
      step: `ad:${n}`, kind: "ad",
      name: part.length > 1 ? `${part[0].ad_name} … ${part[part.length - 1].ad_name}`.slice(0, 300) : String(part[0].ad_name),
      path: "/ad/create/", body: { advertiser_id: v.advertiser_id, adgroup_id: NEW_ADGROUP, creatives: part },
    });
  }
  return out;
}

/** Everything a person could get wrong, in the order of the wizard. Throws the first problem (BM). */
/**
 * Batch Create: what the task links / shares / creates in this account before the copy runs (WP-07) — not in the
 * account yet, so the checks below accept them. identities holds the placeholder (IDCOPY_<source identity>).
 */
export type WizPending = { pixels?: string[]; audiences?: string[]; identities?: string[] };

function validate(v: WizValue, ctx: WizContext | null, cur: string, pending: WizPending = {}) {
  const c = v.campaign, g = v.adgroup, k = v.creative;
  const smart = v.ad_type === "SMART_PLUS";
  const cbo = isCbo(v);
  // Campaign budget
  if (smart) {
    if (cbo && !(c.budget != null && c.budget > 0)) throw new Error("Masukkan bajet kempen.");
  } else {
    if (c.cbo && c.budget_mode === "BUDGET_MODE_INFINITE") throw new Error("Tiada Had tidak boleh digunakan dengan CBO — pilih Bajet Harian atau Sepanjang Hayat.");
    if (c.budget_mode !== "BUDGET_MODE_INFINITE" && !(c.budget != null && c.budget > 0)) throw new Error("Masukkan bajet kempen.");
  }
  if (c.budget != null && c.budget > 10_000_000) throw new Error("Bajet terlalu besar.");
  // Conversion
  const goal = goalOptions(v.objective, g.landing, v.ad_type).find((x) => x.goal === g.goal);
  if (!goal) throw new Error("Pilih matlamat pengoptimuman.");
  if (goal.pixel) {
    if (!g.pixel_id) throw new Error("Pilih Pixel. Tiada Pixel? Cipta satu di TikTok Ads Manager dahulu.");
    if (ctx && !ctx.pixels.some((p) => p.pixel_id === g.pixel_id) && !pending.pixels?.includes(g.pixel_id)) throw new Error("Pixel ini tiada dalam akaun iklan ini.");
    // The Pixel's own events (from /pixel/list/); when TikTok lists none (custom-code Pixels), the fallback list —
    // TikTok itself refuses an event the Pixel never received (40002). A Pixel linked during the task is checked by TikTok.
    const px = ctx?.pixels.find((p) => p.pixel_id === g.pixel_id);
    if (!g.event || (px && !pixelEvents(px.events).includes(g.event))) throw new Error("Pilih acara penukaran.");
  }
  if (v.objective === "APP") {
    if (!g.app_id) throw new Error("Pilih aplikasi.");
    if (ctx && !ctx.apps.some((a) => a.app_id === g.app_id)) throw new Error("Aplikasi ini tiada dalam akaun iklan ini.");
  }
  // Bidding
  if (goal.goal === "VALUE") {
    if (g.deep_bid === "VO_MIN_ROAS") {
      if (!(g.roas_bid != null && g.roas_bid >= ROAS_MIN && g.roas_bid <= ROAS_MAX)) throw new Error("Masukkan sasaran ROAS antara 0.01 dan 1000.");
      const budgetErr = minRoasBudgetError(v);
      if (budgetErr) throw new Error(budgetErr);
    }
  } else if (g.bid === "MANUAL") {
    if (!(g.bid_price != null && g.bid_price > 0)) throw new Error("Masukkan bida (Manual Bid).");
    const cap = cbo ? c.budget : g.budget;
    if (cap != null && g.bid_price >= cap) throw new Error("Bida mesti kurang daripada bajet.");
  }
  // Placement
  if (g.placement === "MANUAL" && !g.placements.length) throw new Error("Pilih sekurang-kurangnya satu penempatan.");
  if (g.placement === "MANUAL" && !g.placements.includes("PLACEMENT_TIKTOK") && !TIKTOK_OPTIONAL.includes(v.objective))
    throw new Error("Objektif ini mesti termasuk penempatan TikTok.");
  if (g.placement === "MANUAL" && !g.placements.includes("PLACEMENT_TIKTOK") && SPARK.includes(k.identity_mode))
    throw new Error("Iklan Spark hanya ditayang di TikTok — tandakan penempatan TikTok.");
  // Region & audience
  if (!g.locations.length) throw new Error("Pilih sekurang-kurangnya satu wilayah.");
  if (g.price_min != null && g.price_max != null && g.price_max !== PRICE_TOP && g.price_max <= g.price_min)
    throw new Error("Harga peranti maksimum mesti lebih tinggi daripada minimum.");
  const overlap = g.aud_include.filter((a) => g.aud_exclude.includes(a));
  if (overlap.length) throw new Error("Audiens yang sama tidak boleh disertakan dan dikecualikan serentak.");
  if (ctx) {
    const known = new Set([...ctx.audiences.map((a) => a.id), ...(pending.audiences ?? [])]);
    if ([...g.aud_include, ...g.aud_exclude].some((a) => !known.has(a))) throw new Error("Audiens ini tiada dalam akaun iklan ini.");
  }
  // Ad group budget & schedule
  if (!cbo) {
    if (!(g.budget != null && g.budget > 0)) throw new Error("Masukkan bajet ad group.");
    if (smart && g.budget_mode === "BUDGET_MODE_DAY") throw new Error("Smart+: pilih Bajet Harian Dinamik atau Sepanjang Hayat untuk ad group.");
  }
  const lifetime = cbo ? (smart ? c.sp_budget_mode : c.budget_mode) === "BUDGET_MODE_TOTAL" : g.budget_mode === "BUDGET_MODE_TOTAL";
  if (lifetime && g.schedule !== "SCHEDULE_START_END") throw new Error("Bajet sepanjang hayat perlukan tarikh mula & tamat (Set Start & End Date).");
  if (smart && g.schedule === "SCHEDULE_FROM_NOW" && lifetime) throw new Error("Smart+: Penghantaran berterusan hanya dengan Bajet Harian Dinamik.");
  if (g.schedule === "SCHEDULE_START_END") {
    if (!g.end) throw new Error("Pilih tarikh tamat.");
    const tz = g.tz || ctx?.tz || "Asia/Kuala_Lumpur";
    const s = g.start ? localToDate(g.start, tz).getTime() : Date.now();
    const e = localToDate(g.end, tz).getTime();
    if (!(e > Math.max(s, Date.now()) + 3600_000)) throw new Error("Masa tamat mesti sekurang-kurangnya 1 jam selepas masa mula.");
  }
  if (g.dayparting && !/1/.test(g.hours)) throw new Error("Day Parting: pilih sekurang-kurangnya satu slot masa.");
  if (!cbo && g.budget != null) {
    const low = g.budget_mode === "BUDGET_MODE_TOTAL"
      ? lifetimeBudgetError(cur, g.budget, scheduleDays(g.start ? g.start.replace("T", " ") + ":00" : utcString(new Date()), g.end ? g.end.replace("T", " ") + ":00" : null))
      : dailyBudgetError(cur, g.budget);
    if (low) throw new Error(low);
  }
  // Creative
  if (!k.identity_id) throw new Error("Pilih identiti penerbitan.");
  if (ctx && !pending.identities?.includes(k.identity_id)) {
    const ident = ctx.identities.find((i) => i.identity_id === k.identity_id && i.identity_type === k.identity_mode);
    if (!ident) throw new Error("Identiti ini tiada dalam akaun iklan ini.");
    if (k.identity_mode === "BC_AUTH_TT" && ident.bc_id !== k.identity_bc_id) throw new Error("Identiti Business Center tiada ID Business Center.");
    if ((k.posts.length || k.auth_items.length) && !ident.can_pull) throw new Error("Akaun TikTok ini tidak membenarkan siarannya digunakan untuk iklan.");
    if ((k.videos.length || k.carousels.length) && !ident.can_push) throw new Error("Akaun TikTok ini tidak membenarkan video baharu ditolak sebagai iklan.");
  }
  if (k.identity_mode === "CUSTOMIZED_USER" && (g.placement === "AUTO" || g.placements.includes("PLACEMENT_TIKTOK")))
    throw new Error("Identiti tersuai tidak lagi diterima TikTok untuk penempatan TikTok/Automatik — pilih Pangle sahaja, atau guna akaun TikTok (Spark Ads).");
  const total = k.posts.length + k.auth_items.length + k.videos.length + k.carousels.length;
  if (!total) throw new Error(k.identity_mode === "AUTH_CODE" ? "Masukkan sekurang-kurangnya satu ID siaran." : "Pilih sekurang-kurangnya satu siaran TikTok, video atau karusel.");
  if (smart && total > LIMITS.smartCreatives) throw new Error(`Smart+: maksimum ${LIMITS.smartCreatives} kreatif dalam satu iklan.`);
  if (k.mode === "ACO") {
    if (total > LIMITS.acoAssets) throw new Error(`Smart Creative: maksimum ${LIMITS.acoAssets} video/siaran.`);
    if (!k.texts.length) throw new Error("Smart Creative: tulis 1–5 baris teks iklan.");
  }
  for (const cr of k.carousels) {
    if (!cr.images.length) throw new Error("Tambah sekurang-kurangnya satu imej");
    if (!cr.music_id) throw new Error("Tiada muzik dipilih (wajib)");
  }
  if ((k.videos.length || k.carousels.length) && !k.texts.length) throw new Error("Teks iklan wajib untuk video dan karusel.");
  if (smart && !k.posts.length && !k.auth_items.length && !k.texts.length) throw new Error("Smart+: tulis sekurang-kurangnya satu teks iklan.");
  if (g.goal === "REACH") {
    if (g.frequency != null && !(Number.isInteger(g.frequency) && g.frequency >= 1 && g.frequency <= 1000))
      throw new Error("Had kekerapan mesti 1–1000 kali.");
    if (g.frequency_days != null && !(Number.isInteger(g.frequency_days) && g.frequency_days >= 1 && g.frequency_days <= 30))
      throw new Error("Tempoh had kekerapan mesti 1–30 hari.");
  }
  if (g.landing === "WEBSITE" && !URL_RX.test(k.landing_url)) throw new Error("Masukkan URL laman web penuh (bermula dengan https://).");
  if (g.landing === "INSTANT_PAGE" || g.landing === "INSTANT_FORM") {
    if (!k.page_id) throw new Error(g.landing === "INSTANT_PAGE" ? "Pilih Instant Page." : "Pilih Instant Form.");
    const kind = g.landing === "INSTANT_PAGE" ? "INSTANT_PAGE" : "INSTANT_FORM";
    if (ctx && !ctx.pages.some((p) => p.page_id === k.page_id && p.kind === kind)) throw new Error("Halaman ini tiada dalam akaun iklan ini.");
  }
  if (g.landing !== "PROFILE" && !k.dynamic_cta && !k.ctas.length) throw new Error("Pilih CTA (atau hidupkan Dynamic CTA).");
}

async function nameTaken(token: string, v: WizValue): Promise<boolean> {
  const name = v.campaign.name;
  const path = v.ad_type === "SMART_PLUS" ? "/smart_plus/campaign/get/" : "/campaign/get/";
  const d = await ttFetch(path, { token, bigIntSafe: true, query: { advertiser_id: v.advertiser_id, filtering: { campaign_name: name }, page_size: 50 } }).catch(() => null);
  return listOf(d, "list").some((x: any) => str(x?.campaign_name) === name && str(x?.operation_status) !== "DELETE" && str(x?.secondary_status) !== "CAMPAIGN_STATUS_DELETE");
}

/**
 * Every request of one create, in order. `check` (preview / commit) also checks the choices against the account
 * (identity, pixel, page, app, audiences) and that the campaign name is free. The task re-plans each step without them.
 */
export async function planWizard(bid: number, raw: any, opts: { check?: boolean; pending?: WizPending } = {}): Promise<WizPlan> {
  // TikTok retires legacy Manual Sales / App / Lead on 1 Jan 2027 — checked first (preview, commit and every task step).
  const rawObj = OBJ[raw?.objective as ObjKey] ?? OBJ.SALES_WEB;
  const sunset = raw?.ad_type !== "SMART_PLUS" && rawObj.sunset ? await manualSunset(bid, !!(await getConn(bid))?.demo) : null;
  if (sunset?.passed) throw new Error(SUNSET_CREATE_MSG);
  const v = cleanWiz(raw);
  const { conn, demo, acc } = await ownAccount(bid, v.advertiser_id);
  const cur = acc.currency || "MYR";
  if (!demo && !conn.access_token_enc) throw new Error(NO_CONN);
  const ctx = opts.check ? await wizardContext(bid, v.advertiser_id) : null;
  if (opts.check && ctx?.errors.length && !ctx.identities.length) throw new Error(ctx.errors[0]);
  validate(v, ctx, cur, opts.pending);
  if (opts.check && v.adgroup.goal === "VALUE") {
    const vbo = await vboCheck(bid, v.advertiser_id, { pixel_id: v.adgroup.pixel_id, event: v.adgroup.event, smart: v.ad_type === "SMART_PLUS", cbo: isCbo(v) });
    if (!vbo.eligible) throw new Error(vbo.reason ?? VBO_NO_DATA);
    if (!vbo.strategies.includes(v.adgroup.deep_bid)) throw new Error("Strategi bida ini tidak tersedia untuk Pixel ini — pilih strategi lain.");
  }
  const tz = ctx?.tz ?? (await accountTz(bid, v.advertiser_id));
  if (opts.check && !demo) {
    const token = await liveToken(bid);
    if (await withTtContext(bid, "ui", 15_000, () => nameTaken(token, v)))
      throw new Error("Nama kempen ini sudah digunakan dalam akaun iklan ini — pilih nama lain.");
  }
  const o = OBJ[v.objective];
  const smart = v.ad_type === "SMART_PLUS";
  const steps: WizStepPlan[] = [campaignStep(v), adgroupStep(v, tz)];
  const usesCta = v.creative.dynamic_cta && v.adgroup.landing !== "PROFILE"
    && (smart || v.creative.mode === "ACO" || v.creative.posts.length + v.creative.auth_items.length + v.creative.videos.length > 0);
  if (usesCta) steps.push(ctaStep(v));
  for (const vd of pushVideos(v)) steps.push(coverStep(v, vd));
  steps.push(...adSteps(v));

  const warnings: string[] = [
    "Kempen dicipta dalam keadaan dihentikan sementara dahulu, kemudian ad group dan iklan di bawahnya. Jika mana-mana langkah gagal, rantai berhenti dan kempen kekal dihentikan sementara — tiada belanja.",
  ];
  if (sunset)
    warnings.push(`TikTok berhenti menerima kempen Manual (legacy) untuk objektif Jualan, Aplikasi dan Prospek mulai 1 Jan 2027 (${sunset.days} hari lagi) — selepas tarikh itu gunakan Smart+.`);
  if (v.cleanup) warnings.push("Jika ad group atau iklan gagal, kempen baharu ini dipadam secara automatik (mod sebenar sahaja).");
  if (v.campaign.enable) warnings.push("Kempen dihidupkan sebaik semua langkah berjaya; iklan mula berbelanja selepas TikTok meluluskannya.");
  else warnings.push("Kempen kekal dihentikan sementara selepas dicipta — hidupkan di senarai Kempen bila sedia.");
  if (!v.adgroup.enable) warnings.push("Ad group dicipta dalam keadaan dihentikan sementara.");
  warnings.push("TikTok boleh belanja sehingga 125% bajet harian pada hari tertentu, tetapi purata = bajet harian dan maks 7× seminggu.");
  warnings.push("TikTok menyemak setiap iklan baharu (biasanya dalam 24 jam) sebelum ia ditayang.");
  if (v.creative.carousels.length && v.creative.dynamic_cta && !smart) warnings.push("Karusel tidak menyokong CTA dinamik — karusel guna CTA tetap.");
  if (pushVideos(v).length) warnings.push(v.creative.also_post
    ? "Video baharu juga disiarkan ke profil TikTok (boleh dapat trafik organik)."
    : "Video baharu ditayang sebagai iklan sahaja — tidak muncul di profil TikTok.");
  if ((v.adgroup.click_window && !v.adgroup.view_window) || (!v.adgroup.click_window && v.adgroup.view_window))
    warnings.push("Tetingkap atribusi hanya berkesan bila kedua-dua klik dan tontonan ditetapkan — tetapan lalai akaun digunakan.");
  if (v.adgroup.landing === "INSTANT_PAGE") warnings.push("Instant Page: matlamat Klik (tanpa Pixel).");
  if (v.creative.posts.length + v.creative.auth_items.length) warnings.push("Iklan Spark: siaran TikTok dipromosi seperti sedia ada, dengan kapsyen siaran itu.");

  const cbo = isCbo(v);
  const accessBudget = cbo ? v.campaign.budget : v.adgroup.budget;
  const lifetime = cbo ? (smart ? v.campaign.sp_budget_mode : v.campaign.budget_mode) === "BUDGET_MODE_TOTAL" : v.adgroup.budget_mode === "BUDGET_MODE_TOTAL";
  const ads = steps.filter((s) => s.kind === "ad");
  const after: Record<string, unknown> = {
    campaign_name: v.campaign.name, ad_type: smart ? "Smart+" : "Manual", objective: o.label,
    budget: accessBudget, budget_mode: cbo ? (smart ? v.campaign.sp_budget_mode : v.campaign.budget_mode) : v.adgroup.budget_mode,
    adgroup_name: v.adgroup.name, goal: v.adgroup.goal, regions: v.adgroup.locations.length,
    identities: [v.creative.identity_name || v.creative.identity_id],
    ads: smart || v.creative.mode === "ACO" ? 1 : ads.reduce((n, s) => n + ((s.body.creatives as unknown[])?.length ?? 0), 0),
    status_after: v.campaign.enable ? "ENABLE" : "DISABLE",
  };
  return {
    value: v, objectName: v.campaign.name, currency: cur, tz, source: demo ? "demo" : "tiktok",
    before: {}, after, warnings, steps, access: { budget: accessBudget, lifetime },
  };
}

/* ── One step, as it runs ───────────────────────────────────────── */

export type WizChain = {
  campaign_id: string | null; adgroup_id: string | null; ad_id: string | null; cta_id: string | null; covers: Record<string, string>; rehearsal: boolean;
  /** Batch Create: videos / images / custom identities this task copied into the account (placeholder VCOPY_ / ICOPY_ / IDCOPY_<id> → new ID). */
  assets?: Record<string, string>;
};

const swapIds = (x: unknown, ids: WizChain): unknown => {
  if (typeof x === "string") {
    if (x === NEW_CAMPAIGN) return ids.campaign_id || x;
    if (x === NEW_ADGROUP) return ids.adgroup_id || x;
    if (x === NEW_CTA) return ids.cta_id || x;
    if (x.startsWith("COVER_")) return ids.covers[x.slice(6)] || x;
    if (x.startsWith("VCOPY_") || x.startsWith("ICOPY_") || x.startsWith("IDCOPY_")) return ids.assets?.[x] || x;
    return x;
  }
  if (Array.isArray(x)) return x.map((y) => swapIds(y, ids));
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, swapIds(y, ids)]));
  return x;
};

/** Find {asset_content, asset_ids} anywhere in TikTok's CTA recommendation. */
function findCta(d: any, depth = 0): { asset_content: string; asset_ids: string[] } | null {
  if (!d || typeof d !== "object" || depth > 5) return null;
  if (typeof d.asset_content === "string" && Array.isArray(d.asset_ids) && d.asset_ids.length)
    return { asset_content: d.asset_content, asset_ids: d.asset_ids.map((x: unknown) => str(x)) };
  for (const val of Array.isArray(d) ? d : Object.values(d)) {
    const hit = findCta(val, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * The request of one step with the IDs the steps before it returned (placeholders in a rehearsal).
 * live: the CTA and cover steps read TikTok first (the recommendation / the video's cover URL).
 */
export async function wizStepRequest(bid: number, plan: WizPlan, step: string, ids: WizChain, live: boolean): Promise<WizStepPlan> {
  const s = plan.steps.find((x) => x.step === step);
  if (!s) throw new Error("Langkah ini tiada lagi dalam pelan — mulakan semula dari Cipta Iklan.");
  const body = swapIds(JSON.parse(JSON.stringify(s.body)), ids) as Record<string, unknown>;
  if (!live || (s.kind !== "cta" && s.kind !== "cover")) return { ...s, body };
  const v = plan.value;
  const token = await liveToken(bid);
  if (s.kind === "cta") {
    const obj = v.ad_type === "SMART_PLUS" ? OBJ[v.objective].smart!.objective_type : OBJ[v.objective].manual!.objective_type;
    const promo = promotion(v).promotion_type;
    const d = await withTtContext(bid, "ui", 15_000, () => ttFetch("/creative/cta/recommend/", {
      token, bigIntSafe: true,
      query: {
        advertiser_id: v.advertiser_id, new_version: true, objective_type: obj, ...(promo ? { promotion_type: promo } : {}),
        placements: ["PLACEMENT_TIKTOK"], optimization_goal: v.adgroup.goal,
        ...(v.creative.texts.length ? { ad_texts: v.creative.texts.slice(0, 5) } : {}),
        ...(v.adgroup.landing === "WEBSITE" ? { landing_page_url: v.creative.landing_url } : {}),
      },
    }));
    const hit = findCta(d);
    if (!hit) throw new Error("TikTok tidak memulangkan cadangan CTA dinamik — matikan Dynamic CTA dan pilih CTA tetap.");
    return { ...s, body: { advertiser_id: v.advertiser_id, creative_portfolio_type: "CTA", portfolio_content: [hit] } };
  }
  const ref = step.slice("cover:".length);
  const vid = ref.startsWith("VCOPY_") ? ids.assets?.[ref] ?? "" : ref;
  if (!vid) throw new Error("Video ini belum disalin ke akaun iklan ini — langkah salinan video perlu berjaya dahulu.");
  const d = await withTtContext(bid, "ui", 15_000, () => ttFetch("/file/video/ad/info/", { token, bigIntSafe: true, query: { advertiser_id: v.advertiser_id, video_ids: [vid] } }));
  const url = httpsOrNull(listOf(d, "list")[0]?.video_cover_url);
  if (!url) throw new Error("Kulit video ini tidak dapat dibaca dari TikTok — cuba semula sebentar lagi.");
  return { ...s, body: { advertiser_id: v.advertiser_id, upload_type: "UPLOAD_BY_URL", image_url: url, file_name: `cover_${vid}_${Date.now()}` } };
}

/** The new object's ID in TikTok's answer to a step. */
export function wizNewId(step: string, data: any): string | null {
  const v = step === "campaign" ? data?.campaign_id
    : step === "adgroup" ? data?.adgroup_id
    : step === "cta" ? data?.creative_portfolio_id
    : step.startsWith("cover:") ? data?.image_id ?? data?.web_uri
    : (Array.isArray(data?.ad_ids) ? data.ad_ids[0] : null) ?? data?.smart_plus_ad_id ?? data?.ad_id ?? data?.creatives?.[0]?.ad_id;
  return v != null && str(v) ? str(v) : null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Live only: re-read what the step made. Always returns the new ID (the next step needs it). */
export async function verifyWizStep(token: string, plan: WizPlan, step: string, data: any, ids: WizChain): Promise<unknown> {
  const v = plan.value;
  const adv = v.advertiser_id;
  const smart = v.ad_type === "SMART_PLUS";
  if (step === "aco") {
    // /ad/aco/create/ answers with the request; the ads appear under the ad group a moment later.
    for (let i = 0; i < 2; i++) {
      const d = await ttFetch("/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [ids.adgroup_id] }, page_size: 20 } }).catch(() => null);
      const ads = listOf(d, "list").filter((x: any) => str(x?.operation_status) !== "DELETE");
      if (ads.length) return { id: str(ads[0].ad_id), ad_ids: ads.map((x: any) => str(x.ad_id)), name: str(ads[0].ad_name) || null, is_aco: ads[0].is_aco ?? null };
      await sleep(2500);
    }
    return { id: `aco:${ids.adgroup_id}`, note: "TikTok menerima Smart Creative; iklan akan muncul di bawah ad group sebentar lagi." };
  }
  const id = wizNewId(step, data);
  if (!id) return { error: "TikTok tidak memulangkan ID objek baharu." };
  if (step === "cta" || step.startsWith("cover:")) return { id };
  try {
    if (step === "campaign") {
      if (smart) {
        const d = await ttFetch("/smart_plus/campaign/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [id] }, page_size: 1 } });
        const x = listOf(d, "list")[0];
        return { id, campaign_id: id, name: x ? str(x.campaign_name) : null, operation_status: x ? str(x.operation_status) : null };
      }
      const c = await readManual(token, adv, id);
      return { id, campaign_id: id, name: c?.name ?? null, operation_status: c?.status ?? null, objective: c?.objective ?? null };
    }
    if (step === "adgroup") {
      if (smart) {
        const d = await ttFetch("/smart_plus/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [id] }, page_size: 1 } });
        const x = listOf(d, "list")[0];
        return { id, adgroup_id: id, name: x ? str(x.adgroup_name) : null, operation_status: x ? str(x.operation_status) : null };
      }
      const x = await readAdgroupRaw(token, adv, id);
      return { id, adgroup_id: id, name: x ? str(x.adgroup_name) : null, operation_status: x ? str(x.operation_status) : null, secondary_status: x?.secondary_status ?? null };
    }
    if (smart) {
      const d = await ttFetch("/smart_plus/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { smart_plus_ad_ids: [id] }, page_size: 1 } });
      const x = listOf(d, "list")[0];
      return { id, ad_id: id, name: x ? str(x.ad_name) : null, operation_status: x ? str(x.operation_status) : null };
    }
    const ad_ids = Array.isArray(data?.ad_ids) ? data.ad_ids.map((x: unknown) => str(x)) : [id];
    const x = await readAdRaw(token, adv, id);
    return { id, ad_id: id, ad_ids, name: x ? str(x.ad_name) : null, operation_status: x ? str(x.operation_status) : null, secondary_status: x?.secondary_status ?? null };
  } catch (e: any) {
    return { id, error: String(e?.message || e).slice(0, 200) };
  }
}

/**
 * Retry safety (live, attempt 2+): the step may already have succeeded at TikTok although its answer was lost.
 * Returns the existing object's ID so it is not made twice (campaign: same name; ad group: any in the campaign;
 * ads: every ad name of this call already in the ad group / any ad for ACO and Smart+).
 */
export async function existingWizObject(bid: number, plan: WizPlan, step: string, ids: WizChain): Promise<string | null> {
  const conn = await getConn(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return null;
  if (step === "cta" || step.startsWith("cover:")) return null;
  const token = decryptToken(conn.access_token_enc);
  const v = plan.value;
  const adv = v.advertiser_id;
  const smart = v.ad_type === "SMART_PLUS";
  return withTtContext(bid, "ui", 15_000, async () => {
    if (step === "campaign") {
      const path = smart ? "/smart_plus/campaign/get/" : "/campaign/get/";
      const d = await ttFetch(path, { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_name: v.campaign.name }, page_size: 50 } });
      const hit = listOf(d, "list").find((x: any) => str(x?.campaign_name) === v.campaign.name && str(x?.operation_status) !== "DELETE");
      return hit ? str(hit.campaign_id) : null;
    }
    if (step === "adgroup" && ids.campaign_id) {
      const d = smart
        ? await ttFetch("/smart_plus/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [ids.campaign_id] }, page_size: 10 } })
        : await ttFetch("/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [ids.campaign_id] }, page_size: 10 } });
      const hit = listOf(d, "list").find((x: any) => str(x?.operation_status) !== "DELETE");
      return hit ? str(hit.adgroup_id) : null;
    }
    if (ids.adgroup_id) {
      const d = smart
        ? await ttFetch("/smart_plus/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [ids.adgroup_id] }, page_size: 100 } })
        : await ttFetch("/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [ids.adgroup_id] }, page_size: 100 } });
      const ads = listOf(d, "list").filter((x: any) => str(x?.operation_status) !== "DELETE");
      if (smart || step === "aco") return ads.length ? str(ads[0].smart_plus_ad_id ?? ads[0].ad_id) : null;
      const s = plan.steps.find((x) => x.step === step);
      const want = ((s?.body.creatives as any[]) ?? []).map((c) => str(c.ad_name));
      const have = new Map(ads.map((x: any) => [str(x.ad_name), str(x.ad_id)]));
      return want.length && want.every((n) => have.has(n)) ? have.get(want[0]) ?? null : null;
    }
    return null;
  }).catch(() => null);
}

/** Delete a half-built campaign (cleanup after a failed step). */
export function cleanupRequest(plan: WizPlan, campaignId: string) {
  const smart = plan.value.ad_type === "SMART_PLUS";
  return {
    path: smart ? "/smart_plus/campaign/status/update/" : "/campaign/status/update/",
    body: { advertiser_id: plan.value.advertiser_id, campaign_ids: [campaignId], operation_status: "DELETE" },
  };
}

/** "Hidupkan selepas dicipta": the last request, sent once every step succeeded (the task's start_new item). */
export function startRequest(plan: WizPlan) {
  const smart = plan.value.ad_type === "SMART_PLUS";
  return {
    step: "start_new", kind: "campaign" as const, name: "Hidupkan kempen",
    path: smart ? "/smart_plus/campaign/status/update/" : "/campaign/status/update/",
    body: { advertiser_id: plan.value.advertiser_id, campaign_ids: [NEW_CAMPAIGN], operation_status: "ENABLE" },
  };
}

/** What each step makes (shown on the task's item). */
export function wizStepAfter(plan: WizPlan, step: string): Record<string, unknown> {
  const v = plan.value;
  if (step === "campaign") return { campaign_name: v.campaign.name, ad_type: v.ad_type === "SMART_PLUS" ? "Smart+" : "Manual", objective: OBJ[v.objective].label, status_after: "DISABLE" };
  if (step === "adgroup")
    return {
      adgroup_name: v.adgroup.name, goal: v.adgroup.goal,
      ...(isCbo(v) ? { budget_by: "campaign" } : { budget: v.adgroup.budget, budget_mode: v.adgroup.budget_mode }),
      ...(v.adgroup.goal === "VALUE" ? { deep_bid_type: v.adgroup.deep_bid, ...(v.adgroup.deep_bid === "VO_MIN_ROAS" ? { roas_target: v.adgroup.roas_bid } : {}) } : {}),
      regions: v.adgroup.locations.length,
    };
  if (step === "cta") return { cta: "Dynamic CTA" };
  if (step.startsWith("cover:")) return { video_id: step.slice(6) };
  if (step === "cleanup") return { operation_status: "DELETE" };
  const s = plan.steps.find((x) => x.step === step);
  const n = Array.isArray(s?.body.creatives) ? (s!.body.creatives as unknown[]).length : 1;
  return { ads: n, identities: [v.creative.identity_name || v.creative.identity_id] };
}

export const wizStepObjectType = (step: string) =>
  step === "campaign" || step === "cleanup" ? "campaign" : step === "adgroup" ? "adgroup" : step === "cta" || step.startsWith("cover:") ? "asset" : "ad";
