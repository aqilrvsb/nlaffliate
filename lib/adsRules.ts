/**
 * Auto Rules (P2): the rule model shared by the editor (browser) and the engine (server). No DB here.
 *
 * Shape (AdRate parity spec §2.1 / §2.7):
 *   Rule → basic info (type, scope, trigger mode, check interval, effective window + time zone, priority)
 *        → targets: (ad account, store) pairs, each "all campaigns (new ones too)" or picked campaigns
 *        → branches[] in order; an object belongs to the FIRST branch whose conditions match.
 *          branch = condition group (AND / OR, nested groups) + actions[] + match mode (All / Any / Top N).
 *
 * Every label is Malay source text (an i18n key; lib/i18n/en-iklan.ts has the English).
 */
import { GMV_RULE_ACTIONS, type GmvActionScope } from "@/lib/gmvRuleActions";

export type RuleScope = GmvActionScope;
export type RuleType = "gmv_max_product" | "gmv_max_live";
export type TriggerMode = "repeat" | "stop_once_daily";
export type MatchMode = "all_match" | "any_match" | "top_n_match";
export type Gran = "daily" | "hourly";
export type WindowKey = "today" | "yesterday" | "last_2day" | "last_3day" | "last_7day" | "last_7day_tt" | "custom";
export type CompareKey = "value" | "todayVsYesterday" | "yesterdayVsDayBefore" | "sameDayLastWeek" | "last7VsPrev7" | "custom";
export type NumOp = "greater" | "greater_or_equal" | "less" | "less_or_equal" | "equal" | "not_equal";
export type StrOp = "like" | "not_like" | "str_equal" | "str_not_equal";
export type IdOp = "in" | "not_in";
export type EnumOp = "enum_equal" | "enum_not_equal";
export type Op = NumOp | StrOp | IdOp | EnumOp;

/** Days ago, inclusive: 0 = today in the ad account's time zone. */
export type DayRange = { from: number; to: number };

export type Cond = {
  metric: string;
  gran: Gran;
  window: WindowKey;
  custom?: DayRange | null;
  hours?: number | null;
  compare: CompareKey;
  /** Custom comparison: period A vs period B. */
  cmp_a?: DayRange | null;
  cmp_b?: DayRange | null;
  op: Op;
  value: number | string;
};
export type Group = { logic: "AND" | "OR"; items: (Cond | Group)[] };
export const isGroup = (x: Cond | Group): x is Group => !!x && Array.isArray((x as Group).items);

export type SessionSchedule = "SCHEDULE_FROM_NOW" | "SCHEDULE_START_END";
export type HeatMode = "set" | "inc$" | "inc%" | "dec$" | "dec%";
/** Session length unit ("for N minutes / hours / days"); rules saved before it are days. */
export type DurUnit = "min" | "hour" | "day";
/** Creative-level rates TikTok gives per day (percent), synced into tiktok_gmv_creative_daily; rules average them over
 *  a window weighted by product impressions. */
export const CRE_RATES = [
  "ad_conversion_rate", "ad_video_view_rate_2s", "ad_video_view_rate_6s", "ad_video_view_rate_p25",
  "ad_video_view_rate_p50", "ad_video_view_rate_p75", "ad_video_view_rate_p100",
] as const;
/** Copy & Rebuild: the copy's ROI target — the source's, a set value, or the source's changed by a percent. */
export type CopyRoiMode = "same" | "set" | "pct";
export const COPY_ROI_SET: [number, number] = [0.1, 100];
export const COPY_ROI_PCT: [number, number] = [-90, 300];

/** The copy's ROI target (1 decimal), or null when the source's is unknown and the mode needs it. */
export function copyRoas(source: number | null, mode: CopyRoiMode | null | undefined, value: number | null | undefined): number | null {
  const r1 = (x: number) => Math.round(x * 10) / 10;
  if (mode === "set" && value != null) return r1(value);
  if (source == null || !(source > 0)) return null;
  if (mode === "pct" && value != null) return Math.max(0.1, r1(source * (1 + value / 100)));
  return r1(source);
}
export const DUR_LIMITS: Record<DurUnit, [number, number]> = { min: [15, 1440], hour: [1, 720], day: [1, 365] };
const DUR_MS: Record<DurUnit, number> = { min: 60_000, hour: 3_600_000, day: 86_400_000 };
/** A session action's length in ms (Start & End only), or null when it runs on. */
export function durMs(a: Pick<Action, "schedule" | "days" | "dur_unit">): number | null {
  if (a.schedule !== "SCHEDULE_START_END" || !a.days) return null;
  return a.days * DUR_MS[a.dur_unit ?? "day"];
}
export type Action = {
  code: string;
  /** budget / ROI amount or percent; heating "increase by" amount or percent. */
  value?: number | null;
  /** Sessions: budget (min 10), schedule, duration amount (in dur_unit; days when it is unset). */
  budget?: number | null;
  schedule?: SessionSchedule | null;
  days?: number | null;
  dur_unit?: DurUnit | null;
  /** Update Heating Session mode. */
  heat_mode?: HeatMode | null;
  /** Copy & Rebuild: protection days (≥ 1); the copy's ROI target (value = the set target or the % change). */
  protect_days?: number | null;
  roi_mode?: CopyRoiMode | null;
};
export type TopN = { count: number; metric: string; window: WindowKey; gran?: Gran; hours?: number | null; custom?: DayRange | null; order: "desc" | "asc" };
export type Branch = { conditions: Group; actions: Action[]; match: MatchMode; top_n?: TopN | null };
/** One (ad account, store) of a rule: every campaign of the rule's type in that store (new ones too), or picked ones. */
export type TargetPair = { advertiser_id: string; store_id: string; all: boolean; campaign_ids: string[] };
/** Saved as { pairs }. Rules saved before multi-store targets have the single-pair fields (read by targetPairs). */
export type Targets = { pairs?: TargetPair[]; advertiser_id?: string | null; store_id?: string | null; campaign_ids?: string[] };

export type RuleInput = {
  name: string;
  rule_type: RuleType;
  scope: RuleScope;
  trigger_mode: TriggerMode;
  check_interval_min: number;
  effective_start: string | null;
  effective_end: string | null;
  timezone: string;
  priority: number;
  targets: Targets;
  unconditional: boolean;
  branches: Branch[];
  protect_roi: boolean;
  template?: string | null;
};

/* ── Scenarios (editor entry) ──────────────────────────────────── */

export const SCENARIOS: { scope: RuleScope; label: string; text: string; live: boolean; product: boolean }[] = [
  { scope: "campaign", label: "Pengoptimuman Kempen", text: "Henti sementara, ubah bajet atau ROI target kempen ikut prestasi.", live: true, product: true },
  { scope: "product", label: "Boost Produk", text: "Mula atau tamatkan Max Delivery bagi produk dalam kempen Product.", live: false, product: true },
  { scope: "creative", label: "Pengurusan Kreatif", text: "Buang, pulihkan atau panaskan (heating) video dalam kempen Product.", live: false, product: true },
  { scope: "live_room", label: "Pencetus Bilik LIVE", text: "Bertindak ke atas kempen LIVE ikut prestasi bilik LIVE.", live: true, product: false },
];
export const SCOPE_LABEL: Record<RuleScope, string> = { campaign: "Kempen", product: "Produk", creative: "Kreatif", live_room: "Bilik LIVE" };
/** Max picked campaigns per (ad account, store) pair (Target Scope Selection). "All campaigns" has no pick limit. */
export const SCOPE_MAX_CAMPAIGNS: Record<RuleScope, number> = { campaign: 10, product: 10, creative: 10, live_room: 10 };
/** Max (ad account, store) pairs one rule covers. */
export const MAX_PAIRS = 10;

