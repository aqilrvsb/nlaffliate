/**
 * IKLAN → Ads → Create Ad (key ads-create): every option list, default and limit of AdRate's wizard (capture A2),
 * mapped to TikTok Business API v1.3 values. No imports, no server code — the page and lib/adsWizard.ts share it.
 *
 * Labels are the BM i18n keys (EN = AdRate's wording, lib/i18n/en-iklan.ts).
 */

export type AdType = "MANUAL" | "SMART_PLUS";
export type ObjKey = "SALES_WEB" | "WEB_CONV" | "LEAD" | "COMMUNITY" | "TRAFFIC" | "VIDEO_VIEWS" | "REACH" | "APP" | "GROWTH_MAX";

/**
 * Objective cards (AdRate order).
 *   manual  = the /campaign/create/ fields;  smart = the /smart_plus/campaign/create/ fields (null = not in Smart+).
 *   sunset  = TikTok stops creating this objective as a Manual (legacy) campaign on 1 Jan 2027 — use Smart+.
 *   aco     = Smart Creative (ACO, /ad/aco/create/) is allowed for this objective (Manual).
 *   blocked = shown but cannot be created here (why).
 */
export const OBJECTIVES: {
  key: ObjKey; label: string; hint: string; icon: "globe" | "form" | "users" | "phone" | "clapper";
  manual: Record<string, string> | null; smart: Record<string, string> | null; sunset: boolean; aco: boolean; blocked: string | null;
}[] = [
  {
    key: "SALES_WEB", label: "Jualan — Laman web", hint: "Pacu penukaran jualan di laman web anda", icon: "globe",
    manual: { objective_type: "WEB_CONVERSIONS", virtual_objective_type: "SALES", sales_destination: "WEBSITE" },
    smart: { objective_type: "WEB_CONVERSIONS", sales_destination: "WEBSITE" }, sunset: true, aco: true, blocked: null,
  },
  {
    key: "WEB_CONV", label: "Penukaran laman web", hint: "Pacu penukaran di laman web anda atau TikTok Instant Page", icon: "globe",
    manual: { objective_type: "WEB_CONVERSIONS" }, smart: { objective_type: "WEB_CONVERSIONS", sales_destination: "WEBSITE" },
    sunset: true, aco: true, blocked: null,
  },
  {
    key: "LEAD", label: "Penjanaan Prospek", hint: "Kumpul maklumat hubungan bakal pelanggan", icon: "form",
    manual: { objective_type: "LEAD_GENERATION" }, smart: { objective_type: "LEAD_GENERATION" }, sunset: true, aco: true, blocked: null,
  },
  {
    key: "COMMUNITY", label: "Interaksi Komuniti", hint: "Tambah pengikut TikTok atau lawatan profil", icon: "users",
    manual: { objective_type: "ENGAGEMENT" }, smart: null, sunset: false, aco: false, blocked: null,
  },
  {
    key: "TRAFFIC", label: "Trafik", hint: "Tambah lawatan ke laman web atau aplikasi anda", icon: "globe",
    manual: { objective_type: "TRAFFIC" }, smart: null, sunset: false, aco: true, blocked: null,
  },
  // Top of funnel (views, reach): Manual only (no Smart+ objective), ads stay inside TikTok — no URL, no CTA,
  // as the proven Run Iklan Video Views (lib/adsTtamCreate.ts).
  {
    key: "VIDEO_VIEWS", label: "Tontonan Video", hint: "Dapatkan lebih ramai tontonan video (6 atau 15 saat)", icon: "clapper",
    manual: { objective_type: "VIDEO_VIEWS" }, smart: null, sunset: false, aco: false, blocked: null,
  },
  {
    key: "REACH", label: "Capaian", hint: "Tunjukkan iklan kepada seramai mungkin orang, dengan had kekerapan", icon: "users",
    manual: { objective_type: "REACH" }, smart: null, sunset: false, aco: false, blocked: null,
  },
  {
    key: "APP", label: "Promosi Aplikasi", hint: "Dapatkan lebih banyak pemasangan aplikasi atau bawa pengguna sedia ada kembali", icon: "phone",
    manual: { objective_type: "APP_PROMOTION", app_promotion_type: "APP_INSTALL" },
    smart: { objective_type: "APP_PROMOTION", app_promotion_type: "APP_INSTALL" }, sunset: true, aco: true, blocked: null,
  },
  {
    key: "GROWTH_MAX", label: "TikTok Growth Max", hint: "Promosi siri berbayar di TikTok dan tingkatkan hasil dalam aplikasi", icon: "clapper",
    manual: null, smart: null, sunset: false, aco: false,
    blocked: "TikTok Growth Max perlukan Siri TikTok / Mini Game berdaftar (Minis) dalam akaun iklan — belum disokong di sini.",
  },
];
export const OBJ = Object.fromEntries(OBJECTIVES.map((o) => [o.key, o])) as Record<ObjKey, (typeof OBJECTIVES)[number]>;
/** TikTok's cut-off for legacy Manual Sales / App / Lead campaigns (API and Ads Manager). */
export const MANUAL_SUNSET = "2027-01-01";

