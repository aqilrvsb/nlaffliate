/**
 * Peraturan Auto — Iklan TTAM (engine "ads"): the rule model shared by the editor (browser) and the engine
 * (server, lib/ttRuleEngine.ts). No DB here. Same shape as the GMV Max rules (lib/adsRules.ts, AdRate parity spec §2.1):
 *   Rule → basic info (scope, trigger mode, check interval, effective window + time zone, target status filter)
 *        → targets (ad accounts)
 *        → branches[] in order; an object belongs to the FIRST branch whose conditions match.
 * Standard Ads engine (spec §2.2): scopes Campaign / Ad Group / Ad, the TikTok report metric groups, toggle /
 * budget / bid / "close other ads on first sale" / notify actions, the 6 templates of §2.4.
 * Bahan Kreatif (WP-10): creatives inside Upgraded Smart+ ads — creative report metrics, turn off / on, notify.
 *
 * Metric names are TikTok's BASIC auction report names, checked against TikTok on 17 Dec 2026 (admin probe
 * set=metrics: 78 accepted at campaign, ad group and ad level). Metrics TikTok refused, or that this report does not
 * give, stay in the picker disabled (`unavailable`), as in the GMV Max editor.
 *
 * Every label is Malay source text (an i18n key; lib/i18n/en-iklan.ts has the English).
 */
import {
  COMPARES, ID_OPS, NUM_OPS, OP_SYM, RuleError, STR_OPS, TIMEZONES,
  type CompareKey, type DayRange, type IdOp, type MatchMode, type NumOp, type Op, type StrOp, type TriggerMode,
} from "@/lib/adsRules";

export { COMPARES, ID_OPS, NUM_OPS, OP_SYM, RuleError, STR_OPS, TIMEZONES };
export type { CompareKey, DayRange, MatchMode, Op, TriggerMode };

/** "material" = a creative inside an Upgraded Smart+ ad (Bahan Kreatif; Smart+ only). */
export type TtScope = "campaign" | "adgroup" | "ad" | "material";
export const TT_SCOPES: TtScope[] = ["campaign", "adgroup", "ad", "material"];
/** The three auction levels every metric / action defaults to (Bahan Kreatif has its own list below). */
const STD: TtScope[] = ["campaign", "adgroup", "ad"];
export type TtStatus = "delivering" | "paused" | "not_delivering";
export type TtWindow = "today" | "yesterday" | "last_2day" | "last_3day" | "last_7day" | "last_14day" | "lifetime" | "custom";

export type TtCond = {
  metric: string;
  window: TtWindow;
  custom?: DayRange | null;
  compare: CompareKey;
  cmp_a?: DayRange | null;
  cmp_b?: DayRange | null;
  op: Op;
  value: number | string;
};
export type TtGroup = { logic: "AND" | "OR"; items: (TtCond | TtGroup)[] };
export const isTtGroup = (x: TtCond | TtGroup): x is TtGroup => !!x && Array.isArray((x as TtGroup).items);
export type TtAction = { code: string; value?: number | null };
export type TtTopN = { count: number; metric: string; window: TtWindow; custom?: DayRange | null; order: "desc" | "asc" };
export type TtBranch = { conditions: TtGroup; actions: TtAction[]; match: MatchMode; top_n?: TtTopN | null };
/** Accounts picked directly and/or through labels (Label tab); labels are resolved to accounts at run time. */
export type TtTargets = { advertiser_ids: string[]; label_ids?: number[] };
export const ttHasTargets = (t?: { advertiser_ids?: string[]; label_ids?: number[] } | null): boolean =>
  !!t && ((t.advertiser_ids?.length ?? 0) > 0 || (t.label_ids?.length ?? 0) > 0);

export type TtRuleInput = {
  name: string;
  scope: TtScope;
  trigger_mode: TriggerMode;
  check_interval_min: number;
  effective_start: string | null;
  effective_end: string | null;
  timezone: string;
  status_filter: TtStatus[];
  targets: TtTargets;
  branches: TtBranch[];
  template?: string | null;
};

/* ── Scenarios / scopes ─────────────────────────────────────────── */

export const TT_SCENARIOS: { scope: TtScope; label: string; text: string; soon?: boolean }[] = [
  { scope: "campaign", label: "Kempen", text: "Ubah bajet, henti sementara atau hidupkan kempen ikut prestasi." },
  { scope: "adgroup", label: "Ad Group", text: "Henti rugi, kawal CPA dan besarkan ad group yang menang." },
  { scope: "ad", label: "Iklan / Kreatif", text: "Henti sementara kreatif yang lemah atau tutup iklan lain selepas jualan pertama." },
  { scope: "material", label: "Bahan Kreatif", text: "Matikan atau hidupkan semula video / karusel dalam iklan Smart+ ikut prestasi setiap satu." },
];
export const TT_SCOPE_LABEL: Record<TtScope, string> = { campaign: "Kempen", adgroup: "Ad Group", ad: "Iklan", material: "Bahan Kreatif" };
export const TT_STATUSES: { key: TtStatus; label: string }[] = [
  { key: "delivering", label: "Sedang dihantar" },
  { key: "paused", label: "Berhenti" },
  { key: "not_delivering", label: "Tidak dihantar" },
];
export const MAX_TT_ACCOUNTS = 10;

/* ── Time windows ───────────────────────────────────────────────── */

export const TT_WINDOWS: { key: TtWindow; label: string; range: DayRange | null }[] = [
  { key: "today", label: "Hari ini", range: { from: 0, to: 0 } },
  { key: "yesterday", label: "Semalam", range: { from: 1, to: 1 } },
  { key: "last_2day", label: "2 hari lepas (semalam + hari ini)", range: { from: 1, to: 0 } },
  { key: "last_3day", label: "3 hari lepas (2 hari lalu ~ hari ini)", range: { from: 2, to: 0 } },
  { key: "last_7day", label: "7 hari lepas (6 hari lalu ~ hari ini)", range: { from: 6, to: 0 } },
  { key: "last_14day", label: "14 hari lepas (13 hari lalu ~ hari ini)", range: { from: 13, to: 0 } },
  { key: "lifetime", label: "Sepanjang hayat", range: null },
  { key: "custom", label: "Julat tersuai", range: null },
];
export const TT_WINDOW_LABEL = Object.fromEntries(TT_WINDOWS.map((w) => [w.key, w.label])) as Record<TtWindow, string>;
export const ttRange = (c: { window: TtWindow; custom?: DayRange | null }): DayRange | null =>
  c.window === "custom" ? c.custom ?? null : TT_WINDOWS.find((w) => w.key === c.window)?.range ?? null;