/** The rule's (ad account, store) pairs, whichever shape it was saved in. */
export function targetPairs(t: Targets | null | undefined): TargetPair[] {
  if (!t) return [];
  if (Array.isArray(t.pairs)) return t.pairs.map((p) => ({
    advertiser_id: String(p?.advertiser_id ?? ""), store_id: String(p?.store_id ?? ""), all: !!p?.all,
    campaign_ids: Array.isArray(p?.campaign_ids) ? p.campaign_ids.map(String) : [],
  }));
  if (!t.advertiser_id && !t.store_id && !t.campaign_ids?.length) return [];
  return [{ advertiser_id: String(t.advertiser_id ?? ""), store_id: String(t.store_id ?? ""), all: false, campaign_ids: (t.campaign_ids ?? []).map(String) }];
}
/** A pair the engine can run: account + store chosen, and "all campaigns" or at least one campaign. */
export const pairReady = (p: TargetPair) => !!p.advertiser_id && !!p.store_id && (p.all || p.campaign_ids.length > 0);
/** Every pair is complete (and there is at least one): the rule can be switched on. */
export function targetsReady(t: Targets | null | undefined): boolean {
  const ps = targetPairs(t);
  return ps.length > 0 && ps.every(pairReady);
}
export const scopeTypes = (s: RuleScope): RuleType[] =>
  s === "campaign" ? ["gmv_max_product", "gmv_max_live"] : s === "live_room" ? ["gmv_max_live"] : ["gmv_max_product"];
export const TYPE_LABEL: Record<RuleType, string> = { gmv_max_product: "Product", gmv_max_live: "LIVE" };

/* ── Time ───────────────────────────────────────────────────────── */

export const WINDOWS: { key: WindowKey; label: string; range: DayRange | null; tip?: string }[] = [
  { key: "today", label: "Hari ini", range: { from: 0, to: 0 } },
  { key: "yesterday", label: "Semalam", range: { from: 1, to: 1 } },
  { key: "last_2day", label: "2 hari lepas (semalam + hari ini)", range: { from: 1, to: 0 } },
  { key: "last_3day", label: "3 hari lepas (2 hari lalu ~ hari ini)", range: { from: 2, to: 0 } },
  { key: "last_7day", label: "7 hari lepas (6 hari lalu ~ hari ini)", range: { from: 6, to: 0 } },
  { key: "last_7day_tt", label: "7 hari lepas (TikTok) (7 hari lalu ~ hari ini)", range: { from: 7, to: 0 }, tip: "Sama seperti papan pemuka TikTok." },
  { key: "custom", label: "Julat tersuai", range: null },
];
export const WINDOW_LABEL = Object.fromEntries(WINDOWS.map((w) => [w.key, w.label])) as Record<WindowKey, string>;

export const COMPARES: { key: CompareKey; label: string; a: DayRange | null; b: DayRange | null }[] = [
  { key: "value", label: "Ikut nilai", a: null, b: null },
  { key: "todayVsYesterday", label: "Hari ini vs semalam", a: { from: 0, to: 0 }, b: { from: 1, to: 1 } },
  { key: "yesterdayVsDayBefore", label: "Semalam vs kelmarin", a: { from: 1, to: 1 }, b: { from: 2, to: 2 } },
  { key: "sameDayLastWeek", label: "Semalam vs hari sama minggu lepas", a: { from: 1, to: 1 }, b: { from: 8, to: 8 } },
  { key: "last7VsPrev7", label: "7 hari lepas vs 7 hari sebelumnya", a: { from: 7, to: 1 }, b: { from: 14, to: 8 } },
  { key: "custom", label: "Perbandingan tersuai", a: null, b: null },
];
export const COMPARE_LABEL = Object.fromEntries(COMPARES.map((c) => [c.key, c.label])) as Record<CompareKey, string>;

/** Effective time zones (25, as AdRate) — Kuala Lumpur first and the default. */
export const TIMEZONES: { tz: string; label: string }[] = [
  { tz: "Asia/Kuala_Lumpur", label: "UTC+8 Kuala Lumpur" },
  { tz: "America/Los_Angeles", label: "UTC-8/-7 US Pacific" },
  { tz: "America/Denver", label: "UTC-7/-6 US Mountain" },
  { tz: "America/Chicago", label: "UTC-6/-5 US Central" },
  { tz: "America/Mexico_City", label: "UTC-6/-5 Mexico City" },
  { tz: "America/New_York", label: "UTC-5/-4 US Eastern" },
  { tz: "America/Sao_Paulo", label: "UTC-3 Brazil" },
  { tz: "UTC", label: "UTC+0 (GMT)" },
  { tz: "Europe/London", label: "UTC+0/+1 London" },
  { tz: "Africa/Lagos", label: "UTC+1 Lagos" },
  { tz: "Europe/Berlin", label: "UTC+1/+2 Berlin" },
  { tz: "Europe/Paris", label: "UTC+1/+2 Paris / Berlin" },
  { tz: "Africa/Cairo", label: "UTC+2 Cairo" },
  { tz: "Europe/Moscow", label: "UTC+3 Moscow" },
  { tz: "Asia/Riyadh", label: "UTC+3 Riyadh" },
  { tz: "Asia/Dubai", label: "UTC+4 Dubai" },
  { tz: "Asia/Kolkata", label: "UTC+5:30 India" },
  { tz: "Asia/Bangkok", label: "UTC+7 Bangkok / Vietnam" },
  { tz: "Asia/Jakarta", label: "UTC+7 Jakarta" },
  { tz: "Asia/Manila", label: "UTC+8 Manila" },
  { tz: "Asia/Shanghai", label: "UTC+8 China Standard Time" },
  { tz: "Asia/Singapore", label: "UTC+8 Singapore" },
  { tz: "Asia/Tokyo", label: "UTC+9 Japan" },
  { tz: "Asia/Seoul", label: "UTC+9 Korea" },
  { tz: "Australia/Sydney", label: "UTC+10/+11 Sydney" },
  { tz: "Pacific/Auckland", label: "UTC+12/+13 New Zealand" },
];
const TZ_SET = new Set(TIMEZONES.map((z) => z.tz));

/* ── Operators ──────────────────────────────────────────────────── */

export const NUM_OPS: { op: NumOp; sym: string }[] = [
  { op: "greater", sym: ">" }, { op: "greater_or_equal", sym: "≥" }, { op: "less", sym: "<" },
  { op: "less_or_equal", sym: "≤" }, { op: "equal", sym: "=" }, { op: "not_equal", sym: "≠" },
];
export const STR_OPS: { op: StrOp; label: string }[] = [
  { op: "like", label: "Mengandungi" }, { op: "not_like", label: "Tidak mengandungi" },
  { op: "str_equal", label: "Sama dengan" }, { op: "str_not_equal", label: "Tidak sama dengan" },
];
export const ID_OPS: { op: IdOp; label: string }[] = [{ op: "in", label: "Dalam" }, { op: "not_in", label: "Tiada dalam" }];
export const ENUM_OPS: { op: EnumOp; label: string }[] = [{ op: "enum_equal", label: "Sama dengan" }, { op: "enum_not_equal", label: "Tidak sama dengan" }];
export const OP_SYM: Record<string, string> = {
  ...Object.fromEntries(NUM_OPS.map((o) => [o.op, o.sym])),
};

/* ── Metrics ────────────────────────────────────────────────────── */

export type MetricKind = "money" | "count" | "ratio" | "pct" | "hours" | "name" | "id" | "enum";
export type MetricDef = {
  key: string; label: string; kind: MetricKind; scopes: RuleScope[];
  /** Campaign scope only: which campaign types have it (default both). */
  types?: ("PRODUCT" | "LIVE")[];
  /** Takes a time window (performance metric). Attributes (budget, status, name…) do not. */
  windowed: boolean;
  enum?: { value: string; label: string }[];
  /** Additive (sums over days / rows) — used for the % change of comparisons and Top N. */
  group: "perf" | "live" | "shops" | "creative" | "attr" | "pc" | "heat";
  /** TikTok does not provide it yet: shown disabled in the picker; a condition on it never matches. */
  unavailable?: boolean;
  tip?: string;
};

