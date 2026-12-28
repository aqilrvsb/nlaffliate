import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { CTAS } from "@/lib/adsCtas";
import { adsWriteMode, adsWriteModeFor, scopeOk, writeGate, type Gate } from "@/lib/adsWrite";
import { brandLinks } from "@/lib/adsControl";

/**
 * "Run Iklan Smart+": Upgraded Smart+ campaigns (non-Shop objectives — they cannot sell TikTok
 * Shop products; that is GMV Max). Read side + action planning; lib/adsWrite.ts runs (or, in
 * dry_run, rehearses) every write.
 *
 * Reads (need the token's Smart+ scope; demo brands get generated sample data):
 *   GET /smart_plus/campaign/get/  · /smart_plus/adgroup/get/  · /smart_plus/ad/get/
 *   GET /report/integrated/get/    BASIC, AUCTION_CAMPAIGN / AUCTION_ADGROUP (today, 7 days)
 *   GET /smart_plus/ad/review_info/ (why an ad was rejected)
 * Writes (human click → preview → confirm):
 *   status           /smart_plus/{campaign|adgroup|ad}/status/update/   ENABLE / DISABLE
 *   budget           /smart_plus/campaign/update/ (campaign budget)  ·  /smart_plus/adgroup/budget/update/
 *   rename           /smart_plus/campaign/update/  ·  /smart_plus/adgroup/update/  ·  /smart_plus/ad/update/ (ad_name only)
 *   creative_status  /smart_plus/ad/material_status/update/
 *   ad_edit          /smart_plus/ad/update/ (ad_text_list / call_to_action_list / landing_page_url_list only, incremental)
 *   appeal           /smart_plus/ad/appeal/
 * No lead (PII) download anywhere here.
 */

export type SpLevel = "campaign" | "adgroup" | "ad";
export type SpAction = "status" | "budget" | "rename" | "creative_status" | "appeal" | "ad_edit" | "delete";
export const SP_ACTIONS: SpAction[] = ["status", "budget", "rename", "creative_status", "appeal", "ad_edit", "delete"];

/** Campaign delete (TTAM + Smart+): the user types the campaign's exact name to confirm. */
export function planDeleteCheck(name: string, value: any) {
  if (String(value?.confirm_name ?? "").trim() !== name.trim())
    throw new Error("Taip nama kempen dengan tepat untuk mengesahkan padam.");
  return ["Padam tidak boleh dibatalkan — kempen, ad group dan iklan di bawahnya berhenti terus dan tidak boleh dihidupkan semula.",
    "Data prestasi lama kekal dalam laporan."];
}
export const SP_LEVELS: SpLevel[] = ["campaign", "adgroup", "ad"];

export type SpMetric = {
  spend: number; impressions: number; clicks: number; reach: number; results: number; cpr: number | null; ctr: number | null;
  /** Campaign level only: its ad groups optimize for different goals, so one "Hasil" number would mix units (shown as "—"). */
  mixed?: boolean;
};
/** Who the ad shows as (TikTok account / custom identity): looked up by id in /identity/get/. */
export type SpIdentityRef = { type: string; id: string; bc: string | null };
export type SpCreative = {
  material_id: string; status: string; format: string; label: string; tiktok_item_id: string | null; video_id: string | null;
  /** Image ids (web_uri): the images of an image / carousel ad, or a video's cover. */
  images?: string[]; identity?: SpIdentityRef | null;
};
export type SpReview = "approved" | "review" | "partial" | "rejected" | null;
export type SpAd = {
  ad_id: string; adgroup_id: string; campaign_id: string; name: string; status: string;
  secondary_status: string | null; review: SpReview; creatives: SpCreative[];
  /** Optional: absent in detail payloads cached before these were read. */
  texts?: string[]; ctas?: string[]; cta_dynamic?: boolean; identity?: SpIdentityRef | null;
  landing?: string[]; utm?: { key: string; value: string }[]; page_ids?: string[]; disclaimer?: string | null;
  /** Manual (regular) ads only: the ad's own today / 7-day metrics. */
  today?: SpMetric; d7?: SpMetric;
  /** Manual ads only: one ad = one creative (no per-creative switch), edited with /ad/update/. */
  manual?: boolean;
};
/** Manual (regular) ad groups only: delivery settings shown in the drawer (read from /adgroup/get/). */
export type SpAdgroupInfo = {
  promotion_type: string | null; placement_type: string | null; placements: string[];
  schedule_type: string | null; start: string | null; end: string | null;
  bid: number | null; billing_event: string | null; pacing: string | null; dayparting: boolean;
  locations: string[]; age_groups: string[]; gender: string | null; languages: string[];
  audiences: number; excluded_audiences: number; interests: number; auto_targeting: boolean | null;
  scheduled_budget: number | null;
};
export type SpAdgroup = {
  adgroup_id: string; campaign_id: string; name: string; status: string; secondary_status: string | null;
  budget: number | null; budget_mode: string | null; optimization_goal: string | null; bid_type: string | null;
  today: SpMetric; d7: SpMetric;
  /** Manual ad groups only. */
  info?: SpAdgroupInfo;
  review?: SpReview;
};
export type SpChange = { at: string; action: string; who: string; mode: string };
export type SpCampaign = {
  advertiser_id: string; campaign_id: string; name: string; objective: string; status: string; secondary_status: string | null;
  /** Campaign budget (budget optimisation on); null = budgets sit on the ad groups. */
  budget: number | null; budget_mode: string | null; cbo: boolean; currency: string;
  modify_time: string | null; today: SpMetric; d7: SpMetric; last_change: SpChange | null;
  /** TikTok's create_time (UTC, "YYYY-MM-DD HH:MM:SS"); absent in lists cached before it was read. */
  create_time?: string | null;
};
export type SpAccount = { advertiser_id: string; advertiser_name: string; currency: string; per_myr: number | null; error: string | null };
export type SpPayload = {
  demo: boolean; mode: ReturnType<typeof adsWriteMode>; gate: Gate;
  scope: { ok: boolean; code: number | null; message: string | null };
  accounts: SpAccount[]; campaigns: SpCampaign[]; today: string;
};
export type SpDetail = { adgroups: SpAdgroup[]; ads: SpAd[]; error: string | null; last_changes: Record<string, SpChange> };

export const mytToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
export const num = (v: unknown) => (v == null || v === "" || v === "-" ? 0 : Number(v) || 0);
export const nOrNull = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
export const str = (v: unknown) => (v == null ? "" : String(v));

export const metric = (spend: number, impressions: number, clicks: number, reach: number, results: number): SpMetric => ({
  spend: Math.round(spend * 100) / 100, impressions, clicks, reach, results,
  cpr: results > 0 ? spend / results : null, ctr: impressions > 0 ? clicks / impressions : null,
});
export const ZERO = metric(0, 0, 0, 0, 0);