/* ── Metrics ────────────────────────────────────────────────────── */

export type TtKind = "money" | "count" | "pct" | "ratio" | "secs" | "hours" | "name" | "id";
export type TtMetric = {
  key: string; label: string; kind: TtKind; group: string;
  /** TikTok report metric name; absent = computed by us (see the engine) or an attribute. */
  src?: string;
  /** Scopes that have it (default: all three). */
  scopes?: TtScope[];
  /** Takes a time window (report metric). Budget / name / ID / duration do not. */
  windowed: boolean;
  unavailable?: boolean;
  tip?: string;
};

export const TT_UNAVAILABLE_TIP = "TikTok belum memberikan metrik ini melalui API laporan — syarat ini tidak akan dipenuhi.";
const U = { unavailable: true, tip: TT_UNAVAILABLE_TIP };
const CG: TtScope[] = ["campaign", "adgroup"];
const GA: TtScope[] = ["adgroup", "ad"];

export const TT_GROUPS: { key: string; label: string }[] = [
  { key: "spend", label: "BELANJA" }, { key: "cost", label: "KOS" }, { key: "conv", label: "PENUKARAN" },
  { key: "traffic", label: "TRAFIK" }, { key: "video", label: "VIDEO" }, { key: "engage", label: "PENGLIBATAN" },
  { key: "web", label: "PENUKARAN LAMAN WEB" }, { key: "app", label: "PROMOSI APLIKASI" },
  { key: "minis", label: "PERTUMBUHAN NATIF (MINI DRAMA)" }, { key: "shop", label: "TIKTOK SHOP" },
  { key: "lead", label: "PENJANAAN PROSPEK" }, { key: "budget", label: "BAJET" }, { key: "name", label: "PADANAN NAMA" },
  { key: "id", label: "PADANAN ID" }, { key: "age", label: "TEMPOH IKLAN" },
];

const m = (key: string, label: string, kind: TtKind, group: string, extra: Partial<TtMetric> = {}): TtMetric =>
  ({ key, label, kind, group, src: key, windowed: true, ...extra });