const PERF: RuleScope[] = ["campaign", "product", "creative", "live_room"];
/** Rules read the synced tables only; these metrics are not stored by the sync yet. */
export const NOT_SYNCED_TIP = "Metrik ini belum disimpan oleh segerak kami. Peraturan hanya membaca data yang sudah disegerak, jadi syarat ini belum boleh digunakan.";
/** LIVE metrics TikTok gives in the GMV Max report (v1.3): rules read them from the report itself, per day. */
export const LIVE_REPORT_TIP = "Dibaca terus daripada laporan GMV Max TikTok — tempoh harian sahaja (bukan ikut jam).";
const CAMP_ROOM: RuleScope[] = ["campaign", "live_room"];
const CRE_RATE_TIP = "Kadar harian dari TikTok; untuk tempoh beberapa hari, purata berwajaran ikut tera iklan produk. Video tanpa tayangan dalam tempoh ini tidak dinilai.";
const LIVE_ONLY = ["LIVE"] as ("PRODUCT" | "LIVE")[];

export const CREATIVE_STATUSES: { value: string; label: string }[] = [
  { value: "IN_QUEUE", label: "Dalam giliran" }, { value: "LEARNING", label: "Belajar" },
  { value: "DELIVERING", label: "Sedang dihantar" }, { value: "NOT_DELIVERYING", label: "Tidak dihantar" },
  { value: "AUTHORIZATION_NEEDED", label: "Perlu kebenaran" }, { value: "EXCLUDED", label: "Dikecualikan" },
  { value: "UNAVAILABLE", label: "Tidak tersedia" }, { value: "REJECTED", label: "Ditolak" },
  { value: "NOT_ACTIVE", label: "Tidak aktif" },
];