/** Review state from TikTok's ad secondary / effective status. */
export function reviewOf(secondary: string | null, effective?: string | null): SpReview {
  const s = `${secondary ?? ""} ${effective ?? ""}`.toUpperCase();
  if (!s.trim()) return null;
  if (/DENY|REJECT|NOT_APPROVED|REVIEW_FAIL/.test(s)) return "rejected";
  if (/PARTIAL/.test(s)) return "partial";
  if (/AUDIT|REVIEW/.test(s)) return "review";
  return "approved";
}

const CACHE_TTL_MIN = 3;

export async function cacheGet<T>(bid: number, key: string, ttlMin = CACHE_TTL_MIN): Promise<T | null> {
  const c = await db
    .prepare(
      `SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?
          AND fetched_at > now() - make_interval(mins => ?)`
    )
    .get<{ data: unknown }>(bid, key, ttlMin)
    .catch(() => null);
  return c ? obj<T>(c.data) : null;
}
export async function cachePut(bid: number, key: string, data: unknown) {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(data))
    .catch(() => null);
}
/** Forget the cached Smart+ reads of an account (after a write). */
export async function dropSmartCache(bid: number, adv: string) {
  await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id LIKE ?").run(bid, `${adv}:sp%`).catch(() => null);
}

/* ── TikTok parsing ─────────────────────────────────────────────── */

export type RawCampaign = Omit<SpCampaign, "advertiser_id" | "currency" | "today" | "d7" | "last_change">;
const parseCampaign = (x: any): RawCampaign => {
  const budget = nOrNull(x.budget);
  const mode = x.budget_mode ? str(x.budget_mode) : null;
  // CBO only when TikTok says so. Since 27 Feb 2026 a non-CBO Smart+ campaign can also carry a campaign-level cap
  // (BUDGET_MODE_DAY / _TOTAL): that cap is not CBO — its ad groups keep their own budgets.
  const cbo = x.budget_optimize_on === true || x.budget_optimize_on === "ON" || x.budget_optimize_on === "true";
  const capped = !cbo && !!mode && mode !== "BUDGET_MODE_INFINITE" && (budget ?? 0) > 0;
  return {
    campaign_id: str(x.campaign_id), name: str(x.campaign_name) || str(x.campaign_id), objective: str(x.objective_type) || "—",
    status: str(x.operation_status) || "UNKNOWN", secondary_status: x.secondary_status ? str(x.secondary_status) : null,
    budget: cbo || capped ? budget : null, budget_mode: mode, cbo, modify_time: x.modify_time ? str(x.modify_time) : null,
    create_time: x.create_time ? str(x.create_time) : null,
  };
};
export const parseCampaignRaw = parseCampaign;
const parseAdgroup = (x: any): Omit<SpAdgroup, "today" | "d7"> => ({
  adgroup_id: str(x.adgroup_id), campaign_id: str(x.campaign_id), name: str(x.adgroup_name) || str(x.adgroup_id),
  status: str(x.operation_status) || "UNKNOWN", secondary_status: x.secondary_status ? str(x.secondary_status) : null,
  budget: nOrNull(x.budget) && Number(x.budget) > 0 ? Number(x.budget) : null, budget_mode: x.budget_mode ? str(x.budget_mode) : null,
  optimization_goal: x.optimization_goal ? str(x.optimization_goal) : null, bid_type: x.bid_type ? str(x.bid_type) : null,
});
/** [{ad_text: "a"}, {ad_text: "b"}] → ["a", "b"] (blank / missing entries dropped). */
const listOf = (v: unknown, k: string) =>
  (Array.isArray(v) ? v : []).map((x: any) => str(x?.[k]).trim()).filter(Boolean);
const identityOf = (o: any): SpIdentityRef | null =>
  o?.identity_id ? { type: str(o.identity_type), id: str(o.identity_id), bc: o.identity_authorized_bc_id ? str(o.identity_authorized_bc_id) : null } : null;
export const parseAd = (x: any): SpAd => {
  const creatives: SpCreative[] = (Array.isArray(x.creative_list) ? x.creative_list : []).map((cr: any, i: number) => {
    const ci = cr?.creative_info ?? {};
    const mid = str(cr?.ad_material_id);
    const item = ci.tiktok_item_id ? str(ci.tiktok_item_id) : null;
    const vid = ci.video_info?.video_id ? str(ci.video_info.video_id) : null;
    const label = str(ci.video_info?.file_name) || str(ci.material_name) || (item ? `TikTok post ${item}` : vid ? `Video ${vid}` : `#${i + 1}`);
    return {
      material_id: mid, status: str(cr?.material_operation_status ?? cr?.operation_status) || "ENABLE", format: str(ci.ad_format), label,
      tiktok_item_id: item, video_id: vid, images: listOf(ci.image_info, "web_uri"), identity: identityOf(ci),
    };
  });
  const secondary = x.secondary_status ? str(x.secondary_status) : null;
  const ctas = listOf(x.call_to_action_list, "call_to_action");
  const d = x.disclaimer;
  const disclaimer = str(d?.disclaimer_text?.text).trim()
    || (Array.isArray(d?.disclaimer_clickable_texts) ? d.disclaimer_clickable_texts.map((c: any) => str(c?.text)).filter(Boolean).join(" · ") : "");
  return {
    ad_id: str(x.smart_plus_ad_id), adgroup_id: str(x.adgroup_id), campaign_id: str(x.campaign_id),
    name: str(x.ad_name) || str(x.smart_plus_ad_id), status: str(x.operation_status) || "UNKNOWN",
    secondary_status: secondary, review: reviewOf(secondary, x.effective_status ? str(x.effective_status) : null), creatives,
    texts: listOf(x.ad_text_list, "ad_text"), ctas, cta_dynamic: !ctas.length && !!x.call_to_action_id,
    identity: identityOf(x.ad_configuration) ?? creatives.find((c) => c.identity)?.identity ?? null,
    landing: listOf(x.landing_page_url_list, "landing_page_url"),
    utm: (Array.isArray(x.utm_params) ? x.utm_params : [])
      .map((u: any) => ({ key: str(u?.key).trim(), value: str(u?.value) })).filter((u: { key: string }) => u.key),
    page_ids: listOf(x.page_list, "page_id"), disclaimer: disclaimer || null,
  };
};

export async function pages(path: string, token: string, query: Record<string, unknown>, size: number, max: number): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= max; page++) {
    const d = await ttFetch(path, { token, bigIntSafe: true, query: { ...query, page, page_size: size } });
    out.push(...(d.list ?? []));
    if (Number(d.page_info?.total_page ?? 1) <= page) break;
  }
  return out;
}

const REPORT_METRICS = ["spend", "impressions", "clicks", "reach", "result"];
/**
 * Ad-group rows for the campaign "Hasil" roll-up. TikTok can leave `result` at 0 at campaign level (seen live: a campaign
 * with one ENGAGED_VIEW ad group read 0 while that ad group read 94). `smart_target` is the ad group's optimization goal;
 * `campaign_id` is accepted as an attribute next to a performance metric.
 */