export const TT_METRICS: TtMetric[] = [
  m("spend", "Belanja", "money", "spend"),
  m("net_spend", "Belanja bersih (mungkin lewat)", "money", "spend", { src: "billed_cost" }),

  m("cpa", "CPA", "money", "cost", { src: "cost_per_conversion" }),
  m("cpc", "CPC", "money", "cost"),
  m("cpm", "CPM", "money", "cost"),
  m("cost_per_conversion", "Kos setiap penukaran", "money", "cost"),
  m("cost_per_result", "Kos setiap hasil", "money", "cost"),
  m("value_per_complete_payment", "Nilai setiap bayaran lengkap", "money", "cost"),
  m("cost_per_add_to_cart", "Kos tambah ke troli", "money", "cost", { src: "cost_per_web_event_add_to_cart" }),

  m("conversion", "Penukaran", "count", "conv"),
  m("conversion_rate", "Kadar penukaran (%)", "pct", "conv"),
  m("result", "Hasil", "count", "conv"),
  m("result_rate", "Kadar hasil (%)", "pct", "conv"),
  m("complete_payment", "Bayaran lengkap", "count", "conv"),
  m("total_complete_payment_rate", "Jumlah nilai bayaran lengkap (laman web)", "money", "conv"),
  m("complete_payment_roas", "ROAS bayaran", "ratio", "conv"),
  m("add_to_cart", "Tambah ke troli", "count", "conv", { src: "web_event_add_to_cart" }),
  m("real_time_conversion", "Penukaran (ikut masa penukaran)", "count", "conv"),
  m("real_time_cost_per_conversion", "Kos setiap penukaran (ikut masa penukaran)", "money", "conv"),
  m("real_time_conversion_rate", "Kadar penukaran (masa penukaran, klik) (%)", "pct", "conv"),
  m("real_time_conversion_rate_v2", "Kadar penukaran (masa penukaran, tera) (%)", "pct", "conv"),

  m("impressions", "Tera", "count", "traffic"),
  m("clicks", "Klik", "count", "traffic"),
  m("reach", "Capaian", "count", "traffic"),
  m("frequency", "Kekerapan", "ratio", "traffic"),
  m("ctr", "CTR (%)", "pct", "traffic"),

  m("video_play_actions", "Mainan video", "count", "video"),
  m("video_watched_2s", "Tontonan video 2s", "count", "video"),
  m("video_watched_6s", "Tontonan video 6s", "count", "video"),
  m("average_video_play", "Purata tempoh mainan (saat)", "secs", "video"),
  m("average_video_play_per_user", "Purata mainan setiap pengguna", "ratio", "video"),
  m("video_views_p25", "Tontonan 25%", "count", "video"),
  m("video_views_p50", "Tontonan 50%", "count", "video"),
  m("video_views_p75", "Tontonan 75%", "count", "video"),
  m("video_views_p100", "Tontonan 100%", "count", "video"),
  m("engaged_view", "Tontonan terlibat (6s)", "count", "video"),

  m("profile_visits", "Lawatan profil", "count", "engage"),
  m("likes", "Suka", "count", "engage"),
  m("comments", "Komen", "count", "engage"),
  m("shares", "Kongsi", "count", "engage"),
  m("follows", "Ikutan", "count", "engage"),
  m("clicks_all", "Klik (semua)", "count", "engage", U),
  m("ctr_all", "Kadar klik (semua) (%)", "pct", "engage", U),

  m("landing_page_view", "Paparan halaman pendaratan (laman web)", "count", "web", { src: "total_landing_page_view" }),
  m("cost_per_landing_page_view", "Kos setiap paparan halaman pendaratan (laman web)", "money", "web",
    { src: undefined, tip: "Belanja ÷ paparan halaman pendaratan." }),
  m("landing_page_view_rate", "Kadar paparan halaman pendaratan (laman web) (%)", "pct", "web",
    { src: undefined, tip: "Paparan halaman pendaratan ÷ klik × 100." }),
  m("registration", "Pendaftaran (laman web)", "count", "web"),
  m("cost_per_registration", "Kos setiap pendaftaran (laman web)", "money", "web"),
  m("registration_rate", "Kadar pendaftaran (laman web) (%)", "pct", "web"),
  m("web_cost_per_add_to_cart", "Kos setiap tambah ke troli (laman web)", "money", "web", { src: "cost_per_web_event_add_to_cart" }),
  m("web_add_to_cart_rate", "Kadar tambah ke troli (laman web) (%)", "pct", "web", { src: "web_event_add_to_cart_rate" }),
  m("initiate_checkout", "Mula pembayaran (laman web)", "count", "web"),
  m("cost_per_initiate_checkout", "Kos setiap mula pembayaran (laman web)", "money", "web"),
  m("initiate_checkout_rate", "Kadar mula pembayaran (laman web) (%)", "pct", "web"),
  m("on_web_order", "Pesanan (laman web)", "count", "web"),
  m("cost_per_on_web_order", "Kos setiap pesanan (laman web)", "money", "web"),
  m("on_web_order_rate", "Kadar pesanan (laman web) (%)", "pct", "web"),
  m("cost_per_complete_payment", "Kos setiap bayaran lengkap (laman web)", "money", "web"),
  m("complete_payment_rate", "Kadar bayaran lengkap (laman web) (%)", "pct", "web"),

  m("app_install", "Pemasangan aplikasi (aplikasi)", "count", "app"),
  m("cost_per_app_install", "Kos setiap pemasangan (aplikasi)", "money", "app"),
  m("unique_registration", "Pendaftaran unik (aplikasi)", "count", "app", U),
  m("cost_per_unique_registration", "Kos setiap pendaftaran unik (aplikasi)", "money", "app", U),
  m("unique_registration_rate", "Kadar pendaftaran unik (aplikasi) (%)", "pct", "app", U),
  m("unique_purchase", "Pembelian unik (aplikasi)", "count", "app", U),
  m("purchase", "Jumlah pembelian (aplikasi)", "count", "app"),
  m("cost_per_unique_purchase", "Kos setiap pembelian unik (aplikasi)", "money", "app", U),
  m("unique_purchase_rate", "Kadar pembelian unik (aplikasi) (%)", "pct", "app", U),
  m("total_purchase_value", "Jumlah nilai pembelian (aplikasi)", "money", "app"),
  m("app_purchase_roas", "ROAS pembelian (aplikasi)", "ratio", "app", { src: "total_active_pay_roas" }),

  m("minis_purchase_roas", "ROAS pembelian", "ratio", "minis", U),
  m("minis_d0_purchase_roas", "ROAS pembelian hari 0", "ratio", "minis", U),
  m("minis_purchase_value", "Jumlah nilai pembelian", "money", "minis", U),
  m("minis_cost_per_purchase", "Kos setiap pembelian", "money", "minis", U),
  m("minis_purchase_rate", "Kadar pembelian (%)", "pct", "minis", U),
  m("minis_ad_revenue_roas", "ROAS hasil iklan", "ratio", "minis", U),
  m("minis_d0_ad_revenue_roas", "ROAS hasil iklan hari 0", "ratio", "minis", U),
  m("minis_ad_impression_value", "Jumlah nilai tera iklan", "money", "minis", U),
  m("minis_activations", "Pengaktifan", "count", "minis", U),
  m("minis_cost_per_activation", "Kos setiap pengaktifan", "money", "minis", U),
  m("minis_unique_launches", "Pelancaran unik", "count", "minis", U),
  m("minis_cost_per_unique_launch", "Kos setiap pelancaran unik", "money", "minis", U),
  m("minis_unique_subscriptions", "Langganan unik", "count", "minis", U),
  m("minis_cost_per_unique_subscription", "Kos setiap langganan unik", "money", "minis", U),

  m("onsite_on_web_cart", "Tambah ke troli (Shop)", "count", "shop"),
  m("cost_per_onsite_on_web_cart", "Kos setiap tambah ke troli (Shop)", "money", "shop"),
  m("onsite_on_web_cart_rate", "Kadar tambah ke troli (Shop) (%)", "pct", "shop"),
  m("onsite_initiate_checkout_count", "Mula pembayaran (Shop)", "count", "shop"),
  m("cost_per_onsite_initiate_checkout_count", "Kos setiap mula pembayaran (Shop)", "money", "shop"),
  m("onsite_initiate_checkout_count_rate", "Kadar mula pembayaran (Shop) (%)", "pct", "shop"),
  m("onsite_shopping", "Pembelian (Shop)", "count", "shop"),
  m("onsite_shopping_rate", "Kadar pembelian (Shop) (%)", "pct", "shop"),
  m("cost_per_onsite_shopping", "Kos setiap pembelian (Shop)", "money", "shop"),
  m("total_onsite_shopping_value", "Jumlah hasil (Shop)", "money", "shop"),
  m("onsite_shopping_roas", "ROAS (Shop)", "ratio", "shop"),

  m("form", "Hantaran borang (laman web)", "count", "lead"),
  m("cost_per_form", "Kos setiap hantaran borang (laman web)", "money", "lead"),
  m("form_rate", "Kadar hantaran borang (laman web) (%)", "pct", "lead"),
  m("onsite_form", "Hantaran borang (TikTok)", "count", "lead"),
  m("cost_per_onsite_form", "Kos setiap hantaran borang (TikTok)", "money", "lead"),
  m("onsite_form_rate", "Kadar hantaran borang (TikTok) (%)", "pct", "lead"),

  { key: "budget_amount", label: "Jumlah bajet", kind: "money", group: "budget", scopes: CG, windowed: false },
  { key: "budget_usage_rate", label: "Kadar guna bajet (%)", kind: "pct", group: "budget", scopes: CG, windowed: false, tip: "Belanja ÷ bajet × 100 (bajet harian: belanja hari ini; bajet sepanjang hayat: belanja sepanjang hayat)." },
  { key: "remaining_budget", label: "Baki bajet", kind: "money", group: "budget", scopes: CG, windowed: false, tip: "Bajet − belanja (hari ini bagi bajet harian)." },

  { key: "campaign_name", label: "Nama kempen", kind: "name", group: "name", windowed: false },
  { key: "adgroup_name", label: "Nama ad group", kind: "name", group: "name", scopes: GA, windowed: false },
  { key: "ad_name", label: "Nama iklan", kind: "name", group: "name", scopes: ["ad"], windowed: false },
  { key: "campaign_id", label: "ID kempen", kind: "id", group: "id", windowed: false },
  { key: "adgroup_id", label: "ID ad group", kind: "id", group: "id", scopes: GA, windowed: false },
  { key: "ad_id", label: "ID iklan", kind: "id", group: "id", scopes: ["ad"], windowed: false },
  { key: "material_name", label: "Nama bahan kreatif", kind: "name", group: "name", scopes: ["material"], windowed: false, tip: "Nama fail video / bahan seperti dalam iklan Smart+." },
  { key: "material_id", label: "ID bahan kreatif", kind: "id", group: "id", scopes: ["material"], windowed: false, tip: "ID bahan dalam iklan (ad material ID) seperti di Kreatif iklan Smart+." },
  { key: "after_time_hour", label: "Jam sejak dilancarkan", kind: "hours", group: "age", windowed: false, tip: "Jumlah jam sejak iklan dicipta (create_time di TikTok)." },
];
export const TT_METRIC = Object.fromEntries(TT_METRICS.map((x) => [x.key, x])) as Record<string, TtMetric>;
/**
 * Bahan Kreatif reads TikTok's Smart+ creative report (/smart_plus/material_report/overview/). Metric names it accepted
 * on 19 Dec 2026 (admin probe level=material); "Kadar penukaran" is computed (penukaran ÷ klik), the report refuses it.
 */