export const METRICS: MetricDef[] = [
  { key: "cost", label: "Kos", kind: "money", scopes: PERF, windowed: true, group: "perf" },
  { key: "net_cost", label: "Kos bersih", kind: "money", scopes: ["campaign"], windowed: true, group: "perf" },
  { key: "orders", label: "Pesanan", kind: "count", scopes: PERF, windowed: true, group: "perf" },
  { key: "cost_per_order", label: "Kos setiap pesanan", kind: "money", scopes: PERF, windowed: true, group: "perf" },
  { key: "gross_revenue", label: "Hasil kasar", kind: "money", scopes: PERF, windowed: true, group: "perf" },
  { key: "roi", label: "ROI", kind: "ratio", scopes: PERF, windowed: true, group: "perf" },
  // Campaign attributes
  { key: "campaign_name", label: "Nama kempen", kind: "name", scopes: ["campaign"], windowed: false, group: "attr" },
  {
    key: "operation_status", label: "Status kempen", kind: "enum", scopes: ["campaign"], windowed: false, group: "attr",
    enum: [{ value: "ENABLE", label: "Aktif" }, { value: "DISABLE", label: "Berhenti" }],
  },
  { key: "budget", label: "Bajet", kind: "money", scopes: ["campaign"], windowed: false, group: "attr" },
  { key: "roas_bid", label: "ROI target", kind: "ratio", scopes: ["campaign"], windowed: false, group: "attr" },
  { key: "budget_usage_rate", label: "Kadar guna bajet (%)", kind: "pct", scopes: ["campaign"], windowed: false, group: "attr", tip: "Kos hari ini ÷ bajet harian × 100." },
  { key: "remaining_budget", label: "Baki bajet", kind: "money", scopes: ["campaign"], windowed: false, group: "attr", tip: "Bajet harian − kos hari ini." },
  { key: "target_roi_achievement", label: "Pencapaian ROI target (%)", kind: "pct", scopes: ["campaign"], windowed: true, group: "attr", tip: "ROI sebenar ÷ ROI target × 100." },
  { key: "running_hours", label: "Jam berjalan", kind: "hours", scopes: ["campaign"], windowed: false, group: "attr", tip: "Jam sejak masa mula kempen (schedule_start_time dari TikTok)." },
  // Product card (Product campaigns): item "-1" of the creative report
  { key: "product_card_cost", label: "Kos Product Card", kind: "money", scopes: ["campaign"], types: ["PRODUCT"], windowed: true, group: "pc" },
  { key: "product_card_orders", label: "Pesanan Product Card", kind: "count", scopes: ["campaign"], types: ["PRODUCT"], windowed: true, group: "pc" },
  { key: "product_card_cpa", label: "CPA Product Card", kind: "money", scopes: ["campaign"], types: ["PRODUCT"], windowed: true, group: "pc" },
  { key: "product_card_roi", label: "ROI Product Card", kind: "ratio", scopes: ["campaign"], types: ["PRODUCT"], windowed: true, group: "pc" },
  { key: "product_card_cost_share", label: "Bahagian kos Product Card (%)", kind: "pct", scopes: ["campaign"], types: ["PRODUCT"], windowed: true, group: "pc" },
  // LIVE
  { key: "live_views", label: "Tontonan LIVE", kind: "count", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "live" },
  { key: "cost_per_live_view", label: "Kos setiap tontonan LIVE", kind: "money", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "live" },
  { key: "10_second_live_views", label: "Tontonan LIVE 10s", kind: "count", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "live", tip: LIVE_REPORT_TIP },
  { key: "cost_per_10_second_live_view", label: "Kos setiap tontonan LIVE 10s", kind: "money", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "live", tip: LIVE_REPORT_TIP },
  { key: "live_follows", label: "Ikutan LIVE", kind: "count", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "live", tip: LIVE_REPORT_TIP },
  { key: "all_shops_orders", label: "Pesanan semua kedai", kind: "count", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "shops", tip: LIVE_REPORT_TIP },
  { key: "all_shops_gross_revenue", label: "Hasil semua kedai", kind: "money", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "shops", tip: LIVE_REPORT_TIP },
  { key: "all_shops_roi", label: "ROI semua kedai", kind: "ratio", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "shops", tip: LIVE_REPORT_TIP },
  { key: "all_shops_cost_per_order", label: "Kos setiap pesanan semua kedai", kind: "money", scopes: CAMP_ROOM, types: LIVE_ONLY, windowed: true, group: "shops", tip: LIVE_REPORT_TIP },
  {
    key: "live_status", label: "Status LIVE", kind: "enum", scopes: ["live_room"], windowed: false, group: "attr",
    enum: [{ value: "ONGOING", label: "Sedang LIVE" }, { value: "END", label: "Tamat" }],
  },
  // Creative
  { key: "product_impressions", label: "Tera iklan produk", kind: "count", scopes: ["creative"], windowed: true, group: "creative" },
  { key: "product_clicks", label: "Klik iklan produk", kind: "count", scopes: ["creative"], windowed: true, group: "creative" },
  { key: "product_click_rate", label: "Kadar klik iklan produk (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative" },
  { key: "ad_conversion_rate", label: "Kadar penukaran iklan (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_2s", label: "Kadar tontonan video 2s (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_6s", label: "Kadar tontonan video 6s (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_p25", label: "Kadar tontonan video 25% (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_p50", label: "Kadar tontonan video 50% (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_p75", label: "Kadar tontonan video 75% (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "ad_video_view_rate_p100", label: "Kadar tonton habis video (%)", kind: "pct", scopes: ["creative"], windowed: true, group: "creative", tip: CRE_RATE_TIP },
  { key: "creative_id", label: "ID kreatif", kind: "id", scopes: ["creative"], windowed: false, group: "attr" },
  { key: "post_age_hours", label: "Umur post (jam)", kind: "hours", scopes: ["creative"], windowed: false, group: "attr" },
  { key: "creative_delivery_status", label: "Status penghantaran kreatif", kind: "enum", scopes: ["creative"], windowed: false, group: "attr", enum: CREATIVE_STATUSES },
  {
    key: "has_heat_session", label: "Status sesi heating", kind: "enum", scopes: ["creative"], windowed: false, group: "heat",
    enum: [{ value: "true", label: "Di-boost" }, { value: "false", label: "Tidak di-boost" }],
  },
  { key: "heat_budget", label: "Bajet heating", kind: "money", scopes: ["creative"], windowed: false, group: "heat" },
  { key: "heat_duration_hours", label: "Tempoh heating (jam)", kind: "hours", scopes: ["creative"], windowed: false, group: "heat" },
  { key: "heat_spend_today", label: "Belanja heating hari ini", kind: "money", scopes: ["creative"], windowed: false, group: "heat", unavailable: true },
  { key: "heat_budget_usage_rate", label: "Guna bajet heating hari ini (%)", kind: "pct", scopes: ["creative"], windowed: false, group: "heat", unavailable: true },
];
export const METRIC = Object.fromEntries(METRICS.map((m) => [m.key, m])) as Record<string, MetricDef>;
export const UNAVAILABLE_TIP = "TikTok belum memberikan data ini melalui API — syarat ini tidak akan dipenuhi.";

/** Metrics offered for one scope + campaign type. */
export function metricsFor(scope: RuleScope, type: RuleType): MetricDef[] {
  const t = type === "gmv_max_live" ? "LIVE" : "PRODUCT";
  return METRICS.filter((m) => m.scopes.includes(scope) && (!m.types || scope !== "campaign" && scope !== "live_room" || m.types.includes(t)));
}
/**
 * "Last N hours" (hour buckets): which metrics have hourly data per scope.
 *  - campaign: TikTok's hourly report (LIVE: tiktok_live_hourly; Product: tiktok_gmv_hourly, campaign rows);
 *  - product:  tiktok_gmv_hourly per product (filled for campaigns a rule watches hourly);
 *  - live_room: room total now − room total at the window start (room snapshots, no extra TikTok call);
 *  - creative: none — TikTok refuses stat_time_hour with item_id.
 * Ratios are rebuilt from the summed parts of the window (ROI = ΣGMV ÷ Σcost, cost per order = Σcost ÷ Σorders).
 */
const HOUR_BASE = ["cost", "orders", "cost_per_order", "gross_revenue", "roi"];
export function hourlyMetrics(scope: RuleScope, type: RuleType): Set<string> {
  if (scope === "creative") return new Set();
  const s = new Set(HOUR_BASE);
  if (scope === "campaign") s.add("target_roi_achievement");
  if ((scope === "campaign" && type === "gmv_max_live") || scope === "live_room") { s.add("live_views"); s.add("cost_per_live_view"); }
  return s;
}
/** Whether "Ikut jam" is offered: for the scope at all (no metric), or for one metric. */
export const hourlyOk = (scope: RuleScope, type: RuleType, metric?: string) =>
  metric ? hourlyMetrics(scope, type).has(metric) : hourlyMetrics(scope, type).size > 0;

/* ── Actions ────────────────────────────────────────────────────── */

export const ACTION_LABEL = Object.fromEntries(GMV_RULE_ACTIONS.map((a) => [a.code, a.label])) as Record<string, string>;
/** Codes offered in the editor per scope (the heat_budget:* codes are log codes of "Update Heating Session"). */
export function actionsFor(scope: RuleScope, type: RuleType): string[] {
  return GMV_RULE_ACTIONS
    .filter((a) => a.scopes.includes(scope) && !a.code.startsWith("heat_budget:"))
    .filter((a) => a.code !== "campaign:copy_rebuild" || (scope === "campaign" && type === "gmv_max_product"))
    .map((a) => a.code);
}
export const VALUE_ACTIONS = new Set(["budget:inc:$", "budget:inc:%", "budget:dec:$", "budget:dec:%", "budget:set:$", "roas:set", "roas:inc:$", "roas:inc:%", "roas:dec:$", "roas:dec:%"]);
export const SESSION_CREATE = new Set(["product_session:create_no_bid", "creative_session:create_heat"]);
export const PAUSE_ACTIONS = new Set(["DISABLE", "DELETE", "creative:remove"]);
/** Actions that can void today's ROI protection (amber note in the editor). */
export const ROI_RISK_ACTIONS = new Set(["DISABLE", "DELETE", "roas:set", "roas:inc:$", "roas:inc:%", "roas:dec:$", "roas:dec:%", "product_session:create_no_bid", "campaign:copy_rebuild"]);
const INCREASE_ACTIONS = new Set(["budget:inc:$", "budget:inc:%", "roas:inc:$", "roas:inc:%"]);

/* ── Validation ─────────────────────────────────────────────────── */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^(\d{5,25}|DEMO-[A-Z0-9]+(-[A-Z0-9]+)*)$/;
const MAX_BRANCHES = 10, MAX_ACTIONS = 5, MAX_CONDS = 20, MAX_DEPTH = 3;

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

export class RuleError extends Error {
  constructor(message: string, public params?: Record<string, string | number>) { super(message); }
}
const bad = (m: string, p?: Record<string, string | number>): never => { throw new RuleError(m, p); };

function cleanCond(raw: any, scope: RuleScope, type: RuleType): Cond {
  const m = METRIC[String(raw?.metric ?? "")];
  if (!m || !metricsFor(scope, type).includes(m)) bad("Metrik syarat tidak sah untuk skop ini.");
  const gran: Gran = raw?.gran === "hourly" ? "hourly" : "daily";
  if (gran === "hourly" && (!m.windowed || !hourlyOk(scope, type, m.key)))
    bad(scope === "creative" ? "Ikut jam tidak tersedia untuk Kreatif — TikTok tidak memberi data ikut jam bagi setiap video."
      : "Ikut jam tidak tersedia untuk metrik ini — pilih Harian.");
  const window: WindowKey = WINDOWS.some((w) => w.key === raw?.window) ? raw.window : "today";
  const compare: CompareKey = COMPARES.some((c) => c.key === raw?.compare) ? raw.compare : "value";
  const c: Cond = { metric: m.key, gran, window, compare, op: "greater", value: 0 };
  if (m.windowed && gran === "daily" && compare === "value" && window === "custom") {
    // 60 days: creative rows are read day by day for that long (data diet, lib/creativeWindow.ts).
    const cr = range(raw?.custom, 1, 60);
    if (!cr || cr.to > 3) bad("Julat tersuai: dari 1–60 hari lalu, hingga 0–3 hari lalu.");
    c.custom = cr;
  }
  if (gran === "hourly") {
    c.hours = intIn(raw?.hours, 1, 24) ?? 3;
    c.compare = "value";
  }
  if (!m.windowed && compare !== "value") c.compare = "value";
  if (c.compare === "custom") {
    c.cmp_a = range(raw?.cmp_a, 0, 60);
    c.cmp_b = range(raw?.cmp_b, 0, 60);
    if (!c.cmp_a || !c.cmp_b) bad("Perbandingan tersuai: isi tempoh A dan B (hari lalu).");
  }
  const op = String(raw?.op ?? "");
  if (m.kind === "name") {
    if (!STR_OPS.some((o) => o.op === op)) bad("Operator nama tidak sah.");
    const v = String(raw?.value ?? "").trim();
    if (!v || v.length > 200) bad("Isi teks nama (maksimum 200 aksara).");
    return { ...c, op: op as StrOp, value: v };
  }
  if (m.kind === "id") {
    if (!ID_OPS.some((o) => o.op === op)) bad("Operator ID tidak sah.");
    const ids = String(raw?.value ?? "").split(/[\s,]+/).filter(Boolean);
    if (!ids.length || ids.length > 200 || ids.some((x) => !ID.test(x))) bad("Senarai ID tidak sah (pisahkan dengan koma).");
    return { ...c, op: op as IdOp, value: ids.join(",") };
  }
  if (m.kind === "enum") {
    if (!ENUM_OPS.some((o) => o.op === op)) bad("Operator status tidak sah.");
    const v = String(raw?.value ?? "");
    if (!m.enum!.some((e) => e.value === v)) bad("Pilih nilai status.");
    return { ...c, op: op as EnumOp, value: v };
  }
  if (!NUM_OPS.some((o) => o.op === op)) bad("Operator tidak sah.");
  const v = num(raw?.value);
  if (v === null || Math.abs(v) > 1e9) bad("Isi nilai ambang (nombor).");
  return { ...c, op: op as NumOp, value: v as number };
}

function cleanGroup(raw: any, scope: RuleScope, type: RuleType, depth: number, count: { n: number }): Group {
  if (depth > MAX_DEPTH) bad("Kumpulan syarat terlalu dalam (maksimum 3 aras).");
  const logic = raw?.logic === "OR" ? "OR" : "AND";
  const items: (Cond | Group)[] = [];
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    if (Array.isArray(it?.items)) {
      const g = cleanGroup(it, scope, type, depth + 1, count);
      if (g.items.length) items.push(g);
    } else {
      if (++count.n > MAX_CONDS) bad("Terlalu banyak syarat (maksimum 20 bagi setiap cabang).");
      items.push(cleanCond(it, scope, type));
    }
  }
  return { logic, items };
}