/* ── Step 2: campaign ─────────────────────────────────────────── */

export const NAME_MAX = 512;
export type CampBudgetMode = "BUDGET_MODE_DAY" | "BUDGET_MODE_TOTAL" | "BUDGET_MODE_INFINITE";
export const CAMP_BUDGET_MODES: { key: CampBudgetMode; label: string }[] = [
  { key: "BUDGET_MODE_DAY", label: "Bajet Harian" },
  { key: "BUDGET_MODE_TOTAL", label: "Bajet Sepanjang Hayat" },
  { key: "BUDGET_MODE_INFINITE", label: "Tiada Had" },
];
/** Smart+: campaign budget (CBO) or per ad group; Dynamic Daily or Lifetime. */
export type SpBudgetStrategy = "CAMPAIGN" | "ADGROUP";
export type SpBudgetMode = "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" | "BUDGET_MODE_TOTAL";
export const SP_BUDGET_MODES: { key: SpBudgetMode; label: string }[] = [
  { key: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", label: "Bajet Harian Dinamik" },
  { key: "BUDGET_MODE_TOTAL", label: "Bajet Sepanjang Hayat" },
];
export const SPECIAL_INDUSTRIES: { key: string; label: string }[] = [
  { key: "HOUSING", label: "Perumahan" },
  { key: "EMPLOYMENT", label: "Pekerjaan" },
  { key: "CREDIT", label: "Kredit" },
];

/* ── Step 3: ad group ─────────────────────────────────────────── */

/** Where the ad sends people (the ad group's "Landing Type"). */
export type Landing = "WEBSITE" | "INSTANT_PAGE" | "INSTANT_FORM" | "PROFILE" | "APP";
export const LANDINGS: Record<ObjKey, { key: Landing; label: string; hint: string }[]> = {
  SALES_WEB: [
    { key: "WEBSITE", label: "Laman web", hint: "Optimumkan penukaran laman web dengan Pixel; iklan boleh guna URL atau Instant Page" },
    { key: "INSTANT_PAGE", label: "TikTok Instant Page", hint: "Optimumkan klik butang Instant Page tanpa Pixel akaun" },
  ],
  WEB_CONV: [
    { key: "WEBSITE", label: "Laman web", hint: "Optimumkan penukaran laman web dengan Pixel; iklan boleh guna URL atau Instant Page" },
    { key: "INSTANT_PAGE", label: "TikTok Instant Page", hint: "Optimumkan klik butang Instant Page tanpa Pixel akaun" },
  ],
  LEAD: [
    { key: "INSTANT_FORM", label: "Instant Form", hint: "Borang segera dalam TikTok — tiada laman web diperlukan" },
    { key: "WEBSITE", label: "Borang laman web", hint: "Borang di laman web anda, dijejak dengan Pixel" },
  ],
  COMMUNITY: [{ key: "PROFILE", label: "Profil TikTok", hint: "Bawa orang ke profil TikTok anda" }],
  TRAFFIC: [
    { key: "WEBSITE", label: "Laman web", hint: "Hantar orang ke URL laman web anda" },
    { key: "INSTANT_PAGE", label: "TikTok Instant Page", hint: "Halaman pantas dalam TikTok" },
  ],
  VIDEO_VIEWS: [{ key: "PROFILE", label: "Dalam TikTok", hint: "Iklan ditonton dalam TikTok — tiada laman web atau butang CTA" }],
  REACH: [{ key: "PROFILE", label: "Dalam TikTok", hint: "Iklan dipaparkan dalam TikTok — tiada laman web atau butang CTA" }],
  APP: [{ key: "APP", label: "Aplikasi", hint: "Pemasangan aplikasi daripada kedai aplikasi" }],
  GROWTH_MAX: [],
};

/** Optimization goal options: [goal, billing_event, label, needs a Pixel]. */
export type GoalOpt = { goal: string; billing: "OCPM" | "CPC" | "CPM" | "CPV"; label: string; pixel: boolean };
/**
 * Value optimization (WP-22): Sales-Website only, and only when TikTok says the Pixel + event qualifies (/tool/vbo_status/ —
 * the page hides the option until then, and preview / commit check it again).
 */
export const VALUE_GOAL: GoalOpt = { goal: "VALUE", billing: "OCPM", label: "Nilai (ROAS)", pixel: true };
export function goalOptions(obj: ObjKey, landing: Landing, adType: AdType): GoalOpt[] {
  const conv: GoalOpt = { goal: "CONVERT", billing: "OCPM", label: "Penukaran", pixel: true };
  if (obj === "SALES_WEB")
    return landing === "WEBSITE" ? [conv, VALUE_GOAL] : [{ goal: "CLICK", billing: "CPC", label: "Klik", pixel: false }];
  if (obj === "WEB_CONV")
    return landing === "WEBSITE" ? [conv] : [{ goal: "CLICK", billing: "CPC", label: "Klik", pixel: false }];
  if (obj === "LEAD")
    return landing === "INSTANT_FORM" ? [{ goal: "LEAD_GENERATION", billing: "OCPM", label: "Prospek", pixel: false }] : [conv];
  if (obj === "COMMUNITY")
    return [
      { goal: "FOLLOWERS", billing: "OCPM", label: "Pengikut", pixel: false },
      { goal: "PAGE_VISIT", billing: "CPC", label: "Lawatan profil", pixel: false },
    ];
  if (obj === "TRAFFIC")
    return landing === "WEBSITE"
      ? [
          { goal: "CLICK", billing: "CPC", label: "Klik", pixel: false },
          { goal: "TRAFFIC_LANDING_PAGE_VIEW", billing: "OCPM", label: "Paparan laman pendaratan", pixel: false },
        ]
      : [{ goal: "CLICK", billing: "CPC", label: "Klik", pixel: false }];
  if (obj === "VIDEO_VIEWS")
    return [
      { goal: "ENGAGED_VIEW", billing: "CPV", label: "Tontonan 6 saat", pixel: false },
      { goal: "ENGAGED_VIEW_FIFTEEN", billing: "CPV", label: "Tontonan 15 saat", pixel: false },
    ];
  if (obj === "REACH") return [{ goal: "REACH", billing: "CPM", label: "Capaian", pixel: false }];
  if (obj === "APP")
    return adType === "SMART_PLUS"
      ? [{ goal: "INSTALL", billing: "OCPM", label: "Pemasangan", pixel: false }]
      : [
          { goal: "INSTALL", billing: "OCPM", label: "Pemasangan", pixel: false },
          { goal: "CLICK", billing: "CPC", label: "Klik", pixel: false },
        ];
  return [];
}

/**
 * Shown when TikTok's /pixel/list/ returns no events for the chosen Pixel. Custom-code Pixels often come back with
 * events: [] even when Events Manager shows them Ready (129 "AITHI Pixel", 22 Dec 2026: BUTTON accepted), so the
 * form does not block: it offers PIXEL_FALLBACK_EVENTS with this warning, and TikTok has the last word (40002).
 */
export const PIXEL_NO_EVENTS = "Kami tidak dapat sahkan acara Pixel ini. Pilih acara yang Pixel anda pernah terima (Events Manager: Ready for campaign); jika belum, TikTok akan menolak ad group.";

/** optimization_event values offered when a Pixel's event list is empty (pixel-event names like CLICK_BUTTON are not valid here). */
export const PIXEL_FALLBACK_EVENTS = ["SHOPPING", "ON_WEB_CART", "ON_WEB_DETAIL", "BUTTON", "FORM", "ON_WEB_ORDER", "ON_WEB_REGISTER", "INITIATE_ORDER"];

/** Events a Pixel can be optimised for: its own (from /pixel/list/) when TikTok lists any, else the fallback list. */
export const pixelEvents = (events: string[] | null | undefined): string[] => (events?.length ? events : PIXEL_FALLBACK_EVENTS);

/**
 * Labels for conversion events (value = optimization_event). Only labels: the events offered are the chosen Pixel's
 * own (from /pixel/list/), or PIXEL_FALLBACK_EVENTS when TikTok lists none.
 */
export const CONVERSION_EVENTS: { key: string; label: string }[] = [
  { key: "SHOPPING", label: "Shopping Complete" },
  { key: "COMPLETE_PAYMENT", label: "Complete Payment" },
  { key: "ADD_TO_CART", label: "Add to Cart" },
  { key: "ON_WEB_CART", label: "Add to Cart (Web)" },
  { key: "INITIATE_CHECKOUT", label: "Initiate Checkout" },
  { key: "VIEW_CONTENT", label: "View Content" },
  { key: "ON_WEB_DETAIL", label: "View Content (Web)" },
  { key: "BUTTON", label: "Button Click" },
  { key: "FORM", label: "Form Submit" },
  { key: "ON_WEB_ORDER", label: "Place Order (Web)" },
  { key: "ON_WEB_REGISTER", label: "Register" },
  { key: "INITIATE_ORDER", label: "Initiate Order" },
];

export type BidStrategy = "AUTO" | "MANUAL";
/** Value optimization bid strategies (deep_bid_type). Highest Value needs no target; Minimum ROAS needs roas_bid. */
export type ValueStrategy = "VO_HIGHEST_VALUE" | "VO_MIN_ROAS";
export const VALUE_STRATEGIES: { key: ValueStrategy; label: string }[] = [
  { key: "VO_HIGHEST_VALUE", label: "Nilai Tertinggi" },
  { key: "VO_MIN_ROAS", label: "ROAS Minimum" },
];
export const ROAS_MIN = 0.01, ROAS_MAX = 1000;
/** TikTok's answer for one Pixel + event (+ Smart+/Manual, CBO). reason: why not (BM, shown as is). */
export type VboCheck = { eligible: boolean; strategies: ValueStrategy[]; reason: string | null };
/** Purchase events that report a value (Value optimization optimizes these). */
export const PURCHASE_EVENTS = ["SHOPPING", "COMPLETE_PAYMENT"];

/** Manual CBO "Bajet Harian" goes to TikTok as Dynamic Daily for these objectives (campaign create). */
export const manualDynamicOk = (obj: ObjKey) =>
  ["TRAFFIC", "APP_PROMOTION", "WEB_CONVERSIONS", "LEAD_GENERATION"].includes(String(OBJ[obj].manual?.objective_type ?? ""));
/** The budget mode TikTok actually gets for this create — the campaign's with CBO, the ad group's without. */
export function effectiveBudgetMode(v: WizValue): string {
  const smart = v.ad_type === "SMART_PLUS";
  const cbo = smart ? v.campaign.sp_strategy === "CAMPAIGN" : v.campaign.cbo;
  if (!cbo) return v.adgroup.budget_mode;
  if (smart) return v.campaign.sp_budget_mode;
  return v.campaign.budget_mode === "BUDGET_MODE_DAY" && manualDynamicOk(v.objective) ? "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" : v.campaign.budget_mode;
}
/** Minimum ROAS needs a Dynamic Daily budget; on Manual that means CBO with Bajet Harian (the ad group has no dynamic option). */
export function minRoasBudgetError(v: WizValue): string | null {
  if (v.adgroup.goal !== "VALUE" || v.adgroup.deep_bid !== "VO_MIN_ROAS" || effectiveBudgetMode(v) === "BUDGET_MODE_DYNAMIC_DAILY_BUDGET") return null;
  const cbo = v.ad_type === "SMART_PLUS" ? v.campaign.sp_strategy === "CAMPAIGN" : v.campaign.cbo;
  return v.ad_type !== "SMART_PLUS" && !cbo
    ? "Manual: ROAS Minimum perlukan CBO dengan Bajet Harian di langkah Kempen — atau pilih Nilai Tertinggi."
    : "ROAS Minimum perlukan Bajet Harian Dinamik — tukar jenis bajet, atau pilih Nilai Tertinggi.";
}
export type Pacing = "PACING_MODE_SMOOTH" | "PACING_MODE_FAST";
export type PlacementMode = "AUTO" | "MANUAL";
export const PLACEMENTS: { key: string; label: string }[] = [
  { key: "PLACEMENT_TIKTOK", label: "TikTok" },
  { key: "PLACEMENT_PANGLE", label: "Pangle" },
  { key: "PLACEMENT_GLOBAL_APP_BUNDLE", label: "Global App Bundle" },
];
/** Objectives whose manual ad groups take TikTok's Automatic Search Placement (search_result_enabled); it needs the TikTok placement. */
export const SEARCH_OBJ: ObjKey[] = ["SALES_WEB", "WEB_CONV", "TRAFFIC", "LEAD", "APP"];
export const searchOk = (v: Pick<WizValue, "objective" | "ad_type" | "adgroup">) =>
  v.ad_type === "MANUAL" && SEARCH_OBJ.includes(v.objective) && (v.adgroup.placement === "AUTO" || v.adgroup.placements.includes("PLACEMENT_TIKTOK"));
/** AdRate: only Sales (website) and Traffic may drop the TikTok placement. */
export const TIKTOK_OPTIONAL: ObjKey[] = ["SALES_WEB", "TRAFFIC"];

export const GENDERS: { key: string; label: string }[] = [
  { key: "GENDER_UNLIMITED", label: "Semua" },
  { key: "GENDER_MALE", label: "Lelaki" },
  { key: "GENDER_FEMALE", label: "Perempuan" },
];
export const AGE_GROUPS: { key: string; label: string }[] = [
  { key: "AGE_13_17", label: "13-17" },
  { key: "AGE_18_24", label: "18-24" },
  { key: "AGE_25_34", label: "25-34" },
  { key: "AGE_35_44", label: "35-44" },
  { key: "AGE_45_54", label: "45-54" },
  { key: "AGE_55_100", label: "55+" },
];
/** Default: every 18+ group (under-18 excluded by default). */
export const DEFAULT_AGES = ["AGE_18_24", "AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_100"];
export const SPENDING_POWER: { key: "ALL" | "HIGH"; label: string }[] = [
  { key: "ALL", label: "Semua" },
  { key: "HIGH", label: "Kuasa Belanja Tinggi" },
];
export const OSES: { key: string; label: string }[] = [
  { key: "ANDROID", label: "Android" },
  { key: "IOS", label: "iOS" },
];
export const NETWORKS: { key: string; label: string }[] = [
  { key: "WIFI", label: "Wi-Fi" },
  { key: "2G", label: "2G" },
  { key: "3G", label: "3G" },
  { key: "4G", label: "4G" },
  { key: "5G", label: "5G" },
];
/** Device price range: Min "No limit" or $0–$1000 in $50 steps; Max $50–$1000 or "$1000+" (TikTok's 10000). */
export const PRICE_MIN: number[] = Array.from({ length: 21 }, (_, i) => i * 50);
export const PRICE_MAX: number[] = Array.from({ length: 20 }, (_, i) => (i + 1) * 50);
export const PRICE_TOP = 10000;

export type AgBudgetMode = "BUDGET_MODE_DAY" | "BUDGET_MODE_TOTAL" | "BUDGET_MODE_DYNAMIC_DAILY_BUDGET";
export const AG_BUDGET_MODES: { key: AgBudgetMode; label: string }[] = [
  { key: "BUDGET_MODE_DAY", label: "Bajet Harian" },
  { key: "BUDGET_MODE_TOTAL", label: "Bajet Sepanjang Hayat" },
  { key: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", label: "Bajet Harian Dinamik" },
];
export const AG_BUDGET_DEFAULT = 20;

export type ScheduleType = "SCHEDULE_FROM_NOW" | "SCHEDULE_START_END";
/** AdRate's 25 time zones (IANA name, label). */
export const WIZ_TIMEZONES: { key: string; label: string }[] = [
  { key: "Etc/GMT+12", label: "UTC-12" }, { key: "Pacific/Honolulu", label: "UTC-10 Honolulu" }, { key: "America/Anchorage", label: "UTC-9 Anchorage" },
  { key: "America/Los_Angeles", label: "UTC-8 Los Angeles" }, { key: "America/Denver", label: "UTC-7 Denver" }, { key: "America/Chicago", label: "UTC-6 Chicago" },
  { key: "America/New_York", label: "UTC-5 New York" }, { key: "America/Halifax", label: "UTC-4 Halifax" }, { key: "America/Sao_Paulo", label: "UTC-3 São Paulo" },
  { key: "Atlantic/South_Georgia", label: "UTC-2" }, { key: "Atlantic/Azores", label: "UTC-1 Azores" }, { key: "Etc/UTC", label: "UTC+0" },
  { key: "Europe/London", label: "UTC+0 London" }, { key: "Europe/Paris", label: "UTC+1 Paris" }, { key: "Europe/Istanbul", label: "UTC+3 Istanbul" },
  { key: "Asia/Dubai", label: "UTC+4 Dubai" }, { key: "Asia/Karachi", label: "UTC+5 Karachi" }, { key: "Asia/Dhaka", label: "UTC+6 Dhaka" },
  { key: "Asia/Bangkok", label: "UTC+7 Bangkok" }, { key: "Asia/Jakarta", label: "UTC+7 Jakarta" }, { key: "Asia/Kuala_Lumpur", label: "UTC+8 Kuala Lumpur" },
  { key: "Asia/Singapore", label: "UTC+8 Singapore" }, { key: "Asia/Tokyo", label: "UTC+9 Tokyo" }, { key: "Australia/Sydney", label: "UTC+10 Sydney" },
  { key: "Pacific/Auckland", label: "UTC+12 Auckland" },
];

export const CLICK_WINDOWS: { key: string; label: string }[] = [
  { key: "", label: "Guna Lalai" },
  { key: "OFF", label: "Dimatikan" },
  { key: "ONE_DAY", label: "1 hari" },
  { key: "SEVEN_DAYS", label: "7 hari" },
  { key: "FOURTEEN_DAYS", label: "14 hari" },
  { key: "TWENTY_EIGHT_DAYS", label: "28 hari" },
];
export const VIEW_WINDOWS: { key: string; label: string }[] = [
  { key: "", label: "Guna Lalai" },
  { key: "OFF", label: "Dimatikan" },
  { key: "ONE_DAY", label: "1 hari" },
  { key: "SEVEN_DAYS", label: "7 hari" },
];

/** Step 3's left section nav (AdRate order). */
export const AG_SECTIONS: { id: string; label: string }[] = [
  { id: "ag-basics", label: "Asas Ad Group" },
  { id: "ag-conversion", label: "Tetapan Penukaran" },
  { id: "ag-bidding", label: "Strategi Bida" },
  { id: "ag-placement", label: "Tetapan Penempatan" },
  { id: "ag-region", label: "Wilayah Penghantaran" },
  { id: "ag-audience", label: "Sasaran Audiens" },
  { id: "ag-incl", label: "Sertakan & Kecualikan Audiens" },
  { id: "ag-interests", label: "Minat & Tingkah Laku" },
  { id: "ag-budget", label: "Bajet Ad Group" },
  { id: "ag-schedule", label: "Jadual & Waktu Tayangan" },
  { id: "ag-advanced", label: "Tetapan Lanjutan" },
];

/* ── Step 4: creative ─────────────────────────────────────────── */

export type CreateMode = "STANDARD" | "ACO";
export type IdentityMode = "BC_AUTH_TT" | "TT_USER" | "AUTH_CODE" | "CUSTOMIZED_USER";
export const STANDARD_IDENTITY_MODES: { key: IdentityMode; label: string }[] = [
  { key: "BC_AUTH_TT", label: "Pengguna TikTok dibenarkan BC (Spark Ads)" },
  { key: "TT_USER", label: "Akaun perniagaan TikTok (Spark Ads)" },
  { key: "AUTH_CODE", label: "Pengguna kod kebenaran (Spark Ads)" },
];
export const ACO_IDENTITY_MODES: { key: IdentityMode; label: string }[] = [
  { key: "CUSTOMIZED_USER", label: "Identiti tersuai" },
  { key: "TT_USER", label: "Akaun perniagaan TikTok (Spark Ads)" },
  { key: "AUTH_CODE", label: "Pengguna kod kebenaran (Spark Ads)" },
];

/** CTA chips (AdRate order) after "Dynamic CTA". */
export const WIZ_CTAS: { key: string; label: string }[] = [
  { key: "SHOP_NOW", label: "Shop Now" },
  { key: "LEARN_MORE", label: "Learn More" },
  { key: "SIGN_UP", label: "Sign Up" },
  { key: "CONTACT_US", label: "Contact Us" },
  { key: "BOOK_NOW", label: "Book Now" },
  { key: "ORDER_NOW", label: "Order Now" },
  { key: "DOWNLOAD_NOW", label: "Download Now" },
  { key: "APPLY_NOW", label: "Apply Now" },
  { key: "GET_QUOTE", label: "Get Quote" },
  { key: "SUBSCRIBE", label: "Subscribe" },
  { key: "VIEW_NOW", label: "View Now" },
  { key: "WATCH_NOW", label: "Watch Now" },
  { key: "VIEW_PROFILE", label: "View Profile" },
];

export const LIMITS = {
  posts: 50,          // TikTok Posts picker
  videos: 50,         // "Select Videos", up to 50
  carousels: 20,
  carouselImages: 35, // 1–35 images per carousel
  bulkImages: 100,    // Bulk add
  adText: 100,        // CJK counts as 2
  displayNameEn: 40,
  displayNameCjk: 20,
  acoAssets: 30,      // ACO: 1–30 videos + posts
  acoTexts: 5,        // ACO: 1–5 lines
  acoCtas: 3,
  smartCreatives: 50, // Smart+: creatives in one ad
  smartTexts: 5,
  adsPerCall: 20,     // /ad/create/ creatives per request
  imageMaxW: 1242,
  imageMaxH: 2340,
  imageMb: 10,
} as const;

/** TikTok's length: CJK (and other full-width) characters count as 2. */
export function ttLen(s: string): number {
  let n = 0;
  for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return n;
}
const CJK = /[⺀-꓏가-힣豈-﫿]/;
/** Display Name: 1–40 English or 1–20 CJK characters. */
export function displayNameOk(s: string): boolean {
  const v = s.trim();
  if (!v) return true;
  return CJK.test(v) ? [...v].length <= LIMITS.displayNameCjk : [...v].length <= LIMITS.displayNameEn;
}

/* ── The wizard's value (page → server) ───────────────────────── */

export type WizPost = { item_id: string; text: string; poster: string | null };
export type WizVideo = { video_id: string; name: string; poster: string | null; /** Pustaka Video: our spec check failed (client display only). */ spec_note?: string | null };
export type WizImage = { image_id: string; url: string | null };
export type WizCarousel = { images: WizImage[]; music_id: string | null; music_name: string | null };

export type WizValue = {
  advertiser_id: string;
  ad_type: AdType;
  objective: ObjKey;
  campaign: {
    name: string; enable: boolean;
    cbo: boolean; budget_mode: CampBudgetMode; budget: number | null; special_industries: string[];
    sp_strategy: SpBudgetStrategy; sp_budget_mode: SpBudgetMode;
  };
  adgroup: {
    name: string; enable: boolean;
    landing: Landing; goal: string; pixel_id: string; event: string; app_id: string; app_platform: string;
    bid: BidStrategy; bid_price: number | null; pacing: Pacing;
    /** goal VALUE only: the value bid strategy and (Minimum ROAS) the ROAS target. */
    deep_bid: ValueStrategy; roas_bid: number | null;
    placement: PlacementMode; placements: string[];
    locations: string[]; languages: string[]; gender: string; ages: string[]; spending_power: "ALL" | "HIGH";
    os: string; network: string[]; price_min: number | null; price_max: number | null;
    aud_include: string[]; aud_exclude: string[]; interests: string[];
    /** Smart+: TikTok finds the audience (only region / language / OS / excluded audiences are kept). */
    auto_targeting: boolean;
    /** REACH only: show each person the ad at most `frequency` times every `frequency_days` days (default 3 / 7). */
    frequency?: number | null; frequency_days?: number | null;
    budget_mode: AgBudgetMode; budget: number | null;
    schedule: ScheduleType; tz: string; start: string; end: string; dayparting: boolean; hours: string;
    click_window: string; view_window: string; comments: boolean; download: boolean; share: boolean;
    /** Automatic Search Placement: also show in TikTok search results (searchOk). Missing = on, TikTok's default. */
    search?: boolean;
  };
  creative: {
    mode: CreateMode; identity_mode: IdentityMode; identity_id: string; identity_bc_id: string | null; identity_name: string;
    posts: WizPost[]; auth_items: string[]; videos: WizVideo[]; also_post: boolean; carousels: WizCarousel[];
    ad_name: string; texts: string[]; dynamic_cta: boolean; ctas: string[];
    landing_url: string; display_name: string; page_id: string;
  };
  /** Delete the campaign when the ad group or an ad fails (live only). */
  cleanup: boolean;
  rid: { campaign: string; adgroup: string };
};

/** Dayparting: 7 days × 48 half-hours, "1" = deliver (TikTok's 336-character string, Monday first). */
export const ALL_HOURS = "1".repeat(336);

/* ── Batch Cipta: creatives per copy (the page and lib/adsBatchCreate.ts share these) ── */

/** One key per creative of the form — TikTok post "p:", Spark code "a:", video "v:" — in the form's order. */
export function creativeKeys(k: { posts: WizPost[]; auth_items: string[]; videos: WizVideo[] }): { key: string; label: string; kind: "post" | "auth" | "video" }[] {
  return [
    ...k.posts.map((p) => ({ key: `p:${p.item_id}`, label: p.text || p.item_id, kind: "post" as const })),
    ...k.auth_items.map((a) => ({ key: `a:${a}`, label: a, kind: "auth" as const })),
    ...k.videos.map((x) => ({ key: `v:${x.video_id}`, label: x.name || x.video_id, kind: "video" as const })),
  ];
}

/** Copy i of c gets every c-th item (or one each, cycling, when there are fewer items than copies). */
export function shareItems<T>(list: T[], i: number, c: number): T[] {
  if (c <= 1 || !list.length) return list;
  if (list.length < c) return [list[i % list.length]];
  return list.filter((_, j) => j % c === i);
}