export const MATERIAL_METRICS = new Set([
  "spend", "impressions", "clicks", "ctr", "cpc", "cpm", "conversion", "cpa", "cost_per_conversion", "conversion_rate",
  "complete_payment", "complete_payment_roas", "onsite_shopping", "onsite_shopping_roas", "total_onsite_shopping_value",
  "video_play_actions", "video_watched_2s", "video_watched_6s", "video_views_p100",
  "campaign_name", "adgroup_name", "ad_name", "material_name", "campaign_id", "adgroup_id", "ad_id", "material_id",
]);
export const ttMetricsFor = (scope: TtScope) =>
  scope === "material" ? TT_METRICS.filter((x) => MATERIAL_METRICS.has(x.key)) : TT_METRICS.filter((x) => (x.scopes ?? STD).includes(scope));

/* ── Actions ────────────────────────────────────────────────────── */

export type TtActionDef = { code: string; label: string; group: string; scopes: TtScope[]; param?: "amount" | "percent" | "value" };
const ALL: TtScope[] = ["campaign", "adgroup", "ad"];
const ALL_M: TtScope[] = [...ALL, "material"];
export const TT_ACTIONS: TtActionDef[] = [
  { code: "ENABLE", label: "Hidupkan", group: "Togol", scopes: ALL_M },
  { code: "DISABLE", label: "Henti sementara", group: "Togol", scopes: ALL_M },
  { code: "DELETE", label: "Padam", group: "Togol", scopes: ALL },
  { code: "budget:inc:$", label: "Bajet + jumlah tetap", group: "Bajet", scopes: CG, param: "amount" },
  { code: "budget:inc:%", label: "Bajet + peratus", group: "Bajet", scopes: CG, param: "percent" },
  { code: "budget:dec:$", label: "Bajet − jumlah tetap", group: "Bajet", scopes: CG, param: "amount" },
  { code: "budget:dec:%", label: "Bajet − peratus", group: "Bajet", scopes: CG, param: "percent" },
  { code: "budget:new:", label: "Tetapkan bajet", group: "Bajet", scopes: CG, param: "value" },
  { code: "bid:inc:$", label: "Bida + jumlah tetap", group: "Bida (ikut acara bil)", scopes: ["adgroup"], param: "amount" },
  { code: "bid:inc:%", label: "Bida + peratus", group: "Bida (ikut acara bil)", scopes: ["adgroup"], param: "percent" },
  { code: "bid:dec:$", label: "Bida − jumlah tetap", group: "Bida (ikut acara bil)", scopes: ["adgroup"], param: "amount" },
  { code: "bid:dec:%", label: "Bida − peratus", group: "Bida (ikut acara bil)", scopes: ["adgroup"], param: "percent" },
  { code: "bid:new:", label: "Tetapkan bida", group: "Bida (ikut acara bil)", scopes: ["adgroup"], param: "value" },
  { code: "custom_close_other_ads", label: "Tutup iklan lain pada jualan pertama", group: "Khas", scopes: ["ad"] },
  { code: "notify:webhook", label: "Hantar notifikasi", group: "Notifikasi", scopes: ALL_M },
];
export const TT_ACTION = Object.fromEntries(TT_ACTIONS.map((a) => [a.code, a])) as Record<string, TtActionDef>;
export const ttActionsFor = (scope: TtScope) => TT_ACTIONS.filter((a) => a.scopes.includes(scope));
export const TT_PAUSE = new Set(["DISABLE", "DELETE", "custom_close_other_ads"]);
const TT_INCREASE = new Set(["budget:inc:$", "budget:inc:%", "bid:inc:$", "bid:inc:%"]);
/** Log filter (Log Aktiviti → Pelaksanaan Peraturan): AdRate's 14 values → the codes each covers ("lama" = legacy). */
export const TT_LOG_ACTIONS: { label: string; codes: string[] }[] = [
  { label: "Hidupkan", codes: ["ENABLE"] }, { label: "Henti sementara", codes: ["DISABLE"] }, { label: "Padam", codes: ["DELETE"] },
  { label: "Bajet ±Tetap", codes: ["budget:inc:$", "budget:dec:$"] }, { label: "Bajet ±%", codes: ["budget:inc:%", "budget:dec:%"] },
  { label: "Tetapkan Bajet", codes: ["budget:new:"] },
  { label: "Bida Penukaran ±Tetap (lama)", codes: ["conv_bid:inc:$", "conv_bid:dec:$"] },
  { label: "Bida Penukaran ±% (lama)", codes: ["conv_bid:inc:%", "conv_bid:dec:%"] },
  { label: "Tetapkan Bida Penukaran (lama)", codes: ["conv_bid:new:"] },
  { label: "Bida ±Tetap", codes: ["bid:inc:$", "bid:dec:$"] }, { label: "Bida ±%", codes: ["bid:inc:%", "bid:dec:%"] },
  { label: "Tetapkan Bida", codes: ["bid:new:"] },
  { label: "Tutup Iklan Lain pada Jualan Pertama", codes: ["custom_close_other_ads"] },
  { label: "Hantar notifikasi", codes: ["notify:webhook"] },
];