/** Every condition in a group, flattened. */
export function condsOf(g: Group): Cond[] {
  return g.items.flatMap((x) => (isGroup(x) ? condsOf(x) : [x]));
}

function cleanAction(raw: any, scope: RuleScope, type: RuleType): Action {
  const code = String(raw?.code ?? "");
  if (!actionsFor(scope, type).includes(code)) bad("Tindakan tidak sah untuk skop ini.");
  const a: Action = { code };
  if (VALUE_ACTIONS.has(code)) {
    const v = num(raw?.value);
    if (v === null || v <= 0 || v > 1e9) bad("Isi nilai tindakan (lebih daripada 0).");
    if (code.endsWith(":%") && (v as number) > 1000) bad("Peratus maksimum 1000%.");
    a.value = v;
  }
  if (SESSION_CREATE.has(code) || code === "product_session:update_no_bid" || (code === "creative_session:update_heat" && raw?.heat_mode === "set")) {
    const b = num(raw?.budget ?? 50);
    if (b === null || b < 10 || b > 1e9) bad("Bajet sesi minimum 10.");
    a.budget = b;
    a.schedule = raw?.schedule === "SCHEDULE_START_END" ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW";
    if (a.schedule === "SCHEDULE_START_END") {
      const unit: DurUnit = raw?.dur_unit === "min" || raw?.dur_unit === "hour" ? raw.dur_unit : "day";
      const [lo, hi] = DUR_LIMITS[unit];
      a.dur_unit = unit;
      a.days = intIn(raw?.days, lo, hi);
      if (a.days === null) bad(unit === "min" ? "Tempoh sesi mesti 15–1440 minit." : unit === "hour" ? "Tempoh sesi mesti 1–720 jam." : "Tempoh sesi mesti 1–365 hari.");
    }
  }
  if (code === "creative_session:update_heat") {
    const mode: HeatMode = ["set", "inc$", "inc%", "dec$", "dec%"].includes(raw?.heat_mode) ? raw.heat_mode : "inc%";
    a.heat_mode = mode;
    if (mode !== "set") {
      const v = num(raw?.value ?? (mode === "inc%" ? 15 : null));
      if (v === null || v <= 0 || (mode.endsWith("%") && v > 1000)) bad("Isi nilai perubahan bajet heating.");
      a.value = v;
    }
  }
  if (code === "campaign:copy_rebuild") {
    a.protect_days = intIn(raw?.protect_days ?? 3, 1, 90);
    if (a.protect_days === null) bad("Hari perlindungan mesti 1–90.");
    const m: CopyRoiMode = raw?.roi_mode === "set" || raw?.roi_mode === "pct" ? raw.roi_mode : "same";
    a.roi_mode = m;
    if (m === "set") {
      const v = num(raw?.value);
      if (v === null || v < COPY_ROI_SET[0] || v > COPY_ROI_SET[1]) bad("ROI target salinan mesti 0.1–100.");
      a.value = Math.round((v as number) * 10) / 10;
    } else if (m === "pct") {
      const v = intIn(raw?.value, COPY_ROI_PCT[0], COPY_ROI_PCT[1]);
      if (v === null || v === 0) bad("Perubahan ROI target mesti nombor bulat -90% hingga +300% (bukan 0).");
      a.value = v;
    }
  }
  return a;
}

/** Validate + normalise a rule from the editor / an import. Throws RuleError (shown to the user). */
export function cleanRule(raw: any): RuleInput {
  const scope = (["campaign", "product", "creative", "live_room"] as RuleScope[]).find((s) => s === raw?.scope) ?? bad("Skop tidak sah.");
  const rule_type: RuleType = raw?.rule_type === "gmv_max_live" ? "gmv_max_live" : "gmv_max_product";
  if (!scopeTypes(scope).includes(rule_type)) bad("Jenis kempen ini tidak disokong untuk skop ini.");
  const name = String(raw?.name ?? "").trim();
  if (!name || name.length > 120) bad("Isi nama peraturan (maksimum 120 aksara).");
  const trigger_mode: TriggerMode = raw?.trigger_mode === "stop_once_daily" ? "stop_once_daily" : "repeat";
  const check_interval_min = intIn(raw?.check_interval_min, 10, 1440) ?? bad("Selang semakan mesti 10–1440 minit.");
  const es = raw?.effective_start ? String(raw.effective_start) : null;
  const ee = raw?.effective_end ? String(raw.effective_end) : null;
  if ((es && !HHMM.test(es)) || (ee && !HHMM.test(ee))) bad("Masa berkuat kuasa mesti HH:MM.");
  const timezone = TZ_SET.has(raw?.timezone) ? String(raw.timezone) : "Asia/Kuala_Lumpur";
  const priority = intIn(raw?.priority ?? 0, 0, 999) ?? bad("Keutamaan mesti 0–999.");
  const unconditional = scope === "campaign" && !!raw?.unconditional;

  const rawPairs = targetPairs(raw?.targets ?? {});
  if (rawPairs.length > MAX_PAIRS) bad("Maksimum {n} akaun iklan & kedai bagi setiap peraturan.", { n: MAX_PAIRS });
  const pairs: TargetPair[] = [];
  const seen = new Set<string>();
  for (const p of rawPairs) {
    // A row with no account chosen yet is dropped; a chosen account without campaigns is kept (the rule cannot be switched on).
    if (!p.advertiser_id && !p.store_id) continue;
    if (!ID.test(p.advertiser_id) || !ID.test(p.store_id)) bad("Sasaran tidak sah.");
    const key = `${p.advertiser_id}:${p.store_id}`;
    if (seen.has(key)) bad("Akaun iklan & kedai yang sama dipilih dua kali.");
    seen.add(key);
    const cids = p.all ? [] : [...new Set(p.campaign_ids)];
    if (cids.some((c) => !ID.test(c))) bad("ID kempen sasaran tidak sah.");
    if (cids.length > SCOPE_MAX_CAMPAIGNS[scope]) bad("Terlalu banyak kempen untuk skop ini.");
    pairs.push({ advertiser_id: p.advertiser_id, store_id: p.store_id, all: p.all, campaign_ids: cids });
  }
  const targets: Targets = { pairs };

  const rawBranches: any[] = Array.isArray(raw?.branches) ? raw.branches : [];
  if (!rawBranches.length) bad("Tambah sekurang-kurangnya satu cabang.");
  if (rawBranches.length > MAX_BRANCHES) bad("Maksimum 10 cabang.");
  const branches: Branch[] = rawBranches.map((b, i) => {
    const conditions = unconditional ? { logic: "AND" as const, items: [] } : cleanGroup(b?.conditions, scope, rule_type, 1, { n: 0 });
    if (!unconditional && !condsOf(conditions).length) bad("Cabang {n}: tambah sekurang-kurangnya satu syarat.", { n: i + 1 });
    const acts: any[] = Array.isArray(b?.actions) ? b.actions : [];
    if (!acts.length) bad("Setiap cabang perlu sekurang-kurangnya satu tindakan.");
    if (acts.length > MAX_ACTIONS) bad("Maksimum 5 tindakan bagi setiap cabang.");
    const actions = acts.map((a) => cleanAction(a, scope, rule_type));
    let match: MatchMode = ["all_match", "any_match", "top_n_match"].includes(b?.match) ? b.match : "all_match";
    if (unconditional) match = "all_match";
    let top_n: TopN | null = null;
    if (match === "top_n_match") {
      const count = intIn(b?.top_n?.count, 1, 100) ?? bad("Bilangan Top N mesti 1–100.");
      const metric = String(b?.top_n?.metric ?? "");
      const win: WindowKey = WINDOWS.some((w) => w.key === b?.top_n?.window) ? b.top_n.window : "today";
      const gran: Gran = b?.top_n?.gran === "hourly" ? "hourly" : "daily";
      const md = METRIC[metric];
      const used = condsOf(conditions).find((c) => c.metric === metric && c.compare === "value" &&
        (!md?.windowed || (c.gran === gran && (gran === "hourly" || c.window === win))));
      if (!used || !md || ["name", "id", "enum"].includes(md.kind))
        bad("Metrik susunan Top N mesti metrik dan julat masa yang sudah digunakan dalam syarat.");
      top_n = { count, metric, window: win, gran, hours: used!.hours ?? null, custom: used!.custom ?? null, order: b?.top_n?.order === "asc" ? "asc" : "desc" };
    }
    return { conditions, actions, match, top_n };
  });
  return {
    name, rule_type, scope, trigger_mode, check_interval_min, effective_start: es, effective_end: ee, timezone, priority,
    targets, unconditional, branches, protect_roi: raw?.protect_roi !== false, template: typeof raw?.template === "string" ? raw.template.slice(0, 60) : null,
  };
}