const ROLLUP_METRICS = ["result", "campaign_id", "smart_target"];

/** a + b for two windows of the same object. Reach is unique people, not additive: the larger one is kept (a floor). */
export function addMetric(a: SpMetric, b: SpMetric): SpMetric {
  const m = metric(a.spend + b.spend, a.impressions + b.impressions, a.clicks + b.clicks, Math.max(a.reach, b.reach), a.results + b.results);
  return a.mixed || b.mixed ? { ...m, results: 0, cpr: null, mixed: true } : m;
}

/**
 * Today + 7-day metrics per campaign, ad group or ad of one account (BASIC auction report).
 * `campaignIds` narrows the report to those campaigns (falls back to the whole account if TikTok refuses the filter).
 * 7 days = (today-6 … yesterday) + today: one multi-day read that includes today lags behind the single-day read, which
 * made the 7-day spend smaller than today's. Same two calls as before.
 */
export async function reportBy(token: string, adv: string, level: "campaign" | "adgroup" | "ad", today: string, campaignIds?: string[]) {
  const key = level === "campaign" ? "campaign_id" : level === "adgroup" ? "adgroup_id" : "ad_id";
  const dl = level === "campaign" ? "AUCTION_CAMPAIGN" : level === "adgroup" ? "AUCTION_ADGROUP" : "AUCTION_AD";
  const q = (dataLevel: string, dim: string, metrics: string[], from: string, to: string, filtered: boolean) => ({
    advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION",
    data_level: dataLevel, dimensions: [dim], metrics, start_date: from, end_date: to, page_size: 1000,
    ...(filtered ? { filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify(campaignIds) }] } : {}),
  });
  const get = async (dataLevel: string, dim: string, metrics: string[], from: string, to: string) => {
    if (!campaignIds?.length) return ttFetch("/report/integrated/get/", { token, bigIntSafe: true, query: q(dataLevel, dim, metrics, from, to, false) });
    try {
      return await ttFetch("/report/integrated/get/", { token, bigIntSafe: true, query: q(dataLevel, dim, metrics, from, to, true) });
    } catch {
      return ttFetch("/report/integrated/get/", { token, bigIntSafe: true, query: q(dataLevel, dim, metrics, from, to, false) });
    }
  };
  /** Campaign "Hasil" from its ad groups when TikTok gives 0 but the campaign delivered; "—" when the goals differ. */
  const rollUp = async (m: Map<string, SpMetric>, from: string, to: string) => {
    if (![...m.values()].some((x) => x.results === 0 && x.impressions > 0)) return;
    let d: any;
    try {
      d = await get("AUCTION_ADGROUP", "adgroup_id", ROLLUP_METRICS, from, to);
    } catch {
      return; // the campaign numbers still stand; only "Hasil" stays as TikTok gave it
    }
    const roll = new Map<string, { results: number; goals: Set<string> }>();
    for (const r of d?.list ?? []) {
      const x = r.metrics ?? {};
      const cid = str(x.campaign_id), res = num(x.result);
      if (!cid || res <= 0) continue;
      const e = roll.get(cid) ?? { results: 0, goals: new Set<string>() };
      e.results += res;
      const goal = str(x.smart_target);
      if (goal && goal !== "-") e.goals.add(goal);
      roll.set(cid, e);
    }
    for (const [cid, v] of m) {
      const e = roll.get(cid);
      if (v.results > 0 || !e) continue;
      m.set(cid, e.goals.size > 1 ? { ...v, results: 0, cpr: null, mixed: true } : metric(v.spend, v.impressions, v.clicks, v.reach, e.results));
    }
  };
  const read = async (from: string, to: string) => {
    const d = await get(dl, key, REPORT_METRICS, from, to);
    const m = new Map<string, SpMetric>();
    for (const r of d.list ?? []) {
      const x = r.metrics ?? {};
      m.set(str(r.dimensions?.[key]), metric(num(x.spend), num(x.impressions), num(x.clicks), num(x.reach), num(x.result)));
    }
    if (level === "campaign") await rollUp(m, from, to);
    return m;
  };
  const t = await read(today, today);
  const prev = await read(addDays(today, -6), addDays(today, -1));
  const d7 = new Map<string, SpMetric>();
  for (const id of new Set([...prev.keys(), ...t.keys()])) d7.set(id, addMetric(prev.get(id) ?? ZERO, t.get(id) ?? ZERO));
  return { today: t, d7 };
}

/* ── Demo data (BRD-REVIEW / demo brands only; nothing goes to TikTok) ── */