/* ── Validation ─────────────────────────────────────────────────── */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^(\d{5,25}|[A-Z]{2}[0-9A-Z]{3,30}|DEMO-[A-Z0-9]+(-[A-Z0-9]+)*)$/;
const ADV = /^(\d{5,25}|DEMO-[A-Z0-9]+(-[A-Z0-9]+)*)$/;
const TZ_SET = new Set(TIMEZONES.map((z) => z.tz));
const MAX_BRANCHES = 10, MAX_ACTIONS = 5, MAX_CONDS = 20, MAX_DEPTH = 3;
const bad = (msg: string, p?: Record<string, string | number>): never => { throw new RuleError(msg, p); };
function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}
function intIn(v: unknown, lo: number, hi: number): number | null {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}
function range(v: any, lo: number, hi: number): DayRange | null {
  const f = intIn(v?.from, lo, hi), t = intIn(v?.to, 0, hi);
  return f !== null && t !== null && t <= f ? { from: f, to: t } : null;
}

function cleanCond(raw: any, scope: TtScope): TtCond {
  const md = TT_METRIC[String(raw?.metric ?? "")];
  if (!md || !ttMetricsFor(scope).includes(md)) bad("Metrik syarat tidak sah untuk skop ini.");
  const window: TtWindow = TT_WINDOWS.some((w) => w.key === raw?.window) ? raw.window : "today";
  let compare: CompareKey = COMPARES.some((x) => x.key === raw?.compare) ? raw.compare : "value";
  if (!md.windowed || ["name", "id"].includes(md.kind)) compare = "value";
  const c: TtCond = { metric: md.key, window, compare, op: "greater", value: 0 };
  if (md.windowed && compare === "value" && window === "custom") {
    const cr = range(raw?.custom, 2, 90);
    if (!cr || cr.to > 3) bad("Julat tersuai: dari 2–90 hari lalu, hingga hari ini atau 1–3 hari lalu.");
    c.custom = cr;
  }
  if (compare === "custom") {
    c.cmp_a = range(raw?.cmp_a, 0, 90);
    c.cmp_b = range(raw?.cmp_b, 0, 90);
    if (!c.cmp_a || !c.cmp_b) bad("Perbandingan tersuai: isi tempoh A dan B (hari lalu).");
  }
  const op = String(raw?.op ?? "");
  if (md.kind === "name") {
    if (!STR_OPS.some((o) => o.op === op)) bad("Operator nama tidak sah.");
    const v = String(raw?.value ?? "").trim();
    if (!v || v.length > 200) bad("Isi teks nama (maksimum 200 aksara).");
    return { ...c, op: op as StrOp, value: v };
  }
  if (md.kind === "id") {
    if (!ID_OPS.some((o) => o.op === op)) bad("Operator ID tidak sah.");
    const ids = String(raw?.value ?? "").split(/[\s,]+/).filter(Boolean);
    if (!ids.length || ids.length > 200 || ids.some((x) => !ID.test(x))) bad("Senarai ID tidak sah (pisahkan dengan koma).");
    return { ...c, op: op as IdOp, value: ids.join(",") };
  }
  if (!NUM_OPS.some((o) => o.op === op)) bad("Operator tidak sah.");
  const v = num(raw?.value);
  if (v === null || Math.abs(v) > 1e9) bad("Isi nilai ambang (nombor).");
  return { ...c, op: op as NumOp, value: v as number };
}

function cleanGroup(raw: any, scope: TtScope, depth: number, count: { n: number }): TtGroup {
  if (depth > MAX_DEPTH) bad("Kumpulan syarat terlalu dalam (maksimum 3 aras).");
  const logic = raw?.logic === "OR" ? "OR" : "AND";
  const items: (TtCond | TtGroup)[] = [];
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    if (Array.isArray(it?.items)) {
      const g = cleanGroup(it, scope, depth + 1, count);
      if (g.items.length) items.push(g);
    } else {
      if (++count.n > MAX_CONDS) bad("Terlalu banyak syarat (maksimum 20 bagi setiap cabang).");
      items.push(cleanCond(it, scope));
    }
  }
  return { logic, items };
}

export function ttCondsOf(g: TtGroup): TtCond[] {
  return g.items.flatMap((x) => (isTtGroup(x) ? ttCondsOf(x) : [x]));
}

function cleanAction(raw: any, scope: TtScope): TtAction {
  const code = String(raw?.code ?? "");
  const def = TT_ACTION[code];
  if (!def || !def.scopes.includes(scope)) bad("Tindakan tidak sah untuk skop ini.");
  if (!def.param) return { code };
  const v = num(raw?.value);
  if (v === null || v <= 0 || v > 1e9) bad("Isi nilai tindakan (lebih daripada 0).");
  if (def.param === "percent" && (v as number) > 1000) bad("Peratus maksimum 1000%.");
  return { code, value: v };
}