/* ── Plain-language summary (BM keys, translated piece by piece) ── */

type T = (k: string, p?: Record<string, string | number>) => string;

export function condText(c: Cond, t: T): string {
  const m = METRIC[c.metric];
  const name = m ? t(m.label) : c.metric;
  if (!m) return name;
  if (m.kind === "name") return `${name} ${t(STR_OPS.find((o) => o.op === c.op)?.label ?? c.op).toLowerCase()} "${c.value}"`;
  if (m.kind === "id") return `${name} ${t(ID_OPS.find((o) => o.op === c.op)?.label ?? c.op).toLowerCase()} [${c.value}]`;
  if (m.kind === "enum") {
    const v = m.enum?.find((e) => e.value === String(c.value));
    return `${name} ${c.op === "enum_equal" ? "=" : "≠"} ${v ? t(v.label) : c.value}`;
  }
  const sym = OP_SYM[c.op] ?? c.op;
  if (c.compare !== "value") {
    const cmp = c.compare === "custom" && c.cmp_a && c.cmp_b
      ? t("A {a1}–{a2} hari lalu vs B {b1}–{b2} hari lalu", { a1: c.cmp_a.from, a2: c.cmp_a.to, b1: c.cmp_b.from, b2: c.cmp_b.to })
      : t(COMPARE_LABEL[c.compare]).toLowerCase();
    return t("Perubahan {m} {op} {v}% ({cmp})", { m: name, op: sym, v: c.value, cmp });
  }
  const pct = m.kind === "pct" ? "%" : "";
  if (!m.windowed) return `${name} ${sym} ${c.value}${pct}`;
  const win = c.gran === "hourly" ? ((c.hours ?? 3) === 1 ? t("1 jam lepas") : t("{n} jam lepas", { n: c.hours ?? 3 }))
    : c.window === "custom" && c.custom ? t("{a}–{b} hari lalu", { a: c.custom.from, b: c.custom.to })
    : t(WINDOW_LABEL[c.window]).replace(/\s*\(.*\)$/, "");
  return `${win} ${name} ${sym} ${c.value}${pct}`;
}

export function groupText(g: Group, t: T, top = true): string {
  const parts = g.items.map((x) => (isGroup(x) ? groupText(x, t, false) : condText(x, t)));
  const s = parts.join(g.logic === "OR" ? ` ${t("ATAU")} ` : ` ${t("DAN")} `);
  return top || parts.length < 2 ? s : `(${s})`;
}

/** "30 minit" / "1 jam" / "6 jam" / "2 hari". */
export function durText(a: Pick<Action, "days" | "dur_unit">, t: T): string {
  const n = a.days ?? 1;
  if (a.dur_unit === "min") return t("{n} minit", { n });
  if (a.dur_unit === "hour") return n === 1 ? t("1 jam") : t("{n} jam", { n });
  return n === 1 ? t("1 hari") : t("{n} hari", { n });
}

export function actionText(a: Action, t: T): string {
  const label = t(ACTION_LABEL[a.code] ?? a.code);
  if (VALUE_ACTIONS.has(a.code)) return `${label} (${a.value}${a.code.endsWith(":%") ? "%" : ""})`;
  if (SESSION_CREATE.has(a.code) || a.code === "product_session:update_no_bid")
    return `${label} (${t("bajet {b}", { b: a.budget ?? 50 })}${a.schedule === "SCHEDULE_START_END" ? `, ${durText(a, t)}` : ""})`;
  if (a.code === "creative_session:update_heat") {
    if (a.heat_mode === "set") return `${label} (${t("bajet {b}", { b: a.budget ?? 50 })}${a.schedule === "SCHEDULE_START_END" ? `, ${durText(a, t)}` : ""})`;
    const sign = a.heat_mode?.startsWith("inc") ? "+" : "−";
    return `${label} (${sign}${a.value}${a.heat_mode?.endsWith("%") ? "%" : ""})`;
  }
  if (a.code === "campaign:copy_rebuild") {
    const roi = a.roi_mode === "set" && a.value != null ? `, ${t("ROI target {v}", { v: a.value })}`
      : a.roi_mode === "pct" && a.value != null ? `, ${t("ROI target {v}%", { v: (a.value > 0 ? "+" : "") + a.value })}` : "";
    return `${label} (${t("perlindungan {n} hari", { n: a.protect_days ?? 3 })}${roi})`;
  }
  return label;
}

export function matchText(b: Branch, t: T): string {
  if (b.match === "any_match") return t("satu objek setiap semakan");
  if (b.match === "top_n_match" && b.top_n)
    return t("Top {n} ikut {m} ({o})", { n: b.top_n.count, m: t(METRIC[b.top_n.metric]?.label ?? b.top_n.metric), o: b.top_n.order === "desc" ? t("tinggi ke rendah") : t("rendah ke tinggi") });
  return "";
}

/** "Semak setiap 60 min (paling banyak sekali sehari bagi setiap sasaran): apabila …, Bajet + peratus (20)." */
export function ruleSummary(r: Pick<RuleInput, "check_interval_min" | "trigger_mode" | "branches" | "unconditional">, t: T): string {
  const head = r.trigger_mode === "stop_once_daily"
    ? t("Semak setiap {n} min (paling banyak sekali sehari bagi setiap sasaran)", { n: r.check_interval_min })
    : t("Semak setiap {n} min", { n: r.check_interval_min });
  const br = r.branches.map((b) => {
    const when = r.unconditional ? t("tanpa syarat") : t("apabila {c}", { c: groupText(b.conditions, t) });
    const m = matchText(b, t);
    return `${when}${m ? ` [${m}]` : ""}, ${b.actions.map((a) => actionText(a, t)).join(", ")}`;
  });
  if (!br.length) return `${head}: ${t("tiada syarat")}.`;
  const tail = r.branches.length > 1 ? ` ${t("(cabang dipadankan ikut susunan; padanan pertama dilaksana dan berhenti)")}` : "";
  return `${head}: ${br.join("; ")}.${tail}`;
}