export const hash = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
export { identityOf, listOf };
/** Smart+ ad group parser (Peraturan Auto TTAM reads ad groups account-wide). */
export const parseSmartAdgroup = parseAdgroup;
const DEMO_CAMPAIGNS = [
  { obj: "LEAD_GENERATION", name: "Leads — Borang Daftar Ejen Disember", budget: 120, status: "ENABLE" },
  { obj: "TRAFFIC", name: "Traffic — Laman Promosi Hujung Tahun", budget: null, status: "ENABLE" },
  { obj: "VIDEO_VIEWS", name: "Video Views — Teaser Produk Baharu", budget: 60, status: "DISABLE" },
  { obj: "REACH", name: "Reach — Kesedaran Jenama Lembah Klang", budget: 80, status: "ENABLE" },
  { obj: "ENGAGEMENT", name: "Interaksi — Follow & Komen LIVE", budget: null, status: "ENABLE" },
];
export function demoMetric(id: string, days: number, on: boolean, objective: string): SpMetric {
  if (!on && days === 1) return ZERO;
  const h = hash(id);
  const spend = Math.round((25 + (h % 90)) * days * (on ? 1 : 0.4) * 100) / 100;
  const cpm = 6 + (h % 7);
  const impressions = Math.round((spend / cpm) * 1000);
  const clicks = Math.round(impressions * (0.006 + (h % 9) / 1000));
  const reach = Math.round(impressions * 0.62);
  const per = objective === "LEAD_GENERATION" ? 18 + (h % 12) : objective === "TRAFFIC" ? 0.35 : objective === "VIDEO_VIEWS" ? 0.04 : objective === "REACH" ? 0.012 : 0.25;
  const results = objective === "REACH" ? reach : Math.max(0, Math.round(spend / per));
  return metric(spend, impressions, clicks, reach, results);
}
export type DemoTree = { campaign: SpCampaign; adgroups: SpAdgroup[]; ads: SpAd[] };
function demoTrees(adv: string, idx: number, today: string): DemoTree[] {
  const tail = adv.replace(/\D/g, "").slice(-3) || String(idx + 1);
  const picks = idx === 0 ? DEMO_CAMPAIGNS.slice(0, 3) : idx === 1 ? DEMO_CAMPAIGNS.slice(3) : [];
  return picks.map((p, i) => {
    const cid = `SP${tail}0${i + 1}`;
    const on = p.status === "ENABLE";
    const cbo = p.budget != null;
    const adgroups: SpAdgroup[] = [1, 2].map((g) => {
      const gid = `${cid}G${g}`;
      return {
        adgroup_id: gid, campaign_id: cid, name: g === 1 ? "Ad group A — Sasaran automatik" : "Ad group B — Minat & tingkah laku",
        status: on && !(g === 2 && i === 1) ? "ENABLE" : "DISABLE", secondary_status: null,
        budget: cbo ? null : g === 1 ? 50 : 30, budget_mode: cbo ? null : "BUDGET_MODE_DAY",
        optimization_goal: p.obj === "LEAD_GENERATION" ? "LEAD_GENERATION" : p.obj === "TRAFFIC" ? "CLICK" : p.obj === "VIDEO_VIEWS" ? "ENGAGED_VIEW" : p.obj === "REACH" ? "REACH" : "FOLLOWERS",
        bid_type: "BID_TYPE_NO_BID", today: demoMetric(`${gid}t`, 1, on, p.obj), d7: demoMetric(gid, 7, on, p.obj),
      };
    });
    const ads: SpAd[] = adgroups.flatMap((g, gi) =>
      [1, 2].slice(0, gi === 0 ? 2 : 1).map((a) => {
        const aid = `${g.adgroup_id}A${a}`;
        const rejected = i === 1 && gi === 0 && a === 2;
        const lead = p.obj === "LEAD_GENERATION";
        const identity = { type: "TT_USER", id: `DEMO-TT-${tail}`, bc: null };
        return {
          ad_id: aid, adgroup_id: g.adgroup_id, campaign_id: cid, name: `Iklan ${a} — ${["Testimoni", "Demo produk", "Promosi"][(i + a) % 3]}`,
          status: rejected ? "ENABLE" : g.status, secondary_status: rejected ? "AD_STATUS_AUDIT_DENY" : "AD_STATUS_DELIVERY_OK",
          review: rejected ? "rejected" : "approved",
          creatives: [1, 2, 3].map((k) => ({
            material_id: `${aid}M${k}`, status: k === 3 && a === 1 ? "DISABLE" : "ENABLE", format: "SINGLE_VIDEO",
            label: `Video ${["hook soalan", "before–after", "testimoni pelanggan"][k - 1]} (${aid.slice(-4)}-${k})`,
            tiktok_item_id: null, video_id: `DEMO-V-${aid}-${k}`, images: [], identity,
          })),
          texts: a === 1
            ? ["Ramai tak tahu cara ni boleh jimat sampai 40% setiap bulan!", "Tengok sampai habis — ramai pelanggan kami dah cuba!"]
            : ["Promosi hujung tahun: harga istimewa untuk 100 orang terawal."],
          ctas: lead ? [] : p.obj === "VIDEO_VIEWS" ? ["WATCH_NOW"] : p.obj === "ENGAGEMENT" ? ["VIEW_PROFILE"] : ["LEARN_MORE", "SHOP_NOW"],
          cta_dynamic: lead, identity,
          landing: lead || p.obj === "ENGAGEMENT" ? [] : ["https://www.contoh-kedai.my/promo-hujung-tahun"],
          utm: lead || p.obj === "ENGAGEMENT" ? [] : [
            { key: "utm_source", value: "tiktok" }, { key: "utm_medium", value: "paid" }, { key: "utm_campaign", value: "__CAMPAIGN_NAME__" },
          ],
          page_ids: lead ? [`DEMO-FORM-${tail}`] : [], disclaimer: null,
        } satisfies SpAd;
      }));
    const sum = (k: "today" | "d7") => adgroups.reduce((m, g) => metric(m.spend + g[k].spend, m.impressions + g[k].impressions,
      m.clicks + g[k].clicks, m.reach + g[k].reach, m.results + g[k].results), ZERO);
    const campaign: SpCampaign = {
      advertiser_id: adv, campaign_id: cid, name: p.name, objective: p.obj, status: p.status, secondary_status: null,
      budget: p.budget, budget_mode: cbo ? "BUDGET_MODE_DAY" : "BUDGET_MODE_INFINITE", cbo, currency: "MYR",
      modify_time: `${addDays(today, -(i + 2))} 10:1${i}:00`, today: sum("today"), d7: sum("d7"), last_change: null,
      create_time: `${addDays(today, -(12 + i * 9 + idx * 4))} 01:2${i}:00`,
    };
    return { campaign, adgroups, ads };
  });
}
export async function demoAll(bid: number, today: string): Promise<DemoTree[]> {
  const links = await brandLinks(bid, true);
  const advs = [...new Set(links.map((l) => l.advertiser_id))].sort();
  return advs.flatMap((a, i) => demoTrees(a, i, today));
}

/* ── Accounts / connection ──────────────────────────────────────── */

type Conn = { demo: boolean; access_token_enc: string | null } | undefined;
export const getConn = (bid: number): Promise<Conn> =>
  db.prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);

/** The brand's ad accounts (once each — an account linked to two shops is one account here), TTAM-only ones included. */
export async function smartAccounts(bid: number, demo: boolean): Promise<Omit<SpAccount, "per_myr" | "error">[]> {
  if (demo) {
    const links = await brandLinks(bid, true);
    const seen = new Map<string, Omit<SpAccount, "per_myr" | "error">>();
    for (const l of links) if (!seen.has(l.advertiser_id)) seen.set(l.advertiser_id, { advertiser_id: l.advertiser_id, advertiser_name: l.advertiser_name, currency: l.currency });
    return [...seen.values()].sort((a, b) => a.advertiser_id.localeCompare(b.advertiser_id));
  }
  return db
    .prepare(
      `SELECT DISTINCT ON (advertiser_id) advertiser_id, COALESCE(advertiser_name, advertiser_id) AS advertiser_name,
              COALESCE(currency, 'MYR') AS currency
         FROM tiktok_ads_links WHERE brand_user_id = ? AND (selected OR ttam_linked) ORDER BY advertiser_id, store_id DESC`
    )
    .all<Omit<SpAccount, "per_myr" | "error">>(bid);
}

export async function ownsAccount(bid: number, adv: string, demo: boolean): Promise<boolean> {
  return (await smartAccounts(bid, demo)).some((a) => a.advertiser_id === adv);
}