/** Validate + normalise a TTAM rule from the editor / an import. Throws RuleError (shown to the user). */
export function cleanTtRule(raw: any): TtRuleInput {
  const scope = TT_SCOPES.find((s) => s === raw?.scope) ?? bad("Skop tidak sah.");
  const name = String(raw?.name ?? "").trim();
  if (!name || name.length > 120) bad("Isi nama peraturan (maksimum 120 aksara).");
  const trigger_mode: TriggerMode = raw?.trigger_mode === "stop_once_daily" ? "stop_once_daily" : "repeat";
  const check_interval_min = intIn(raw?.check_interval_min, 10, 1440) ?? bad("Selang semakan mesti 10–1440 minit.");
  const es = raw?.effective_start ? String(raw.effective_start) : null;
  const ee = raw?.effective_end ? String(raw.effective_end) : null;
  if ((es && !HHMM.test(es)) || (ee && !HHMM.test(ee))) bad("Masa berkuat kuasa mesti HH:MM.");
  const timezone = TZ_SET.has(raw?.timezone) ? String(raw.timezone) : "Asia/Kuala_Lumpur";
  const status_filter = TT_STATUSES.map((x) => x.key).filter((k) => Array.isArray(raw?.status_filter) && raw.status_filter.includes(k));
  const advs = [...new Set((Array.isArray(raw?.targets?.advertiser_ids) ? raw.targets.advertiser_ids : []).map(String))] as string[];
  if (advs.some((a) => !ADV.test(a))) bad("Akaun iklan sasaran tidak sah.");
  if (advs.length > MAX_TT_ACCOUNTS) bad("Maksimum 10 akaun iklan bagi setiap peraturan.");
  const labelIds = [...new Set<number>((Array.isArray(raw?.targets?.label_ids) ? raw.targets.label_ids : []).map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0).slice(0, 20);

  const rawBranches: any[] = Array.isArray(raw?.branches) ? raw.branches : [];
  if (!rawBranches.length) bad("Tambah sekurang-kurangnya satu cabang.");
  if (rawBranches.length > MAX_BRANCHES) bad("Maksimum 10 cabang.");
  const branches: TtBranch[] = rawBranches.map((b, i) => {
    const conditions = cleanGroup(b?.conditions, scope, 1, { n: 0 });
    if (!ttCondsOf(conditions).length) bad("Cabang {n}: tambah sekurang-kurangnya satu syarat.", { n: i + 1 });
    const acts: any[] = Array.isArray(b?.actions) ? b.actions : [];
    if (!acts.length) bad("Setiap cabang perlu sekurang-kurangnya satu tindakan.");
    if (acts.length > MAX_ACTIONS) bad("Maksimum 5 tindakan bagi setiap cabang.");
    const actions = acts.map((a) => cleanAction(a, scope));
    let match: MatchMode = ["all_match", "any_match", "top_n_match"].includes(b?.match) ? b.match : "all_match";
    // "Close other ads on first sale" supports All Match only (AdRate).
    if (actions.some((a) => a.code === "custom_close_other_ads")) match = "all_match";
    let top_n: TtTopN | null = null;
    if (match === "top_n_match") {
      const count = intIn(b?.top_n?.count, 1, 100) ?? bad("Bilangan Top N mesti 1–100.");
      const metric = String(b?.top_n?.metric ?? "");
      const win: TtWindow = TT_WINDOWS.some((w) => w.key === b?.top_n?.window) ? b.top_n.window : "today";
      const md = TT_METRIC[metric];
      const used = ttCondsOf(conditions).find((c) => c.metric === metric && c.compare === "value" && (!md?.windowed || c.window === win));
      if (!used || !md || ["name", "id"].includes(md.kind))
        bad("Metrik susunan Top N mesti metrik dan julat masa yang sudah digunakan dalam syarat.");
      top_n = { count, metric, window: win, custom: used!.custom ?? null, order: b?.top_n?.order === "asc" ? "asc" : "desc" };
    }
    return { conditions, actions, match, top_n };
  });
  return {
    name, scope, trigger_mode, check_interval_min, effective_start: es, effective_end: ee, timezone, status_filter,
    targets: { advertiser_ids: advs, label_ids: labelIds }, branches, template: typeof raw?.template === "string" ? raw.template.slice(0, 60) : null,
  };
}

/* ── Plain-language summary (BM keys, translated piece by piece) ── */

type T = (k: string, p?: Record<string, string | number>) => string;

export function ttCondText(c: TtCond, t: T): string {
  const md = TT_METRIC[c.metric];
  const name = md ? t(md.label) : c.metric;
  if (!md) return name;
  if (md.kind === "name") return `${name} ${t(STR_OPS.find((o) => o.op === c.op)?.label ?? c.op).toLowerCase()} "${c.value}"`;
  if (md.kind === "id") return `${name} ${t(ID_OPS.find((o) => o.op === c.op)?.label ?? c.op).toLowerCase()} [${c.value}]`;
  const sym = OP_SYM[c.op] ?? c.op;
  if (c.compare !== "value") {
    const cmp = c.compare === "custom" && c.cmp_a && c.cmp_b
      ? t("A {a1}–{a2} hari lalu vs B {b1}–{b2} hari lalu", { a1: c.cmp_a.from, a2: c.cmp_a.to, b1: c.cmp_b.from, b2: c.cmp_b.to })
      : t(COMPARES.find((x) => x.key === c.compare)?.label ?? c.compare).toLowerCase();
    return t("Perubahan {m} {op} {v}% ({cmp})", { m: name, op: sym, v: c.value, cmp });
  }
  if (!md.windowed) return `${name} ${sym} ${c.value}`;
  const win = c.window === "custom" && c.custom ? t("{a}–{b} hari lalu", { a: c.custom.from, b: c.custom.to }) : t(TT_WINDOW_LABEL[c.window]);
  return `${win} ${name} ${sym} ${c.value}`;
}

export function ttGroupText(g: TtGroup, t: T, top = true): string {
  const parts = g.items.map((x) => (isTtGroup(x) ? ttGroupText(x, t, false) : ttCondText(x, t)));
  const s = parts.join(g.logic === "OR" ? ` ${t("ATAU")} ` : ` ${t("DAN")} `);
  return top || parts.length < 2 ? s : `(${s})`;
}

export function ttActionText(a: TtAction, t: T): string {
  const def = TT_ACTION[a.code];
  const label = t(def?.label ?? a.code);
  if (def?.param) return `${label} (${a.value}${def.param === "percent" ? "%" : ""})`;
  return label;
}

export function ttMatchText(b: TtBranch, t: T): string {
  if (b.match === "any_match") return t("satu objek setiap semakan");
  if (b.match === "top_n_match" && b.top_n)
    return t("Top {n} ikut {m} ({o})", { n: b.top_n.count, m: t(TT_METRIC[b.top_n.metric]?.label ?? b.top_n.metric), o: b.top_n.order === "desc" ? t("tinggi ke rendah") : t("rendah ke tinggi") });
  return "";
}

export function ttRuleSummary(r: Pick<TtRuleInput, "check_interval_min" | "trigger_mode" | "branches">, t: T): string {
  const head = r.trigger_mode === "stop_once_daily"
    ? t("Semak setiap {n} min (paling banyak sekali sehari bagi setiap sasaran)", { n: r.check_interval_min })
    : t("Semak setiap {n} min", { n: r.check_interval_min });
  const br = r.branches.map((b) => {
    const mt = ttMatchText(b, t);
    return `${t("apabila {c}", { c: ttGroupText(b.conditions, t) })}${mt ? ` [${mt}]` : ""}, ${b.actions.map((a) => ttActionText(a, t)).join(", ")}`;
  });
  if (!br.length) return `${head}: ${t("tiada syarat")}.`;
  const tail = r.branches.length > 1 ? ` ${t("(cabang dipadankan ikut susunan; padanan pertama dilaksana dan berhenti)")}` : "";
  return `${head}: ${br.join("; ")}.${tail}`;
}

/** Editor warning: a Pause branch with "Berhenti" in the status filter re-matches paused objects every run (AdRate). */
export function ttStatusWarning(r: Pick<TtRuleInput, "status_filter" | "branches">): number | null {
  const all = !r.status_filter.length;
  if (!all && !r.status_filter.includes("paused")) return null;
  const i = r.branches.findIndex((b) => b.actions.some((a) => a.code === "DISABLE"));
  return i < 0 ? null : i;
}

/* ── Score (rule-based, 0–100; AdRate's "AI Score" slot) ──────── */

export function ttRuleScore(
  r: Pick<TtRuleInput, "branches" | "trigger_mode" | "check_interval_min" | "status_filter"> & { targets?: { advertiser_ids?: string[]; label_ids?: number[] } | null }
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 100;
  const once = r.trigger_mode === "stop_once_daily";
  let noFloor = false, noOnce = false, noCap = false, fast = false, del = false;
  for (const b of r.branches) {
    const cs = ttCondsOf(b.conditions);
    const codes = b.actions.map((a) => a.code);
    const floor = cs.some((c) => ["spend", "impressions", "clicks", "conversion"].includes(c.metric) && (c.op === "greater" || c.op === "greater_or_equal") && c.compare === "value");
    const age = cs.some((c) => c.metric === "after_time_hour" && (c.op === "greater" || c.op === "greater_or_equal"));
    if (codes.some((c) => c === "DISABLE" || c === "DELETE") && !floor && !age) noFloor = true;
    if (codes.some((c) => TT_INCREASE.has(c))) {
      if (!once) noOnce = true;
      if (!cs.some((c) => c.metric === "budget_amount" && (c.op === "less" || c.op === "less_or_equal"))) noCap = true;
    }
    if (cs.some((c) => c.window === "today" && ["cpa", "cost_per_conversion", "ctr", "cpc", "complete_payment_roas", "onsite_shopping_roas"].includes(c.metric)) && r.check_interval_min < 30) fast = true;
    if (codes.includes("DELETE")) del = true;
  }
  if (noFloor) { score -= 25; reasons.push("Tiada had belanja / tera minimum sebelum tindakan henti sementara — objek baharu boleh dihentikan sementara terlalu awal."); }
  if (noOnce) { score -= 20; reasons.push("Kenaikan bajet/bida tanpa \"Sekali sehari\" — boleh naik berulang kali sehari."); }
  if (noCap) { score -= 20; reasons.push("Kenaikan tanpa syarat had (contoh: Jumlah bajet < X) — tiada siling."); }
  if (fast) { score -= 15; reasons.push("Nisbah hari ini disemak kurang dari setiap 30 minit — angka awal hari masih tidak stabil."); }
  if (del) { score -= 10; reasons.push("Padam tidak boleh dibuat asal — pertimbangkan Henti sementara dahulu."); }
  if (r.targets && !ttHasTargets(r.targets)) { score -= 40; reasons.unshift("Tiada akaun iklan sasaran — peraturan ini tidak akan berjalan."); }
  if (!reasons.length) reasons.push("Tetapan peraturan kemas.");
  return { score: Math.max(0, score), reasons };
}

/* ── Templates (AdRate parity spec §2.4, Standard Ads, exact defaults) ── */

const c = (metric: string, op: Op, value: number | string, window: TtWindow = "last_3day"): TtCond => ({ metric, window, compare: "value", op, value });
const AND = (...items: TtCond[]): TtGroup => ({ logic: "AND", items });
const one = (conditions: TtGroup, actions: TtAction[]): TtBranch => ({ conditions, actions, match: "all_match", top_n: null });
const DND: TtStatus[] = ["delivering", "not_delivering"];

export type TtTemplate = { key: string; label: string; scope: TtScope; rule: Omit<TtRuleInput, "name" | "targets" | "timezone" | "effective_start" | "effective_end" | "template"> };
export const TT_TEMPLATES: TtTemplate[] = [
  {
    key: "smart_budget_scaling", label: "Penskalaan bajet pintar", scope: "campaign",
    rule: { scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: DND,
      branches: [one(AND(c("budget_usage_rate", "greater", 80), c("conversion", "greater_or_equal", 3), c("cpa", "less", 30), c("budget_amount", "less", 500)), [{ code: "budget:inc:%", value: 20 }])] },
  },
  {
    key: "stop_loss_pause", label: "Henti sementara henti rugi (belanja tinggi, tiada penukaran)", scope: "adgroup",
    rule: { scope: "adgroup", trigger_mode: "repeat", check_interval_min: 30, status_filter: DND,
      branches: [one(AND(c("spend", "greater", 50), c("conversion", "equal", 0)), [{ code: "DISABLE" }])] },
  },
  {
    key: "cpa_overrun_control", label: "Kawalan CPA melebihi had", scope: "adgroup",
    rule: { scope: "adgroup", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: DND,
      branches: [one(AND(c("spend", "greater", 100), c("cpa", "greater", 50)), [{ code: "budget:dec:%", value: 20 }])] },
  },
  {
    key: "scale_up_winners", label: "Besarkan ad group yang menang", scope: "adgroup",
    rule: { scope: "adgroup", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: DND,
      branches: [one(AND(c("conversion", "greater_or_equal", 10), c("cpa", "less", 30), c("budget_amount", "less", 500)), [{ code: "budget:inc:%", value: 20 }])] },
  },
  {
    key: "grace_period_stop_loss", label: "Henti rugi ad group baharu selepas tempoh ihsan", scope: "adgroup",
    rule: { scope: "adgroup", trigger_mode: "repeat", check_interval_min: 60, status_filter: DND,
      branches: [one(AND(c("after_time_hour", "greater", 48), c("conversion", "equal", 0), c("spend", "greater", 30)), [{ code: "DISABLE" }])] },
  },
  {
    key: "low_performing_creative_pause", label: "Henti sementara kreatif berprestasi rendah", scope: "ad",
    rule: { scope: "ad", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: DND,
      branches: [one(AND(c("impressions", "greater", 1000), c("ctr", "less", 0.5)), [{ code: "DISABLE" }])] },
  },
  {
    key: "material_spend_no_conversion", label: "Matikan bahan kreatif belanja tinggi tanpa penukaran", scope: "material",
    rule: { scope: "material", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: ["delivering"],
      branches: [one(AND(c("spend", "greater", 30, "last_7day"), c("conversion", "equal", 0, "last_7day")), [{ code: "DISABLE" }])] },
  },
  {
    key: "material_low_ctr", label: "Matikan bahan kreatif CTR rendah", scope: "material",
    rule: { scope: "material", trigger_mode: "stop_once_daily", check_interval_min: 60, status_filter: ["delivering"],
      branches: [one(AND(c("impressions", "greater", 3000), c("ctr", "less", 0.5)), [{ code: "DISABLE" }])] },
  },
];

export function blankTtRule(scope: TtScope): TtRuleInput {
  return {
    name: "", scope, trigger_mode: "repeat", check_interval_min: 30, effective_start: null, effective_end: null,
    // Bahan Kreatif starts on "only creatives that are on" (AdRate default).
    timezone: "Asia/Kuala_Lumpur", status_filter: scope === "material" ? ["delivering"] : [], targets: { advertiser_ids: [] },
    branches: [one(AND(c("spend", "greater", 0, "today")), [{ code: "DISABLE" }])], template: null,
  };
}
export function fromTtTemplate(tp: TtTemplate, name: string): TtRuleInput {
  return { ...blankTtRule(tp.scope), ...JSON.parse(JSON.stringify(tp.rule)), name, template: tp.key };
}

/* ── Share codes (Import / Export) ─────────────────────────────── */

const SHARE_PREFIX = "NLRULE1.";
export function ttExportCode(r: TtRuleInput): string {
  const { targets: _t, ...rest } = r;
  const json = JSON.stringify({ v: 1, engine: "ads", ...rest });
  const b64 = typeof window === "undefined" ? Buffer.from(json, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(json)));
  return SHARE_PREFIX + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function ttImportCode(code: string): TtRuleInput {
  const s = code.trim();
  if (!s.startsWith(SHARE_PREFIX)) bad("Kod kongsi tidak sah.");
  let json: any;
  try {
    const b64 = s.slice(SHARE_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
    const txt = typeof window === "undefined" ? Buffer.from(b64, "base64").toString("utf8") : decodeURIComponent(escape(atob(b64)));
    json = JSON.parse(txt);
  } catch {
    bad("Kod kongsi tidak sah.");
  }
  if (json?.v !== 1 || json?.engine !== "ads") bad("Kod kongsi ini dari versi atau enjin lain.");
  return cleanTtRule({ ...json, targets: { advertiser_ids: [] } });
}

/* ── Smart Generate (deterministic, Standard Ads; AdRate's 4 inputs) ── */

export type TtSmartInput = { max_cpa: number; max_cpc: number; zero_cap: number; test_budget: number };
export function ttSmartGenerate(i: TtSmartInput, advertiser_ids: string[]): TtRuleInput[] {
  if (!(i.max_cpa > 0) || !(i.max_cpc > 0) || !(i.zero_cap > 0) || !(i.test_budget > 0)) bad("Isi keempat-empat nombor (lebih daripada 0).");
  if (i.zero_cap > i.max_cpa) bad("Had belanja ad group tanpa penukaran mesti ≤ CPA maksimum.");
  const base = (name: string, scope: TtScope, extra: Partial<TtRuleInput>): TtRuleInput => ({
    ...blankTtRule(scope), name, status_filter: DND, targets: { advertiser_ids }, template: "smart_generate", ...extra,
  });
  const out: TtRuleInput[] = [
    base("Henti sementara ad group tanpa penukaran", "adgroup", {
      trigger_mode: "repeat", check_interval_min: 30,
      branches: [one(AND(c("spend", "greater_or_equal", i.zero_cap, "today"), c("conversion", "equal", 0, "today")), [{ code: "DISABLE" }])],
    }),
    base("Henti sementara ad group CPA melebihi had", "adgroup", {
      trigger_mode: "stop_once_daily", check_interval_min: 60,
      branches: [one(AND(c("conversion", "greater_or_equal", 1, "today"), c("cpa", "greater", i.max_cpa, "today")), [{ code: "DISABLE" }])],
    }),
    base("Henti sementara iklan CPC tinggi", "ad", {
      trigger_mode: "stop_once_daily", check_interval_min: 60,
      branches: [one(AND(c("clicks", "greater_or_equal", 20, "today"), c("cpc", "greater", i.max_cpc, "today")), [{ code: "DISABLE" }])],
    }),
    base("Uji & tapis kreatif", "ad", {
      trigger_mode: "repeat", check_interval_min: 60,
      branches: [one(AND(c("spend", "greater_or_equal", i.test_budget, "today"), c("conversion", "equal", 0, "today")), [{ code: "DISABLE" }])],
    }),
  ];
  return out.map((r) => cleanTtRule(r));
}