/* ── Score (rule-based, 0–100; AdRate's "AI Score" slot) ──────── */

/** Actions to avoid while a campaign is still learning (first 3 days / under 50 orders). ROI-target moves are the
 *  usual guard rails (Cold-Start / Break-Even templates), so they are not counted. */
export const LEARNING_RISK_ACTIONS = new Set(["DISABLE", "DELETE", "budget:dec:$", "budget:dec:%", "budget:set:$", "campaign:copy_rebuild"]);

export function ruleScore(r: Pick<RuleInput, "branches" | "trigger_mode" | "check_interval_min" | "protect_roi" | "unconditional"> & { scope?: RuleScope }): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 100;
  const once = r.trigger_mode === "stop_once_daily";
  let noFloor = false, noOnce = false, noCap = false, fastRoi = false, roiOff = false, noLearn = false, noExcl = false;
  for (const b of r.branches) {
    const cs = r.unconditional ? [] : condsOf(b.conditions);
    const codes = b.actions.map((a) => a.code);
    const hasCostFloor = cs.some((c) => c.metric === "cost" && (c.op === "greater" || c.op === "greater_or_equal") && c.compare === "value");
    if (codes.some((c) => PAUSE_ACTIONS.has(c)) && !hasCostFloor) noFloor = true;
    if (codes.some((c) => INCREASE_ACTIONS.has(c))) {
      if (!once) noOnce = true;
      const capped = cs.some((c) => (c.metric === "budget" || c.metric === "roas_bid") && (c.op === "less" || c.op === "less_or_equal"));
      if (!capped) noCap = true;
    }
    if (cs.some((c) => c.metric === "roi" && c.window === "today" && c.gran === "daily") && r.check_interval_min < 30) fastRoi = true;
    if (!r.protect_roi && codes.some((c) => ROI_RISK_ACTIONS.has(c))) roiOff = true;
    if (r.scope === "campaign" && codes.some((c) => LEARNING_RISK_ACTIONS.has(c))) {
      // Guarded: campaign age of at least 72 hours (3 days), or at least 50 orders in some window.
      const aged = cs.some((c) => c.metric === "running_hours" && (c.op === "greater" || c.op === "greater_or_equal") && c.compare === "value" && Number(c.value) >= 72);
      const sold = cs.some((c) => c.metric === "orders" && (c.op === "greater" || c.op === "greater_or_equal") && c.compare === "value" && Number(c.value) >= 50);
      if (!aged && !sold) noLearn = true;
    }
    if (r.scope === "creative" && codes.includes("creative:remove")
      && !cs.some((c) => c.metric === "creative_delivery_status" && ((c.op === "enum_not_equal" && c.value === "EXCLUDED") || (c.op === "enum_equal" && c.value !== "EXCLUDED"))))
      noExcl = true;
  }
  if (noFloor) { score -= 25; reasons.push("Tiada had kos minimum sebelum tindakan henti sementara/buang — objek baharu boleh dihentikan sementara terlalu awal."); }
  if (noOnce) { score -= 20; reasons.push("Kenaikan bajet/ROI tanpa \"Sekali sehari bagi setiap sasaran\" — boleh naik berulang kali sehari."); }
  if (noCap) { score -= 20; reasons.push("Kenaikan tanpa syarat had (contoh: Bajet < X) — tiada siling."); }
  if (fastRoi) { score -= 15; reasons.push("ROI hari ini disemak kurang dari setiap 30 minit — angka awal hari masih tidak stabil."); }
  if (roiOff) { score -= 20; reasons.push("Lindungi ROI protection dimatikan untuk tindakan yang boleh menggugurkannya."); }
  if (noLearn) { score -= 10; reasons.push("Tiada semakan fasa pembelajaran — elak henti sementara / potong bajet dalam 3 hari pertama atau sebelum 50 pesanan (tambah Jam berjalan ≥ 72 atau Pesanan ≥ 50)."); }
  if (noExcl) { score -= 5; reasons.push("Tiada syarat \"Status penghantaran kreatif ≠ Dikecualikan\" — tambah supaya video yang sudah dibuang tidak dikira semula."); }
  if (!reasons.length) reasons.push("Tetapan peraturan kemas.");
  return { score: Math.max(0, score), reasons };
}

/* ── Templates (AdRate parity spec §2.4 defaults; the pause templates also wait out the 72-hour learning phase) ── */

const c = (metric: string, op: Op, value: number | string, window: WindowKey = "today"): Cond => ({ metric, gran: "daily", window, compare: "value", op, value });
const AND = (...items: Cond[]): Group => ({ logic: "AND", items });
const one = (conditions: Group, actions: Action[]): Branch => ({ conditions, actions, match: "all_match", top_n: null });