export async function lastChanges(bid: number): Promise<Map<string, SpChange>> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (object_id) object_id, action, actor_name, mode,
              to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
         FROM ads_write_audit WHERE brand_user_id = ? AND platform = 'smart_plus' AND status IN ('ok', 'dry_run') AND object_id IS NOT NULL
        ORDER BY object_id, at DESC`
    )
    .all<{ object_id: string; action: string; actor_name: string; mode: string; at: string }>(bid);
  return new Map(rows.map((r) => [r.object_id, { at: r.at, action: r.action, who: r.actor_name, mode: r.mode }]));
}

type AccountRead = { campaigns: SpCampaign[]; error: string | null };

/** One account's Smart+ campaigns + today / 7-day metrics (cached 3 min). */
async function accountCampaigns(bid: number, token: string, a: { advertiser_id: string; currency: string }, today: string): Promise<AccountRead> {
  const key = `${a.advertiser_id}:sp`;
  const cached = await cacheGet<AccountRead>(bid, key);
  if (cached) return cached;
  let out: AccountRead;
  try {
    out = await withTtContext(bid, "ui", 25_000, async () => {
      const raw = (await pages("/smart_plus/campaign/get/", token, { advertiser_id: a.advertiser_id }, 100, 3))
        .map(parseCampaign).filter((c) => c.status !== "DELETE" && c.campaign_id);
      if (!raw.length) return { campaigns: [], error: null };
      const rep = await reportBy(token, a.advertiser_id, "campaign", today);
      return {
        campaigns: raw.map((c) => ({
          ...c, advertiser_id: a.advertiser_id, currency: a.currency,
          today: rep.today.get(c.campaign_id) ?? ZERO, d7: rep.d7.get(c.campaign_id) ?? ZERO, last_change: null,
        })),
        error: null,
      };
    });
  } catch (e: any) {
    return { campaigns: [], error: String(e?.message || e).slice(0, 200) };
  }
  await cachePut(bid, key, out);
  return out;
}

export async function loadSmartControl(bid: number): Promise<SpPayload> {
  const today = mytToday();
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  const gate = await writeGate(bid, "smart_plus");
  const scope = demo ? { ok: true, code: null, message: null }
    : conn?.access_token_enc ? await scopeOk(bid, "smart_plus") : { ok: false, code: null, message: null };
  const rates = await rateMap(bid);
  const accs = conn ? await smartAccounts(bid, demo) : [];
  const accounts: SpAccount[] = accs.map((a) => ({ ...a, per_myr: a.currency === HOME_CURRENCY ? 1 : rates.get(a.currency) ?? null, error: null }));
  let campaigns: SpCampaign[] = [];

  if (demo) {
    campaigns = (await demoAll(bid, today)).map((t) => t.campaign);
  } else if (conn?.access_token_enc && scope.ok) {
    const token = decryptToken(conn.access_token_enc);
    for (const a of accounts) {
      const r = await accountCampaigns(bid, token, a, today);
      a.error = r.error;
      campaigns.push(...r.campaigns);
    }
  }
  const changes = await lastChanges(bid);
  for (const c of campaigns) c.last_change = changes.get(c.campaign_id) ?? null;
  const order = (c: SpCampaign) => (c.status === "ENABLE" ? 0 : 1);
  campaigns.sort((x, y) => y.d7.spend - x.d7.spend || order(x) - order(y) || x.name.localeCompare(y.name));
  return { demo, mode: adsWriteModeFor(bid), gate, scope: { ok: scope.ok, code: scope.code, message: scope.message }, accounts, campaigns, today };
}

/** Ad groups (with metrics) and ads (with creatives + review state) of one campaign. */
export async function loadSmartDetail(bid: number, adv: string, cid: string): Promise<SpDetail | null> {
  const today = mytToday();
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  const changes = Object.fromEntries(await lastChanges(bid));
  if (demo) {
    const t = (await demoAll(bid, today)).find((x) => x.campaign.campaign_id === cid && x.campaign.advertiser_id === adv);
    return t ? { adgroups: t.adgroups, ads: t.ads, error: null, last_changes: changes } : null;
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok)
    return { adgroups: [], ads: [], error: "Token TikTok ini belum ada kebenaran Smart+ — sila sambung semula akaun iklan TikTok.", last_changes: changes };
  const key = `${adv}:sp:${cid}`;
  const cached = await cacheGet<Omit<SpDetail, "last_changes">>(bid, key);
  if (cached) return { ...cached, last_changes: changes };
  const token = decryptToken(conn.access_token_enc);
  try {
    const d = await withTtContext(bid, "ui", 25_000, async () => {
      const groups = (await pages("/smart_plus/adgroup/get/", token, { advertiser_id: adv, filtering: { campaign_ids: [cid] } }, 100, 2))
        .map(parseAdgroup).filter((g) => g.status !== "DELETE");
      const ads = (await pages("/smart_plus/ad/get/", token, { advertiser_id: adv, filtering: { campaign_ids: [cid] }, include_effective_status: true }, 100, 3))
        .map(parseAd).filter((x) => x.status !== "DELETE");
      const rep = groups.length ? await reportBy(token, adv, "adgroup", today) : { today: new Map<string, SpMetric>(), d7: new Map<string, SpMetric>() };
      return {
        adgroups: groups.map((g) => ({ ...g, today: rep.today.get(g.adgroup_id) ?? ZERO, d7: rep.d7.get(g.adgroup_id) ?? ZERO })),
        ads, error: null,
      };
    });
    await cachePut(bid, key, d);
    return { ...d, last_changes: changes };
  } catch (e: any) {
    return { adgroups: [], ads: [], error: String(e?.message || e).slice(0, 200), last_changes: changes };
  }
}

/* ── One object, fresh (the "before" of a change) ───────────────── */

export type SpState =
  | { level: "campaign"; source: "tiktok" | "demo"; currency: string; c: RawCampaign }
  | { level: "adgroup"; source: "tiktok" | "demo"; currency: string; g: Omit<SpAdgroup, "today" | "d7">; campaign: RawCampaign | null;
      /** Manual only: TikTok's full ad group object (edits through full-replacement /adgroup/update/). */
      raw?: Record<string, unknown> }
  | { level: "ad"; source: "tiktok" | "demo"; currency: string; a: SpAd;
      /** Manual only: TikTok's full ad object (edits through full-replacement /ad/update/). */
      raw?: Record<string, unknown> };

export const NO_SCOPE = "Token TikTok ini belum ada kebenaran Smart+ — sila sambung semula akaun iklan TikTok.";
/** Never connected (or disconnected): connect, not "reconnect". */
export const NO_CONN = "Sambung akaun iklan TikTok dahulu di tab Sambungan.";

/** After a delete: TikTok's default list hides deleted campaigns, so ask for every status; not listed = gone. */
export async function readDeleted(token: string, path: string, adv: string, cid: string): Promise<unknown> {
  try {
    const d = await ttFetch(path, { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [cid], primary_status: "STATUS_ALL" }, page_size: 1 } });
    const x = d.list?.[0];
    if (x) return { operation_status: x.operation_status ?? null, secondary_status: x.secondary_status ?? null, campaign_name: x.campaign_name ?? null };
  } catch { /* filter not accepted: fall through to the default read */ }
  const d = await ttFetch(path, { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [cid] }, page_size: 1 } });
  const x = d.list?.[0];
  return x ? { operation_status: x.operation_status ?? null, secondary_status: x.secondary_status ?? null, note: "still listed" }
    : { found: false, note: "not listed any more (deleted)" };
}

async function readCampaign(token: string, adv: string, cid: string): Promise<RawCampaign | null> {
  const d = await ttFetch("/smart_plus/campaign/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [cid] }, page_size: 1 } });
  const x = d.list?.[0];
  return x ? parseCampaign(x) : null;
}
async function readAdgroup(token: string, adv: string, gid: string) {
  const d = await ttFetch("/smart_plus/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [gid] }, page_size: 1 } });
  const x = d.list?.[0];
  return x ? parseAdgroup(x) : null;
}
async function readAd(token: string, adv: string, aid: string) {
  const d = await ttFetch("/smart_plus/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { smart_plus_ad_ids: [aid] }, include_effective_status: true, page_size: 1 } });
  const x = d.list?.[0];
  return x ? parseAd(x) : null;
}

export async function smartState(bid: number, adv: string, level: SpLevel, id: string): Promise<SpState> {
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const notFound = new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
  if (demo) {
    const trees = (await demoAll(bid, mytToday())).filter((t) => t.campaign.advertiser_id === adv);
    if (level === "campaign") {
      const t = trees.find((x) => x.campaign.campaign_id === id);
      if (!t) throw notFound;
      return { level, source: "demo", currency: acc.currency, c: t.campaign };
    }
    if (level === "adgroup") {
      for (const t of trees) {
        const g = t.adgroups.find((x) => x.adgroup_id === id);
        if (g) return { level, source: "demo", currency: acc.currency, g, campaign: t.campaign };
      }
      throw notFound;
    }
    for (const t of trees) {
      const a = t.ads.find((x) => x.ad_id === id);
      if (a) return { level, source: "demo", currency: acc.currency, a };
    }
    throw notFound;
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn.access_token_enc ? NO_SCOPE : NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  return withTtContext(bid, "ui", 20_000, async (): Promise<SpState> => {
    if (level === "campaign") {
      const c = await readCampaign(token, adv, id);
      if (!c) throw notFound;
      return { level, source: "tiktok", currency: acc.currency, c };
    }
    if (level === "adgroup") {
      const g = await readAdgroup(token, adv, id);
      if (!g) throw notFound;
      const campaign = g.campaign_id ? await readCampaign(token, adv, g.campaign_id) : null;
      return { level, source: "tiktok", currency: acc.currency, g, campaign };
    }
    const a = await readAd(token, adv, id);
    if (!a) throw notFound;
    return { level, source: "tiktok", currency: acc.currency, a };
  });
}

/* ── Planning ───────────────────────────────────────────────────── */

export type SpPlan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  path: string; body: Record<string, unknown>; objectType: string; objectName: string; state: SpState;
  /** Manual edits (full-body updates): what must read back changed, and what must read back unchanged. */
  expect?: { set: Record<string, unknown>; keep: Record<string, unknown> };
};

export const EMOJI = /\p{Extended_Pictographic}/u;
const nameOf = (s: SpState) => (s.level === "campaign" ? s.c.name : s.level === "adgroup" ? s.g.name : s.a.name);
const statusOf = (s: SpState) => (s.level === "campaign" ? s.c.status : s.level === "adgroup" ? s.g.status : s.a.status);
const ALREADY: Record<SpLevel, [string, string]> = {
  campaign: ["Kempen ini sudah aktif.", "Kempen ini sudah dihentikan sementara."],
  adgroup: ["Ad group ini sudah aktif.", "Ad group ini sudah dihentikan sementara."],
  ad: ["Iklan ini sudah aktif.", "Iklan ini sudah dihentikan sementara."],
};

/** Validate one action and build its exact request. Throws Error(message) on invalid input (shown to the user). */
export async function planSmartAction(bid: number, adv: string, level: SpLevel, id: string, action: SpAction, value: any, pre?: SpState): Promise<SpPlan> {
  const s = pre && pre.level === level ? pre : await smartState(bid, adv, level, id);
  const name = nameOf(s);
  const status = statusOf(s);
  if (status === "DELETE") throw new Error("Objek ini sudah dipadam.");
  const warnings: string[] = [];
  const base = { objectType: level, objectName: name, state: s };

  if (action === "delete") {
    if (level !== "campaign") throw new Error("Padam hanya untuk kempen.");
    warnings.push(...planDeleteCheck(name, value));
    return { before: { operation_status: status }, after: { operation_status: "DELETE" }, warnings, path: "/smart_plus/campaign/status/update/",
      body: { advertiser_id: adv, campaign_ids: [id], operation_status: "DELETE" }, ...base };
  }

  if (action === "status") {
    const op = String(value?.operation_status ?? "");
    if (op !== "ENABLE" && op !== "DISABLE") throw new Error("Status tidak sah.");
    if (op === status) throw new Error(op === "ENABLE" ? ALREADY[level][0] : ALREADY[level][1]);
    // "Starts spending" only when the parents already run (the page sends parent_active; an ad group also knows its campaign).
    const parentOff = (s.level === "adgroup" && s.campaign != null && s.campaign.status !== "ENABLE") || value?.parent_active === false;
    if (op === "ENABLE") warnings.push(parentOff ? "Kempen atau ad group induknya masih dihentikan sementara — ia tidak berbelanja sehingga induknya diaktifkan." : "Iklan akan mula berbelanja serta-merta selepas diaktifkan.");
    if (op === "DISABLE" && level !== "ad") warnings.push("Semua iklan di bawahnya berhenti dihantar selagi ia dihentikan sementara.");
    const path = `/smart_plus/${level}/status/update/`;
    const ids = level === "campaign" ? { campaign_ids: [id] } : level === "adgroup" ? { adgroup_ids: [id] } : { smart_plus_ad_ids: [id] };
    return { before: { operation_status: status }, after: { operation_status: op }, warnings, path,
      body: { advertiser_id: adv, ...ids, operation_status: op }, ...base };
  }

  if (action === "rename") {
    const n = String(value?.name ?? "").trim();
    if (!n) throw new Error("Nama tidak boleh kosong.");
    if (n.length > 512) throw new Error("Nama terlalu panjang (maksimum 512 aksara).");
    if (EMOJI.test(n)) throw new Error("Nama tidak boleh mengandungi emoji.");
    if (n === name) throw new Error("Nama sama seperti sekarang.");
    if (level === "campaign")
      return { before: { campaign_name: name }, after: { campaign_name: n }, warnings, path: "/smart_plus/campaign/update/",
        body: { advertiser_id: adv, campaign_id: id, campaign_name: n }, ...base };
    if (level === "adgroup")
      return { before: { adgroup_name: name }, after: { adgroup_name: n }, warnings, path: "/smart_plus/adgroup/update/",
        body: { advertiser_id: adv, adgroup_id: id, adgroup_name: n }, ...base };
    // An ad: ad_name alone is an incremental update (creatives / product info are not sent, so they are not replaced).
    warnings.push("TikTok menyemak semula seluruh tetapan iklan setiap kali ia dikemas kini — jika ada tetapan lama yang tidak sah lagi (contohnya siaran Spark yang sudah tiada), TikTok menolak perubahan ini dan menyatakan sebabnya.");
    return { before: { ad_name: name }, after: { ad_name: n }, warnings, path: "/smart_plus/ad/update/",
      body: { advertiser_id: adv, smart_plus_ad_id: id, ad_name: n }, ...base };
  }

  if (action === "budget") {
    const b = Number(value?.budget);
    if (!(b > 0)) throw new Error("Bajet mesti lebih daripada 0.");
    const nb = Math.round(b * 100) / 100;
    let cur: number | null;
    if (s.level === "campaign") {
      if (s.c.budget == null) throw new Error("Bajet kempen ini ditetapkan di peringkat ad group.");
      if (!s.c.cbo) warnings.push("Ini had bajet peringkat kempen (bukan CBO) — bajet setiap ad group kekal seperti sekarang.");
      cur = s.c.budget;
    } else if (s.level === "adgroup") {
      if (s.campaign?.cbo) throw new Error("Bajet ditetapkan di peringkat kempen (pengoptimuman bajet kempen hidup).");
      if (s.g.budget == null) throw new Error("Ad group ini tiada bajet sendiri.");
      cur = s.g.budget;
    } else throw new Error("Bajet tiada di peringkat iklan.");
    if (Math.abs(nb - cur) < 0.005) throw new Error("Bajet sama seperti sekarang.");
    if (nb > cur * 2) warnings.push("Bajet dinaikkan lebih daripada 2× — pastikan baki akaun mencukupi.");
    if (nb > cur * 1.5 || nb < cur * 0.5) warnings.push("Perubahan bajet yang besar boleh mengganggu fasa pembelajaran iklan.");
    if (s.level === "campaign")
      return { before: { budget: cur }, after: { budget: nb }, warnings, path: "/smart_plus/campaign/update/",
        body: { advertiser_id: adv, campaign_id: id, budget: nb }, ...base };
    return { before: { budget: cur }, after: { budget: nb }, warnings, path: "/smart_plus/adgroup/budget/update/",
      body: { advertiser_id: adv, budget: [{ adgroup_id: id, budget: nb }] }, ...base };
  }

  if (action === "creative_status") {
    if (s.level !== "ad") throw new Error("Kreatif hanya ada di peringkat iklan.");
    const mid = String(value?.material_id ?? "");
    const op = String(value?.operation_status ?? "");
    if (op !== "ENABLE" && op !== "DISABLE") throw new Error("Status tidak sah.");
    const cr = s.a.creatives.find((x) => x.material_id === mid);
    if (!cr) throw new Error("Kreatif tidak dijumpai dalam iklan ini.");
    if (cr.status === op) throw new Error(op === "ENABLE" ? "Kreatif ini sudah hidup." : "Kreatif ini sudah dimatikan.");
    if (op === "DISABLE" && !s.a.creatives.some((x) => x.material_id !== mid && x.status === "ENABLE"))
      throw new Error("Sekurang-kurangnya satu kreatif mesti kekal hidup dalam iklan ini.");
    return { before: { creative: cr.label, operation_status: cr.status }, after: { creative: cr.label, operation_status: op }, warnings,
      path: "/smart_plus/ad/material_status/update/",
      body: { advertiser_id: adv, smart_plus_ad_id: id, ad_material_ids: [mid], operation_status: op },
      ...base, objectType: "creative" };
  }

  if (action === "ad_edit") {
    if (s.level !== "ad") throw new Error("Teks, CTA dan laman destinasi hanya ada di peringkat iklan.");
    const a = s.a;
    // /smart_plus/ad/update/ is incremental for these lists; creative_list / product_info are NOT sent, so they stay.
    const body: Record<string, unknown> = { advertiser_id: adv, smart_plus_ad_id: id };
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set: Record<string, unknown> = {};
    const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
    if (value?.texts != null) {
      const list = (Array.isArray(value.texts) ? value.texts : [value.texts]).map((t: unknown) => String(t ?? "").trim()).filter(Boolean);
      if (!list.length) throw new Error("Sekurang-kurangnya satu teks iklan diperlukan.");
      if (list.length > 5) throw new Error("Maksimum 5 teks iklan.");
      for (const t of list) {
        if (t.length > 100) throw new Error("Teks iklan terlalu panjang (maksimum 100 aksara).");
        if (EMOJI.test(t)) throw new Error("Teks iklan tidak boleh mengandungi emoji.");
      }
      if (new Set(list).size !== list.length) throw new Error("Teks iklan tidak boleh berulang.");
      const cur = a.texts ?? [];
      if (!same(list, cur)) {
        body.ad_text_list = list.map((ad_text: string) => ({ ad_text }));
        before.ad_texts = cur; after.ad_texts = list; set.texts = list;
        if (a.creatives.length && a.creatives.every((c) => c.tiktok_item_id))
          warnings.push("Semua kreatif iklan ini siaran Spark — kapsyen siaran itu yang dipaparkan, jadi teks ini mungkin tidak kelihatan.");
      }
    }
    if (value?.ctas != null) {
      const list = (Array.isArray(value.ctas) ? value.ctas : [value.ctas]).map((c: unknown) => String(c ?? "").trim()).filter(Boolean);
      if (a.cta_dynamic) throw new Error("Iklan ini guna CTA dinamik (dipilih automatik oleh TikTok) — CTA tetap tidak boleh ditetapkan di sini.");
      if (!list.length) throw new Error("Pilih sekurang-kurangnya satu butang tindakan (CTA).");
      if (list.length > 3) throw new Error("Maksimum 3 butang tindakan (CTA).");
      if (list.some((c: string) => !CTAS.includes(c))) throw new Error("Butang tindakan (CTA) tidak sah.");
      if (new Set(list).size !== list.length) throw new Error("Butang tindakan (CTA) tidak boleh berulang.");
      const cur = a.ctas ?? [];
      if (!cur.length) throw new Error("Iklan ini tiada butang tindakan (CTA) — ia tidak boleh ditambah di sini.");
      if (!same(list, cur)) {
        // TikTok ads that run from a real account must use a dynamic CTA, so a fixed list could not be tested live.
        if (adsWriteModeFor(bid) === "live") throw new Error("Tukar butang tindakan (CTA) iklan Smart+ di TikTok Ads Manager.");
        body.call_to_action_list = list.map((call_to_action: string) => ({ call_to_action }));
        before.ctas = cur; after.ctas = list; set.ctas = list;
      }
    }
    if (value?.landing != null && String(value.landing).trim() !== "") {
      const url = String(value.landing).trim();
      let u: URL;
      try { u = new URL(url); } catch { throw new Error("Laman destinasi mesti URL penuh bermula dengan https://."); }
      if (u.protocol !== "https:") throw new Error("Laman destinasi mesti URL penuh bermula dengan https://.");
      if (url.length > 2000) throw new Error("URL laman destinasi terlalu panjang.");
      const cur = a.landing ?? [];
      if (!cur.length) throw new Error("Iklan ini tiada laman destinasi (contohnya borang atau profil) — ia tidak boleh ditambah di sini.");
      if ((a.utm ?? []).length) throw new Error("Iklan ini ada parameter URL (UTM) tersimpan — tukar laman destinasinya di TikTok Ads Manager supaya parameter itu kekal sepadan.");
      if (cur[0] !== url) {
        body.landing_page_url_list = [{ landing_page_url: url }];
        before.landing_page_url = cur[0]; after.landing_page_url = url; set.landing = [url];
      }
    }
    if (!Object.keys(set).length) throw new Error("Tiada perubahan.");
    warnings.push("TikTok akan menyemak semula iklan ini selepas teks, CTA atau laman destinasi berubah — ia mungkin berhenti ditayang sehingga diluluskan.");
    warnings.push("TikTok menyemak semula seluruh tetapan iklan setiap kali ia dikemas kini — jika ada tetapan lama yang tidak sah lagi (contohnya siaran Spark yang sudah tiada), TikTok menolak perubahan ini dan menyatakan sebabnya.");
    warnings.push("Kreatif (video) tidak dihantar semula, jadi ia kekal seperti sekarang. Selepas dihantar, iklan dibaca semula untuk memastikannya.");
    return { before, after, warnings, path: "/smart_plus/ad/update/", body, ...base,
      expect: { set, keep: { creatives: a.creatives.map((c) => c.material_id).sort() } } };
  }

  if (action === "appeal") {
    if (s.level !== "ad") throw new Error("Rayuan hanya untuk iklan.");
    if (s.a.review !== "rejected") throw new Error("Hanya iklan yang ditolak boleh dirayu.");
    const reason = String(value?.reason ?? "").trim();
    if (reason.length < 10) throw new Error("Tulis sebab rayuan (sekurang-kurangnya 10 aksara).");
    if (reason.length > 1000) throw new Error("Sebab rayuan terlalu panjang (maksimum 1000 aksara).");
    warnings.push("Selepas rayuan dihantar, semakan semula TikTok mengambil masa; semak status iklan kemudian.");
    return { before: { review: "rejected" }, after: { appeal_reason: reason }, warnings, path: "/smart_plus/ad/appeal/",
      body: { advertiser_id: adv, smart_plus_ad_id: id, appeal_reason: reason }, ...base };
  }
  throw new Error("Tindakan tidak dikenali.");
}

/** Live only: re-read what the write changed. */
export async function verifySmart(token: string, adv: string, level: SpLevel, id: string, action: SpAction,
  expect?: { set: Record<string, unknown>; keep: Record<string, unknown> }): Promise<unknown> {
  if (level === "campaign" && action === "delete") return readDeleted(token, "/smart_plus/campaign/get/", adv, id);
  if (level === "campaign") {
    const c = await readCampaign(token, adv, id);
    return c ? { operation_status: c.status, campaign_name: c.name, budget: c.budget, secondary_status: c.secondary_status } : { found: false };
  }
  if (level === "adgroup") {
    const g = await readAdgroup(token, adv, id);
    return g ? { operation_status: g.status, adgroup_name: g.name, budget: g.budget, secondary_status: g.secondary_status } : { found: false };
  }
  const a = await readAd(token, adv, id);
  if (!a) return { found: false };
  if (action === "ad_edit" && expect) {
    const now: Record<string, string[]> = { texts: a.texts ?? [], ctas: a.ctas ?? [], landing: a.landing ?? [] };
    const not_applied = Object.entries(expect.set)
      .filter(([k, v]) => JSON.stringify(now[k] ?? []) !== JSON.stringify(v)).map(([k]) => k);
    const mats = a.creatives.map((c) => c.material_id).sort();
    const changed = JSON.stringify(mats) === JSON.stringify(expect.keep.creatives ?? mats) ? [] : ["creatives"];
    return { applied: not_applied.length === 0, not_applied, changed, now, creatives: mats.length,
      secondary_status: a.secondary_status, review: a.review };
  }
  return action === "creative_status"
    ? { creatives: a.creatives.map((c) => ({ material_id: c.material_id, status: c.status })) }
    : { operation_status: a.status, ad_name: a.name, secondary_status: a.secondary_status, review: a.review,
        creatives: a.creatives.length };
}

/* ── Why was an ad rejected (read) ──────────────────────────────── */

/** Collect TikTok's reasons / suggestions from the review-info answer, whatever its nesting. */
export function collectReasons(v: unknown, out: { reasons: string[]; suggestions: string[] }, depth = 0) {
  if (depth > 8 || v == null) return;
  if (Array.isArray(v)) { for (const x of v) collectReasons(x, out, depth + 1); return; }
  if (typeof v !== "object") return;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const push = (arr: string[]) => {
      const list = Array.isArray(x) ? x : [x];
      for (const s of list) if (typeof s === "string" && s.trim() && !arr.includes(s.trim())) arr.push(s.trim());
    };
    if (/^reasons?$/i.test(k)) push(out.reasons);
    else if (/^(suggestion|suggestions|specification)$/i.test(k)) push(out.suggestions);
    else collectReasons(x, out, depth + 1);
  }
}

export async function smartReviewInfo(bid: number, adv: string, adId: string, lang: "ms" | "en"): Promise<{ reasons: string[]; suggestions: string[]; source: string }> {
  const s = await smartState(bid, adv, "ad", adId);
  if (s.level !== "ad") throw new Error("Iklan tidak dijumpai.");
  if (s.source === "demo")
    return {
      reasons: [lang === "en" ? "Exaggerated or misleading claim in the video's opening seconds." : "Dakwaan berlebihan atau mengelirukan dalam saat awal video."],
      suggestions: [lang === "en" ? "Remove the before–after claim or add a disclaimer, then appeal." : "Buang dakwaan before–after atau tambah penafian, kemudian buat rayuan."],
      source: "demo",
    };
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) throw new Error(NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/smart_plus/ad/review_info/", {
      token, bigIntSafe: true,
      query: { advertiser_id: adv, smart_plus_ad_ids: [adId], extra_info_setting: { include_reject_info: true }, lang },
    }));
  const out = { reasons: [] as string[], suggestions: [] as string[] };
  collectReasons(d, out);
  return { ...out, source: "tiktok" };
}