export type Template = {
  key: string; label: string; scope: RuleScope; rule_type: RuleType; roiNote: boolean;
  rule: Omit<RuleInput, "name" | "targets" | "timezone" | "effective_start" | "effective_end" | "priority" | "protect_roi" | "template">;
};
export const TEMPLATES: Template[] = [
  {
    key: "high_spend_low_roi_pause", label: "Henti sementara auto kos tinggi ROI rendah", scope: "campaign", rule_type: "gmv_max_product", roiNote: true,
    rule: { rule_type: "gmv_max_product", scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 30, unconditional: false,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("running_hours", "greater_or_equal", 72), c("cost", "greater", 50), c("roi", "less", 1)), [{ code: "DISABLE" }])] },
  },
  {
    key: "high_roi_budget_up", label: "Naik bajet auto ROI tinggi", scope: "campaign", rule_type: "gmv_max_product", roiNote: false,
    rule: { rule_type: "gmv_max_product", scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [one(AND(c("roi", "greater_or_equal", 3), c("orders", "greater_or_equal", 5), c("budget", "less", 500)), [{ code: "budget:inc:%", value: 20 }])] },
  },
  {
    key: "zero_order_cost_control", label: "Kawalan kos tanpa pesanan", scope: "campaign", rule_type: "gmv_max_product", roiNote: true,
    rule: { rule_type: "gmv_max_product", scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 30, unconditional: false,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("running_hours", "greater_or_equal", 72), c("cost", "greater_or_equal", 30), c("orders", "equal", 0)), [{ code: "DISABLE" }])] },
  },
  {
    key: "low_traffic_product_boost", label: "Boost produk trafik rendah", scope: "product", rule_type: "gmv_max_product", roiNote: true,
    rule: { rule_type: "gmv_max_product", scope: "product", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [one(AND(c("cost", "less", 20, "last_3day")), [{ code: "product_session:create_no_bid", budget: 50, schedule: "SCHEDULE_FROM_NOW" }])] },
  },
  {
    key: "creative_elimination", label: "Singkir kreatif kos tinggi penukaran rendah", scope: "creative", rule_type: "gmv_max_product", roiNote: false,
    rule: { rule_type: "gmv_max_product", scope: "creative", trigger_mode: "stop_once_daily", check_interval_min: 30, unconditional: false,
      branches: [one(AND(c("creative_delivery_status", "enum_not_equal", "EXCLUDED"), c("cost", "greater", 30), c("orders", "equal", 0)), [{ code: "creative:remove" }])] },
  },
  {
    key: "top_creative_heating", label: "Heating kreatif terbaik", scope: "creative", rule_type: "gmv_max_product", roiNote: false,
    rule: { rule_type: "gmv_max_product", scope: "creative", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [one(AND(c("roi", "greater_or_equal", 2), c("orders", "greater_or_equal", 3)), [{ code: "creative_session:create_heat", budget: 100, schedule: "SCHEDULE_FROM_NOW" }])] },
  },
  {
    key: "new_video_test_heating", label: "Heating ujian video baharu", scope: "creative", rule_type: "gmv_max_product", roiNote: false,
    rule: { rule_type: "gmv_max_product", scope: "creative", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [one(AND(c("post_age_hours", "less", 48), c("has_heat_session", "enum_equal", "false")), [{ code: "creative_session:create_heat", budget: 20, schedule: "SCHEDULE_FROM_NOW" }])] },
  },
  {
    key: "continuous_heating", label: "Heating berterusan", scope: "creative", rule_type: "gmv_max_product", roiNote: false,
    rule: { rule_type: "gmv_max_product", scope: "creative", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [
        one(AND(c("has_heat_session", "enum_equal", "false"), c("roi", "greater_or_equal", 2), c("orders", "greater_or_equal", 3)),
          [{ code: "creative_session:create_heat", budget: 50, schedule: "SCHEDULE_FROM_NOW" }]),
        one(AND(c("has_heat_session", "enum_equal", "true"), c("roi", "greater_or_equal", 2), c("orders", "greater_or_equal", 3),
          c("heat_budget", "less", 200), c("heat_duration_hours", "greater_or_equal", 6)),
          [{ code: "creative_session:update_heat", heat_mode: "inc%", value: 20 }]),
        one(AND(c("has_heat_session", "enum_equal", "true"), c("cost", "greater_or_equal", 30), c("roi", "less", 1)),
          [{ code: "creative_session:delete_heat" }]),
      ] },
  },
  {
    key: "cold_start_kickstart", label: "Kickstart kempen lambat bermula (cold start)", scope: "campaign", rule_type: "gmv_max_product", roiNote: true,
    rule: { rule_type: "gmv_max_product", scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 60, unconditional: false,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("running_hours", "greater", 6), c("cost", "less", 20), c("roas_bid", "greater", 2)),
        [{ code: "roas:dec:%", value: 5 }, { code: "notify:webhook" }])] },
  },
  {
    key: "break_even_breaker", label: "Pemutus litar pulang modal", scope: "campaign", rule_type: "gmv_max_product", roiNote: true,
    rule: { rule_type: "gmv_max_product", scope: "campaign", trigger_mode: "stop_once_daily", check_interval_min: 30, unconditional: false,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("cost", "greater", 400), c("roi", "less", 2), c("roas_bid", "less", 10)),
        [{ code: "roas:inc:%", value: 15 }, { code: "notify:webhook" }])] },
  },
  {
    key: "live_room_high_spend_low_roi_pause", label: "Henti sementara bilik LIVE kos tinggi ROI rendah", scope: "live_room", rule_type: "gmv_max_live", roiNote: true,
    rule: { rule_type: "gmv_max_live", scope: "live_room", trigger_mode: "stop_once_daily", check_interval_min: 15, unconditional: false,
      branches: [one(AND(c("cost", "greater", 100), c("roi", "less", 1)), [{ code: "DISABLE" }])] },
  },
];

/** A blank rule for one scenario. */
export function blankRule(scope: RuleScope): RuleInput {
  const rule_type: RuleType = scope === "live_room" ? "gmv_max_live" : "gmv_max_product";
  return {
    name: "", rule_type, scope, trigger_mode: "repeat", check_interval_min: 30, effective_start: null, effective_end: null,
    timezone: "Asia/Kuala_Lumpur", priority: 0, targets: { pairs: [] }, unconditional: false,
    branches: [one(AND(c("cost", "greater", 0)), [{ code: scope === "product" ? "notify:webhook" : scope === "creative" ? "creative:remove" : "DISABLE" }])],
    protect_roi: true, template: null,
  };
}
export function fromTemplate(tp: Template, name: string): RuleInput {
  return {
    ...blankRule(tp.scope), ...JSON.parse(JSON.stringify(tp.rule)), name, template: tp.key,
  };
}

/* ── Share codes (Import / Export) ─────────────────────────────── */

const SHARE_PREFIX = "NLRULE1.";
export function exportCode(r: RuleInput): string {
  const { targets: _t, ...rest } = r;
  const json = JSON.stringify({ v: 1, engine: "gmv_max", ...rest });
  const b64 = typeof window === "undefined" ? Buffer.from(json, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(json)));
  return SHARE_PREFIX + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function importCode(code: string): RuleInput {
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
  if (json?.v !== 1 || json?.engine !== "gmv_max") bad("Kod kongsi ini dari versi atau enjin lain.");
  return cleanRule({ ...json, targets: {} });
}

/* ── Smart Generate (deterministic, GMV Max) ───────────────────── */

export type SmartInput = {
  target_cpo: number; max_cpo: number; zero_cap: number; extra_budget: number; start_budget: number;
  creative?: { test_spend: number; remove_below_roi: number } | null;
};
export function smartGenerate(i: SmartInput, targets: Targets): RuleInput[] {
  const base = (name: string, scope: RuleScope, extra: Partial<RuleInput>): RuleInput => ({
    ...blankRule(scope), name, rule_type: "gmv_max_product", targets: { advertiser_id: targets.advertiser_id, store_id: targets.store_id, campaign_ids: (targets.campaign_ids ?? []).slice(0, SCOPE_MAX_CAMPAIGNS[scope]) },
    template: "smart_generate", ...extra,
  });
  const cap = Math.max(0, Math.round((i.start_budget * 3 - i.extra_budget) * 100) / 100);
  const out: RuleInput[] = [
    base("Henti sementara kos tanpa pesanan", "campaign", {
      trigger_mode: "stop_once_daily", check_interval_min: 30,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("cost", "greater_or_equal", i.zero_cap), c("orders", "equal", 0)), [{ code: "DISABLE" }])],
    }),
    base("Henti sementara kos setiap pesanan melebihi had", "campaign", {
      trigger_mode: "stop_once_daily", check_interval_min: 30,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("orders", "greater_or_equal", 1), c("cost_per_order", "greater", i.max_cpo)), [{ code: "DISABLE" }])],
    }),
    base("Tambah bajet kempen berprestasi", "campaign", {
      trigger_mode: "repeat", check_interval_min: 60,
      branches: [one(AND(c("operation_status", "enum_equal", "ENABLE"), c("orders", "greater_or_equal", 3), c("cost_per_order", "less_or_equal", i.target_cpo), c("budget", "less_or_equal", cap)),
        [{ code: "budget:inc:$", value: i.extra_budget }])],
    }),
    base("Set semula bajet tengah malam", "campaign", {
      trigger_mode: "stop_once_daily", check_interval_min: 30, unconditional: true, effective_start: "00:00", effective_end: "00:59",
      branches: [{ conditions: { logic: "AND", items: [] }, actions: [{ code: "budget:set:$", value: i.start_budget }], match: "all_match", top_n: null }],
    }),
  ];
  if (i.creative) {
    for (const cid of (targets.campaign_ids ?? []).slice(0, 10)) {
      out.push(base("Uji & tapis kreatif", "creative", {
        trigger_mode: "repeat", check_interval_min: 60, targets: { advertiser_id: targets.advertiser_id, store_id: targets.store_id, campaign_ids: [cid] },
        branches: [
          one(AND(c("creative_delivery_status", "enum_not_equal", "EXCLUDED"), c("cost", "greater_or_equal", i.creative.test_spend), c("roi", "less", i.creative.remove_below_roi)), [{ code: "creative:remove" }]),
          one(AND(c("creative_delivery_status", "enum_equal", "EXCLUDED"), c("roi", "greater", i.creative.remove_below_roi, "last_7day")), [{ code: "creative:add_back" }]),
        ],
      }));
    }
  }
  return out.map((r) => cleanRule(r));
}
