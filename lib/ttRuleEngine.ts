import db from "@/lib/db";
import { adsWriteModeFor, runWrite, type Actor, type WriteMode } from "@/lib/adsWrite";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { localParts, validTz } from "@/lib/roiProtection";
import {
  addDays, demoMetric, dropSmartCache, getConn, hash, loadSmartDetail, nOrNull, num, pages, parseAd, parseSmartAdgroup,
  planSmartAction, smartState, str, verifySmart, type SpAction, type SpAd, type SpPlan,
} from "@/lib/adsSmart";
import {
  adsCampaignState, loadAdsCampaigns, planAdsAction, verifyAdsCampaign, type AdsAction, type AdsCtype,
} from "@/lib/adsCampaigns";
import {
  loadManualDetail, manualState, parseManualAd, parseManualAdgroup, planManualAction, verifyManual, type ManualAction, type ManualLevel,
} from "@/lib/adsManual";
import { notify, postWebhook, rulesMode, type RunResult } from "@/lib/adsRuleEngine";
import { resolveTtTargets } from "@/lib/adsLabels";
import {
  COMPARES, TT_METRIC, TT_SCOPE_LABEL, isTtGroup, ttCondText, ttCondsOf, ttRange, ttRuleSummary,
  type DayRange, type TtAction, type TtBranch, type TtCond, type TtGroup, type TtRuleInput, type TtScope, type TtStatus,
} from "@/lib/ttRules";

/**
 * Peraturan Auto — Iklan TTAM (engine "ads"; AdRate parity spec §2, Standard Ads).
 *
 *  - One check ("tick") of one rule: the rule's ad accounts → campaigns (Manual + Smart+, GMV Max excluded) →
 *    ad groups or ads at the rule's scope, kept by the target status filter (Sedang dihantar / Dihentikan sementara / Tidak dihantar).
 *    Numbers: one TikTok BASIC auction report per account per time window per check (the 78 metric names TikTok
 *    accepted on 17 Dec 2026). Branches in order: an object belongs to the first branch whose conditions match.
 *  - Skips (each logged as Skipped): once per target per day · same rule within one check interval · another rule
 *    acted on the same object in the last 5 minutes · already in the target state · no budget / bid of its own.
 *  - Cadangan (the brand's default) = a proposal (ads_proposals, rule_id set) approved in Log Aktiviti; unapproved
 *    proposals expire at the rule's next check. Auto penuh = ONLY through lib/adsWrite.ts runWrite (kill switch,
 *    brand switch, scope, limiter, audit; dry_run unless the brand is live; demo brands never reach TikTok).
 *  - Padam (Delete) is irreversible: it is ALWAYS a proposal, also in Auto penuh.
 *  - "Hantar notifikasi kumpulan" = in-app notification (+ the brand's optional webhook). No WhatsApp.
 */

export type TtRuleRow = TtRuleInput & {
  id: number; brand_user_id: number; enabled: boolean; priority: number; created_by: number | null; created_name: string | null;
  created_at: string; updated_at: string; last_run_at: string | null; last_triggered_at: string | null; next_run_at: string | null;
  note: string | null;
};

export const TT_RULE_COLS = `id, brand_user_id, scope, name, enabled, trigger_mode, check_interval_min, effective_start, effective_end,
  timezone, status_filter, priority, targets, branches, template, note, created_by, created_name,
  created_at::text AS created_at, updated_at::text AS updated_at, last_run_at::text AS last_run_at,
  last_triggered_at::text AS last_triggered_at, next_run_at::text AS next_run_at`;

const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
export function toTtRule(r: any): TtRuleRow {
  const t = obj<any>(r.targets) ?? {};
  return {
    ...r, id: Number(r.id), brand_user_id: Number(r.brand_user_id), created_by: r.created_by == null ? null : Number(r.created_by),
    targets: {
      advertiser_ids: Array.isArray(t.advertiser_ids) ? t.advertiser_ids.map(String) : [],
      label_ids: Array.isArray(t.label_ids) ? t.label_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [],
    },
    branches: obj(r.branches) ?? [], status_filter: obj(r.status_filter) ?? [],
    check_interval_min: Number(r.check_interval_min), priority: Number(r.priority ?? 0),
  };
}
export async function loadTtRule(bid: number, id: number): Promise<TtRuleRow | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null; // a missing/garbled id is "not found", never a DB error
  const r = await db.prepare(`SELECT ${TT_RULE_COLS} FROM ads_rules WHERE id = ? AND brand_user_id = ? AND engine = 'ads'`).get<any>(id, bid);
  return r ? toTtRule(r) : null;
}

/* ── Objects ────────────────────────────────────────────────────── */

export type TtObj = {
  id: string; name: string; level: TtScope; adv: string; ctype: AdsCtype; currency: string;
  campaign_id: string; campaign_name: string; adgroup_id: string | null; adgroup_name: string | null;
  status: string; secondary: string | null; delivery: TtStatus;
  budget: number | null; budget_mode: string | null; bid: number | null; bid_type: string | null;
  created_ms: number | null; objective: string;
  /** Bahan Kreatif: the Smart+ ad the creative sits in, and the ids the creative report may key it by. */
  ad_id?: string | null; ad_name?: string | null; match_ids?: string[];
};
type Vals = Record<string, number>;
type TtCtx = {
  bid: number; demo: boolean; tz: string; today: string; token: string | null; scope: TtScope;
  metrics: string[]; campaignsByAdv: Map<string, string[]>; reports: Map<string, Promise<Map<string, Vals>>>;
  objects: TtObj[];
  /** Bahan Kreatif: creatives switched on per Smart+ ad (before the status filter), for "keep one on". */
  onByAd: Map<string, number>;
};

/** TikTok's delivery state → the rule's status filter. */
function delivery(status: string, secondary: string | null): TtStatus {
  if (status === "DISABLE") return "paused";
  if (status !== "ENABLE") return "not_delivering";
  if (!secondary) return "delivering";
  return /DELIVERY_OK|_STATUS_ENABLE$|LEARN|LIMITED|_STATUS_ALL$/.test(secondary) ? "delivering" : "not_delivering";
}
const mytMs = (s: string | null | undefined) => {
  if (!s) return null;
  const t = Date.parse(`${s.replace(" ", "T")}:00+08:00`);
  return Number.isFinite(t) ? t : null;
};
const utcMs = (s: unknown) => {
  if (!s) return null;
  const t = Date.parse(`${String(s).replace(" ", "T")}Z`);
  return Number.isFinite(t) ? t : null;
};
const pos = (v: unknown) => { const n = nOrNull(v); return n != null && n > 0 ? n : null; };
const chunk100 = (xs: string[]) => xs.slice(0, 100);

type SpAdLike = { ad_id: string; adgroup_id: string; name: string; creatives: { material_id: string; status: string; label: string; video_id: string | null; tiktok_item_id: string | null; images?: string[] }[] };
/** One Smart+ ad → its creatives as rule objects. A creative that is off = Dihentikan sementara; on inside an ad that is not delivering = Tidak dihantar. */
function materialObjs(
  ad: SpAdLike, adDelivery: TtStatus, c: { campaign_id: string; name: string; objective: string },
  adv: string, currency: string, adgroupName: string | null, created: number | null,
): TtObj[] {
  return ad.creatives.filter((cr) => cr.material_id).map((cr): TtObj => ({
    id: cr.material_id, name: cr.label, level: "material", adv, ctype: "SMART", currency, campaign_id: c.campaign_id, campaign_name: c.name,
    adgroup_id: ad.adgroup_id, adgroup_name: adgroupName, status: cr.status, secondary: null,
    delivery: cr.status !== "ENABLE" ? "paused" : adDelivery === "delivering" ? "delivering" : "not_delivering",
    budget: null, budget_mode: null, bid: null, bid_type: null, created_ms: created, objective: c.objective,
    ad_id: ad.ad_id, ad_name: ad.name,
    match_ids: [cr.material_id, cr.video_id, cr.tiktok_item_id, ...(cr.images ?? [])].filter((x): x is string => !!x),
  }));
}

async function loadObjects(r: TtRuleRow, ctx: TtCtx): Promise<{ objects: TtObj[]; error: string | null }> {
  // Direct accounts + the accounts bound to its labels right now. Never call the loader with an empty list
  // (that would read every account of the brand).
  const { ids } = await resolveTtTargets(r.brand_user_id, r.targets);
  if (!ids.length) return { objects: [], error: "Label sasaran belum ada akaun iklan — ikat akaun iklan pada label di tab Label." };
  const pay = await loadAdsCampaigns(r.brand_user_id, ids);
  ctx.demo = pay.demo;
  if (!pay.accounts.length) return { objects: [], error: "Tiada akaun iklan sasaran yang masih disambung." };
  if (!pay.demo && !pay.scope.ok) return { objects: [], error: pay.scope.message ?? "Token TikTok ini belum ada kebenaran iklan — sila sambung semula akaun iklan TikTok." };
  const errs = pay.accounts.filter((a) => a.error).map((a) => `${a.advertiser_name}: ${a.error}`);
  // Bahan Kreatif: Upgraded Smart+ campaigns only (TikTok's creative endpoints are /smart_plus/ only).
  const camps = pay.campaigns.filter((c) => c.status !== "DELETE" && (r.scope !== "material" || c.ctype === "SMART"));
  if (r.scope === "material" && !camps.length)
    return { objects: [], error: errs.length ? errs.join(" · ").slice(0, 300) : "Tiada kempen Smart+ dalam akaun iklan sasaran — peraturan Bahan Kreatif hanya untuk iklan Smart+." };
  const cur = new Map(pay.accounts.map((a) => [a.advertiser_id, a.currency]));
  for (const a of pay.accounts) ctx.campaignsByAdv.set(a.advertiser_id, camps.filter((c) => c.advertiser_id === a.advertiser_id).map((c) => c.campaign_id));
  const cById = new Map(camps.map((c) => [`${c.advertiser_id}:${c.campaign_id}`, c]));

  if (r.scope === "campaign") {
    const objects = camps.map((c): TtObj => ({
      id: c.campaign_id, name: c.name, level: "campaign", adv: c.advertiser_id, ctype: c.ctype, currency: c.currency,
      campaign_id: c.campaign_id, campaign_name: c.name, adgroup_id: null, adgroup_name: null,
      status: c.status, secondary: c.secondary_status, delivery: delivery(c.status, c.secondary_status),
      budget: c.budget, budget_mode: c.budget_mode, bid: null, bid_type: null, created_ms: mytMs(c.created), objective: c.objective,
    }));
    return { objects, error: errs.length ? errs.join(" · ").slice(0, 300) : null };
  }

  const out: TtObj[] = [];
  const conn = await getConn(r.brand_user_id);
  if (!pay.demo && conn?.access_token_enc) ctx.token = decryptToken(conn.access_token_enc);
  for (const a of pay.accounts) {
    const adv = a.advertiser_id;
    const mine = camps.filter((c) => c.advertiser_id === adv);
    if (!mine.length) continue;
    const ccy = cur.get(adv) ?? "MYR";
    const campOf = (cid: string) => cById.get(`${adv}:${cid}`);
    if (pay.demo) {
      for (const c of mine) {
        const d = c.ctype === "SMART" ? await loadSmartDetail(r.brand_user_id, adv, c.campaign_id) : await loadManualDetail(r.brand_user_id, adv, c.campaign_id);
        if (!d) continue;
        const created = mytMs(c.created) ?? Date.now() - 5 * 86_400_000;
        const gName = new Map(d.adgroups.map((g) => [g.adgroup_id, g.name]));
        if (r.scope === "adgroup") {
          for (const g of d.adgroups) out.push({
            id: g.adgroup_id, name: g.name, level: "adgroup", adv, ctype: c.ctype, currency: ccy, campaign_id: c.campaign_id, campaign_name: c.name,
            adgroup_id: g.adgroup_id, adgroup_name: g.name, status: g.status,
            secondary: c.status === "ENABLE" ? g.secondary_status : "ADGROUP_STATUS_CAMPAIGN_DISABLE",
            delivery: c.status === "ENABLE" ? delivery(g.status, g.secondary_status) : g.status === "DISABLE" ? "paused" : "not_delivering",
            budget: g.budget, budget_mode: g.budget_mode, bid: g.info?.bid ?? null, bid_type: g.bid_type, created_ms: created, objective: c.objective,
          });
        } else if (r.scope === "material") {
          for (const x of d.ads as SpAd[]) {
            const live = c.status === "ENABLE" && (d.adgroups.find((g) => g.adgroup_id === x.adgroup_id)?.status ?? "ENABLE") === "ENABLE";
            const adDel: TtStatus = x.status === "DISABLE" ? "paused" : live && x.review !== "rejected" ? delivery(x.status, x.secondary_status) : "not_delivering";
            out.push(...materialObjs(x, adDel, c, adv, ccy, gName.get(x.adgroup_id) ?? null, created));
          }
        } else {
          for (const x of d.ads) {
            const live = c.status === "ENABLE" && (d.adgroups.find((g) => g.adgroup_id === x.adgroup_id)?.status ?? "ENABLE") === "ENABLE";
            out.push({
              id: x.ad_id, name: x.name, level: "ad", adv, ctype: c.ctype, currency: ccy, campaign_id: c.campaign_id, campaign_name: c.name,
              adgroup_id: x.adgroup_id, adgroup_name: gName.get(x.adgroup_id) ?? null, status: x.status, secondary: x.secondary_status,
              delivery: x.status === "DISABLE" ? "paused" : live && x.review !== "rejected" ? delivery(x.status, x.secondary_status) : "not_delivering",
              budget: null, budget_mode: null, bid: null, bid_type: null, created_ms: created, objective: c.objective,
            });
          }
        }
      }
      continue;
    }
    if (!ctx.token) return { objects: [], error: "Sambung akaun iklan TikTok dahulu di tab Sambungan." };
    const token = ctx.token;
    const manualIds = chunk100(mine.filter((c) => c.ctype === "MANUAL").map((c) => c.campaign_id));
    const smartIds = chunk100(mine.filter((c) => c.ctype === "SMART").map((c) => c.campaign_id));
    try {
      await withTtContext(r.brand_user_id, "sync", 40_000, async () => {
        if (r.scope === "adgroup") {
          if (manualIds.length)
            for (const x of await pages("/adgroup/get/", token, { advertiser_id: adv, filtering: { campaign_ids: manualIds } }, 1000, 3)) {
              const g = parseManualAdgroup(x);
              const c = campOf(g.campaign_id);
              if (!c || g.status === "DELETE" || !g.adgroup_id) continue;
              out.push({
                id: g.adgroup_id, name: g.name, level: "adgroup", adv, ctype: "MANUAL", currency: ccy, campaign_id: g.campaign_id, campaign_name: c.name,
                adgroup_id: g.adgroup_id, adgroup_name: g.name, status: g.status, secondary: g.secondary_status, delivery: delivery(g.status, g.secondary_status),
                budget: g.budget, budget_mode: g.budget_mode, bid: pos(x.conversion_bid_price) ?? pos(x.bid_price), bid_type: g.bid_type,
                created_ms: utcMs(x.create_time), objective: c.objective,
              });
            }
          if (smartIds.length)
            for (const x of await pages("/smart_plus/adgroup/get/", token, { advertiser_id: adv, filtering: { campaign_ids: smartIds } }, 100, 5)) {
              const g = parseSmartAdgroup(x);
              const c = campOf(g.campaign_id);
              if (!c || g.status === "DELETE" || !g.adgroup_id) continue;
              out.push({
                id: g.adgroup_id, name: g.name, level: "adgroup", adv, ctype: "SMART", currency: ccy, campaign_id: g.campaign_id, campaign_name: c.name,
                adgroup_id: g.adgroup_id, adgroup_name: g.name, status: g.status, secondary: g.secondary_status, delivery: delivery(g.status, g.secondary_status),
                budget: g.budget, budget_mode: g.budget_mode, bid: null, bid_type: g.bid_type, created_ms: utcMs(x.create_time), objective: c.objective,
              });
            }
          return;
        }
        if (manualIds.length)
          for (const x of await pages("/ad/get/", token, { advertiser_id: adv, filtering: { campaign_ids: manualIds } }, 1000, 3)) {
            const ad = parseManualAd(x, new Set());
            const c = campOf(ad.campaign_id);
            if (!c || ad.status === "DELETE" || !ad.ad_id) continue;
            out.push({
              id: ad.ad_id, name: ad.name, level: "ad", adv, ctype: "MANUAL", currency: ccy, campaign_id: ad.campaign_id, campaign_name: c.name,
              adgroup_id: ad.adgroup_id, adgroup_name: x.adgroup_name ? str(x.adgroup_name) : null, status: ad.status, secondary: ad.secondary_status,
              delivery: delivery(ad.status, ad.secondary_status), budget: null, budget_mode: null, bid: null, bid_type: null,
              created_ms: utcMs(x.create_time), objective: c.objective,
            });
          }
        if (smartIds.length)
          for (const x of await pages("/smart_plus/ad/get/", token, { advertiser_id: adv, filtering: { campaign_ids: smartIds }, include_effective_status: true }, 100, 5)) {
            const ad = parseAd(x);
            const c = campOf(ad.campaign_id);
            if (!c || ad.status === "DELETE" || !ad.ad_id) continue;
            if (r.scope === "material") {
              const adDel: TtStatus = ad.status === "DISABLE" ? "paused" : c.status === "ENABLE" && ad.review !== "rejected" ? delivery(ad.status, ad.secondary_status) : "not_delivering";
              out.push(...materialObjs(ad, adDel, c, adv, ccy, x.adgroup_name ? str(x.adgroup_name) : null, utcMs(x.create_time)));
              continue;
            }
            out.push({
              id: ad.ad_id, name: ad.name, level: "ad", adv, ctype: "SMART", currency: ccy, campaign_id: ad.campaign_id, campaign_name: c.name,
              adgroup_id: ad.adgroup_id, adgroup_name: x.adgroup_name ? str(x.adgroup_name) : null, status: ad.status, secondary: ad.secondary_status,
              delivery: delivery(ad.status, ad.secondary_status), budget: null, budget_mode: null, bid: null, bid_type: null,
              created_ms: utcMs(x.create_time), objective: c.objective,
            });
          }
      });
    } catch (e: any) {
      errs.push(`${a.advertiser_name}: ${String(e?.message || e).slice(0, 160)}`);
    }
  }
  return { objects: out, error: errs.length ? errs.join(" · ").slice(0, 300) : null };
}

/* ── Numbers (one report per account per window per check) ──────── */

const SALE = ["conversion", "complete_payment", "onsite_shopping"];
function neededMetrics(r: TtRuleInput): string[] {
  const s = new Set<string>(["spend"]);
  const add = (k: string) => {
    const m = TT_METRIC[k];
    if (!m || !m.windowed || m.unavailable) return;
    // The Smart+ creative report refuses conversion_rate: computed from conversion ÷ clicks.
    if (r.scope === "material" && k === "conversion_rate") { s.add("conversion"); s.add("clicks"); return; }
    if (m.src) s.add(m.src);
    if (k === "cost_per_landing_page_view") { s.add("total_landing_page_view"); }
    if (k === "landing_page_view_rate") { s.add("total_landing_page_view"); s.add("clicks"); }
  };
  for (const b of r.branches) {
    for (const c of ttCondsOf(b.conditions)) add(c.metric);
    if (b.top_n) add(b.top_n.metric);
    if (b.actions.some((a) => a.code === "custom_close_other_ads")) SALE.forEach((k) => s.add(k));
  }
  return [...s];
}

const rangeKey = (range: DayRange | null) => (range ? `${range.from}-${range.to}` : "life");
const LEVEL: Record<Exclude<TtScope, "material">, { dl: string; key: string }> = {
  campaign: { dl: "AUCTION_CAMPAIGN", key: "campaign_id" }, adgroup: { dl: "AUCTION_ADGROUP", key: "adgroup_id" }, ad: { dl: "AUCTION_AD", key: "ad_id" },
};

/** Bahan Kreatif: TikTok's Smart+ creative report, one read per account per window (ad × main creative id). */
async function fetchMaterialReport(ctx: TtCtx, adv: string, range: DayRange | null): Promise<Map<string, Vals>> {
  const cids = (ctx.campaignsByAdv.get(adv) ?? []).slice(0, 200);
  const m = new Map<string, Vals>();
  if (!cids.length) return m;
  const dates = range ? { start_date: addDays(ctx.today, -range.from), end_date: addDays(ctx.today, -range.to) } : { query_lifetime: true };
  const rows = await withTtContext(ctx.bid, "sync", 30_000, async () => {
    const out: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const d = await ttFetch("/smart_plus/material_report/overview/", {
        token: ctx.token!, bigIntSafe: true,
        query: {
          advertiser_id: adv, dimensions: ["smart_plus_ad_id", "main_material_id"], metrics: ctx.metrics,
          filtering: { campaign_ids: cids }, ...dates, page, page_size: 100,
        },
      });
      out.push(...(Array.isArray(d?.list) ? d.list : []));
      if (Number(d?.page_info?.total_page ?? 1) <= page) break;
    }
    return out;
  });
  for (const r of rows) {
    const dim = r?.dimensions ?? {};
    const ad = str(dim.smart_plus_ad_id), mid = str(dim.main_material_id);
    if (!ad || !mid) continue;
    const x = r.metrics ?? {};
    const v: Vals = {};
    for (const k of ctx.metrics) v[k] = num(x[k]);
    m.set(`${ad}|${mid}`, v);
  }
  return m;
}

async function fetchReport(ctx: TtCtx, adv: string, range: DayRange | null): Promise<Map<string, Vals>> {
  if (ctx.scope === "material") return fetchMaterialReport(ctx, adv, range);
  const lv = LEVEL[ctx.scope];
  const cids = ctx.campaignsByAdv.get(adv) ?? [];
  const dates = range ? { start_date: addDays(ctx.today, -range.from), end_date: addDays(ctx.today, -range.to) } : { query_lifetime: true };
  const base = {
    advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION", data_level: lv.dl, dimensions: [lv.key],
    metrics: ctx.metrics, page_size: 1000, ...dates,
  };
  const filt = cids.length && cids.length <= 100 ? { filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify(cids) }] } : {};
  const run = async (q: Record<string, unknown>) => {
    const rows: any[] = [];
    for (let page = 1; page <= 5; page++) {
      const d = await ttFetch("/report/integrated/get/", { token: ctx.token!, bigIntSafe: true, query: { ...q, page } });
      rows.push(...(d.list ?? []));
      if (Number(d.page_info?.total_page ?? 1) <= page) break;
    }
    return rows;
  };
  const rows = await withTtContext(ctx.bid, "sync", 30_000, async () => {
    try { return await run({ ...base, ...filt }); } catch (e) { if (!("filtering" in filt)) throw e; return run(base); }
  });
  const m = new Map<string, Vals>();
  for (const r of rows) {
    const x = r.metrics ?? {};
    const v: Vals = {};
    for (const k of ctx.metrics) v[k] = num(x[k]);
    m.set(str(r.dimensions?.[lv.key]), v);
  }
  return m;
}

/** Demo brands: deterministic numbers (no TikTok call), consistent with the drawers' today / 7-day figures. */
function demoVals(o: TtObj, range: DayRange | null, metrics: string[]): Vals {
  const days = range ? range.from - range.to + 1 : 30;
  const on = o.status === "ENABLE" && o.delivery !== "not_delivering";
  const base = range && range.from === 0 && range.to === 0 ? demoMetric(`${o.id}t`, 1, on, o.objective)
    : range && range.from === 6 && range.to === 0 ? demoMetric(o.id, 7, on, o.objective)
    : demoMetric(`${o.id}:${rangeKey(range)}`, days, on || o.status === "DISABLE", o.objective);
  const h = hash(o.id);
  const conv = Math.round(base.clicks * ((h % 7) / 100));
  const v: Vals = {
    spend: base.spend, billed_cost: base.spend, impressions: base.impressions, clicks: base.clicks, reach: base.reach,
    result: base.results, conversion: conv, real_time_conversion: conv,
    cpc: base.clicks ? base.spend / base.clicks : 0, cpm: base.impressions ? (base.spend / base.impressions) * 1000 : 0,
    ctr: base.impressions ? (base.clicks / base.impressions) * 100 : 0, frequency: base.reach ? base.impressions / base.reach : 0,
    cost_per_conversion: conv ? base.spend / conv : 0, real_time_cost_per_conversion: conv ? base.spend / conv : 0,
    cost_per_result: base.results ? base.spend / base.results : 0, result_rate: base.impressions ? (base.results / base.impressions) * 100 : 0,
    conversion_rate: base.clicks ? (conv / base.clicks) * 100 : 0, complete_payment: Math.round(conv * 0.6),
    onsite_shopping: Math.round(conv * 0.5),
  };
  for (const k of metrics) {
    if (v[k] !== undefined) continue;
    const hk = hash(`${o.id}:${k}`);
    if (/^cost_per|_cost_per|^cpa/.test(k)) v[k] = base.spend > 0 ? 2 + (hk % 4000) / 100 : 0;
    else if (/rate|roas|ctr/.test(k)) v[k] = base.impressions > 0 ? (hk % 500) / 100 : 0;
    else if (/value/.test(k)) v[k] = Math.round(base.spend * ((hk % 300) / 100) * 100) / 100;
    else if (k === "average_video_play") v[k] = base.impressions > 0 ? (hk % 120) / 10 : 0;
    else v[k] = Math.round(base.impressions * ((hk % 50) / 10000));
  }
  return v;
}

async function valsOf(ctx: TtCtx, o: TtObj, range: DayRange | null): Promise<Vals> {
  if (ctx.demo) return demoVals(o, range, ctx.metrics);
  const key = `${o.adv}|${rangeKey(range)}`;
  if (!ctx.reports.has(key)) ctx.reports.set(key, fetchReport(ctx, o.adv, range));
  const rep = await ctx.reports.get(key)!;
  if (o.level === "material") {
    // The report keys a creative by its main material id: the ad material id, or the video / post / image id behind it.
    for (const id of o.match_ids ?? [o.id]) { const v = rep.get(`${o.ad_id}|${id}`); if (v) return v; }
    return {};
  }
  return rep.get(o.id) ?? {};
}

const COST_PER = /^(cpa|cpc|cpm|cost_per_|real_time_cost_per|web_cost_per)/;
async function windowValue(ctx: TtCtx, o: TtObj, metric: string, range: DayRange | null): Promise<number | null> {
  const m = TT_METRIC[metric];
  if (!m) return null;
  const v = await valsOf(ctx, o, range);
  let x: number | null;
  if (o.level === "material" && metric === "conversion_rate") { const c = v.clicks ?? 0; x = c > 0 ? ((v.conversion ?? 0) / c) * 100 : null; }
  else if (metric === "cost_per_landing_page_view") { const l = v.total_landing_page_view ?? 0; x = l > 0 ? (v.spend ?? 0) / l : null; }
  else if (metric === "landing_page_view_rate") { const c = v.clicks ?? 0; x = c > 0 ? ((v.total_landing_page_view ?? 0) / c) * 100 : null; }
  else x = m.src && v[m.src] !== undefined ? v[m.src] : 0;
  // TikTok reports a cost-per figure of 0 when nothing was counted: that is "no data", not a cost of 0.
  if (x === 0 && COST_PER.test(metric)) return null;
  return x;
}

async function attrValue(ctx: TtCtx, o: TtObj, metric: string): Promise<number | string | null> {
  switch (metric) {
    case "campaign_name": return o.campaign_name;
    case "adgroup_name": return o.adgroup_name;
    case "ad_name": return o.level === "ad" ? o.name : o.level === "material" ? o.ad_name ?? null : null;
    case "campaign_id": return o.campaign_id;
    case "adgroup_id": return o.adgroup_id;
    case "ad_id": return o.level === "ad" ? o.id : o.level === "material" ? o.ad_id ?? null : null;
    case "material_name": return o.level === "material" ? o.name : null;
    case "material_id": return o.level === "material" ? o.id : null;
    case "after_time_hour": return o.created_ms ? (Date.now() - o.created_ms) / 3_600_000 : null;
    case "budget_amount": return o.budget;
    case "budget_usage_rate":
    case "remaining_budget": {
      if (o.budget == null || !(o.budget > 0)) return null;
      const life = /TOTAL/i.test(o.budget_mode ?? "");
      const spend = (await valsOf(ctx, o, life ? null : { from: 0, to: 0 })).spend ?? 0;
      return metric === "budget_usage_rate" ? (spend / o.budget) * 100 : o.budget - spend;
    }
  }
  return null;
}

/* ── Conditions ─────────────────────────────────────────────────── */

export type TtSnap = {
  metric: string; label: string; op: string; threshold: number | string;
  actual: number | string | null; a?: number | null; b?: number | null; ok: boolean; note?: string | null; cond?: TtCond;
};
const T0 = (k: string, p?: Record<string, string | number>) => (p ? k.replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? "")) : k);
const round = (n: number | null, d = 4) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
function cmpNum(op: string, a: number | null, b: number): boolean {
  if (a == null || !Number.isFinite(a)) return false;
  const x = Math.round(a * 10000) / 10000, y = Math.round(b * 10000) / 10000;
  return op === "greater" ? x > y : op === "greater_or_equal" ? x >= y : op === "less" ? x < y
    : op === "less_or_equal" ? x <= y : op === "equal" ? x === y : op === "not_equal" ? x !== y : false;
}

async function evalCond(ctx: TtCtx, o: TtObj, c: TtCond): Promise<TtSnap> {
  const m = TT_METRIC[c.metric];
  const base = { metric: c.metric, label: ttCondText(c, T0), op: c.op, threshold: c.value, cond: c };
  if (!m) return { ...base, actual: null, ok: false, note: "Metrik tidak dikenali." };
  if (m.unavailable) return { ...base, actual: null, ok: false, note: m.tip ?? "TikTok belum memberikan metrik ini melalui API laporan — syarat ini tidak akan dipenuhi." };
  if (m.kind === "name" || m.kind === "id") {
    const raw = await attrValue(ctx, o, c.metric);
    const actual = raw == null ? null : String(raw);
    const v = String(c.value);
    let ok = false;
    if (actual != null) {
      if (c.op === "like") ok = actual.toLowerCase().includes(v.toLowerCase());
      else if (c.op === "not_like") ok = !actual.toLowerCase().includes(v.toLowerCase());
      else if (c.op === "str_equal") ok = actual.trim().toLowerCase() === v.trim().toLowerCase();
      else if (c.op === "str_not_equal") ok = actual.trim().toLowerCase() !== v.trim().toLowerCase();
      else if (c.op === "in") ok = v.split(",").includes(actual);
      else if (c.op === "not_in") ok = !v.split(",").includes(actual);
    }
    return { ...base, actual, ok, note: actual == null ? "Tiada data." : null };
  }
  const thr = Number(c.value);
  if (!m.windowed) {
    const raw = await attrValue(ctx, o, c.metric);
    const actual = raw == null || raw === "" ? null : Number(raw);
    return { ...base, actual: round(actual), ok: cmpNum(c.op, actual, thr), note: actual == null ? "Tiada data." : null };
  }
  if (c.compare !== "value") {
    const cm = COMPARES.find((x) => x.key === c.compare);
    const ra = c.compare === "custom" ? c.cmp_a! : cm!.a!, rb = c.compare === "custom" ? c.cmp_b! : cm!.b!;
    const a = await windowValue(ctx, o, c.metric, ra);
    const b = await windowValue(ctx, o, c.metric, rb);
    const change = a == null || b == null || b === 0 ? null : ((a - b) / Math.abs(b)) * 100;
    return { ...base, actual: round(change, 2), a: round(a), b: round(b), ok: cmpNum(c.op, change, thr), note: change == null ? "Tiada asas perbandingan (nilai B kosong)." : null };
  }
  const actual = await windowValue(ctx, o, c.metric, ttRange(c));
  return { ...base, actual: round(actual), ok: cmpNum(c.op, actual, thr), note: actual == null ? "Tiada data." : null };
}

async function evalGroup(ctx: TtCtx, o: TtObj, g: TtGroup, out: TtSnap[]): Promise<boolean> {
  const res: boolean[] = [];
  for (const it of g.items) res.push(isTtGroup(it) ? await evalGroup(ctx, o, it, out) : (out.push(await evalCond(ctx, o, it)), out[out.length - 1].ok));
  if (!res.length) return true;
  return g.logic === "OR" ? res.some(Boolean) : res.every(Boolean);
}

/* ── Prepare: objects → branches ────────────────────────────────── */

type Assigned = { obj: TtObj; branch: number; snaps: TtSnap[] };
type Prepared = { ctx: TtCtx; objects: TtObj[]; assigned: Assigned[]; perBranch: Assigned[][]; snapsByObj: Map<string, TtSnap[][]>; warning: string | null };

const isClose = (b: TtBranch) => b.actions.some((a) => a.code === "custom_close_other_ads");
/** "Close other ads on first sale": only the conditions' time window is used (AdRate). */
const closeWindow = (b: TtBranch): DayRange | null => {
  const c = ttCondsOf(b.conditions).find((x) => TT_METRIC[x.metric]?.windowed && x.compare === "value");
  return c ? ttRange(c) : { from: 0, to: 0 };
};

async function prepare(r: TtRuleRow): Promise<Prepared | { error: string }> {
  const tz = validTz(r.timezone || "Asia/Kuala_Lumpur");
  const ctx: TtCtx = {
    bid: r.brand_user_id, demo: false, tz, today: localParts(new Date(), tz).day, token: null, scope: r.scope,
    metrics: neededMetrics(r), campaignsByAdv: new Map(), reports: new Map(), objects: [], onByAd: new Map(),
  };
  if (!r.targets.advertiser_ids.length && !r.targets.label_ids?.length) return { error: "Pilih sekurang-kurangnya satu akaun iklan sasaran." };
  const lo = await loadObjects(r, ctx);
  if (!lo.objects.length && lo.error) return { error: lo.error };
  if (r.scope === "material")
    for (const o of lo.objects) if (o.ad_id && o.status === "ENABLE") ctx.onByAd.set(o.ad_id, (ctx.onByAd.get(o.ad_id) ?? 0) + 1);
  const filt = new Set(r.status_filter);
  const objects = lo.objects.filter((o) => !filt.size || filt.has(o.delivery)).slice(0, 2000);
  ctx.objects = objects;
  const assigned: Assigned[] = [];
  const perBranch: Assigned[][] = r.branches.map(() => []);
  const snapsByObj = new Map<string, TtSnap[][]>();
  const remaining = new Set(objects.map((o) => o.id));
  for (let bi = 0; bi < r.branches.length; bi++) {
    const b = r.branches[bi];
    const pool = objects.filter((o) => remaining.has(o.id));
    if (isClose(b)) {
      const win = closeWindow(b);
      const sales = new Map<string, number>();
      for (const o of pool) {
        const v = await valsOf(ctx, o, win);
        sales.set(o.id, SALE.reduce((s, k) => s + (v[k] ?? 0), 0));
      }
      const hot = new Set(pool.filter((o) => (sales.get(o.id) ?? 0) > 0).map((o) => o.adgroup_id));
      for (const o of pool) {
        remaining.delete(o.id);
        const s = sales.get(o.id) ?? 0;
        const snap: TtSnap = {
          metric: "sales", label: "Jualan dalam julat masa syarat", op: "equal", threshold: 0, actual: s, ok: hot.has(o.adgroup_id) && s === 0,
          note: !hot.has(o.adgroup_id) ? "Ad group ini belum ada jualan." : s > 0 ? "Iklan ini sudah ada jualan — dikekalkan." : "Iklan lain dalam ad group ini sudah ada jualan.",
        };
        const a = { obj: o, branch: bi, snaps: [snap] };
        assigned.push(a);
        snapsByObj.set(o.id, [...(snapsByObj.get(o.id) ?? []), [snap]]);
        if (snap.ok && o.status === "ENABLE") perBranch[bi].push(a);
      }
      continue;
    }
    for (const o of pool) {
      const snaps: TtSnap[] = [];
      const ok = await evalGroup(ctx, o, b.conditions, snaps);
      snapsByObj.set(o.id, [...(snapsByObj.get(o.id) ?? []), snaps]);
      if (ok) {
        remaining.delete(o.id);
        const a = { obj: o, branch: bi, snaps };
        assigned.push(a);
        perBranch[bi].push(a);
      }
    }
  }
  return { ctx, objects, assigned, perBranch, snapsByObj, warning: lo.error };
}

/** Match mode: All → every match; Any → one per check; Top N → per ad account, ranked by the sort metric. */
async function select(ctx: TtCtx, b: TtBranch, list: Assigned[]): Promise<Assigned[]> {
  if (b.match === "any_match") return list.slice(0, 1);
  if (b.match !== "top_n_match" || !b.top_n) return list;
  const tn = b.top_n;
  const m = TT_METRIC[tn.metric];
  const scored: { a: Assigned; v: number | null }[] = [];
  for (const a of list)
    scored.push({ a, v: m?.windowed ? await windowValue(ctx, a.obj, tn.metric, ttRange(tn)) : ((x) => (x == null ? null : Number(x)))(await attrValue(ctx, a.obj, tn.metric)) });
  const byAdv = new Map<string, typeof scored>();
  for (const s of scored) byAdv.set(s.a.obj.adv, [...(byAdv.get(s.a.obj.adv) ?? []), s]);
  const out: Assigned[] = [];
  for (const xs of byAdv.values()) {
    xs.sort((x, y) => {
      const xv = x.v ?? (tn.order === "desc" ? -Infinity : Infinity), yv = y.v ?? (tn.order === "desc" ? -Infinity : Infinity);
      return tn.order === "desc" ? yv - xv : xv - yv;
    });
    out.push(...xs.slice(0, tn.count).map((s) => s.a));
  }
  return out;
}

export type TtDryRow = {
  id: string; name: string; level: TtScope; adv: string; campaign: string; status: TtStatus;
  branch: number | null; would: boolean; snaps: TtSnap[][]; note: string | null;
  /** Bahan Kreatif: the Smart+ ad the creative sits in. */
  ad?: string | null;
};

export const KEEP_ONE_ON = "Sekurang-kurangnya satu kreatif mesti kekal hidup dalam iklan ini.";

/** Condition Dry Run: actual vs threshold per object, which branch matched and whether it would act. Never writes. */
export async function ttDryRun(r: TtRuleRow): Promise<{ rows: TtDryRow[]; error: string | null; warning: string | null; demo: boolean; tz: string | null; today: string | null; total: number }> {
  const p = await prepare(r);
  if ("error" in p) return { rows: [], error: p.error, warning: null, demo: false, tz: null, today: null, total: 0 };
  const chosen = new Set<string>();
  // Bahan Kreatif: a "turn off" that would leave its Smart+ ad with no creative on is skipped (same as a real run).
  const kept = new Set<string>();
  const on = new Map(p.ctx.onByAd);
  for (let i = 0; i < r.branches.length; i++) {
    const offs = r.scope === "material" && r.branches[i].actions.some((a) => a.code === "DISABLE");
    for (const a of await select(p.ctx, r.branches[i], p.perBranch[i])) {
      chosen.add(a.obj.id);
      if (!offs || a.obj.status !== "ENABLE" || !a.obj.ad_id) continue;
      const n = on.get(a.obj.ad_id) ?? 0;
      if (n <= 1) kept.add(a.obj.id); else on.set(a.obj.ad_id, n - 1);
    }
  }
  const rows: TtDryRow[] = p.objects.map((o) => {
    const a = p.assigned.find((x) => x.obj.id === o.id);
    const close = a && isClose(r.branches[a.branch]);
    const keep = kept.has(o.id);
    return {
      id: o.id, name: o.name, level: o.level, adv: o.adv, campaign: o.campaign_name, status: o.delivery,
      branch: a ? a.branch : null, would: chosen.has(o.id) && !keep, snaps: p.snapsByObj.get(o.id) ?? [],
      note: keep ? KEEP_ONE_ON
        : a && !chosen.has(o.id) ? (close ? a.snaps[0]?.note ?? null : "Dipadankan tetapi tidak dipilih oleh mod padanan (Satu sahaja / Top N).") : null,
      ad: o.level === "material" ? o.ad_name ?? null : undefined,
    };
  });
  rows.sort((x, y) => Number(y.would) - Number(x.would) || (x.branch ?? 99) - (y.branch ?? 99));
  return { rows: rows.slice(0, 300), error: null, warning: p.warning, demo: p.ctx.demo, tz: p.ctx.tz, today: p.ctx.today, total: rows.length };
}

/* ── Writes: one rule action → the existing planners (lib/adsCampaigns · lib/adsManual · lib/adsSmart) ── */

type CallAction = "status" | "budget" | "bid" | "delete" | "creative_status";
type Call = { action: CallAction; value: Record<string, unknown> };
/** The object a write goes to. A creative is written through its Smart+ ad (level "ad", value.material_id). */
type Target = { adv: string; id: string; level: Exclude<TtScope, "material">; ctype: AdsCtype };
const targetOfObj = (o: TtObj): Target =>
  o.level === "material" ? { adv: o.adv, id: o.ad_id ?? "", level: "ad", ctype: "SMART" } : { adv: o.adv, id: o.id, level: o.level, ctype: o.ctype };

const r2 = (n: number) => Math.round(n * 100) / 100;
function applyChange(code: string, cur: number, v: number): number {
  const [, kind, unit] = code.split(":");
  if (kind === "new") return v;
  if (kind === "inc") return unit === "%" ? cur * (1 + v / 100) : cur + v;
  return unit === "%" ? cur * (1 - v / 100) : cur - v;
}

/** Rule action → planner call. A skip = nothing to do (logged as Skipped with the reason). */
function toCall(o: TtObj, a: TtAction): Call | { skip: string } {
  const code = a.code;
  if (o.level === "material") {
    if (!o.ad_id) return { skip: "Iklan Smart+ bagi bahan kreatif ini tidak dijumpai." };
    if (code === "ENABLE") return o.status === "ENABLE" ? { skip: "Bahan kreatif ini sudah hidup." } : { action: "creative_status", value: { material_id: o.id, operation_status: "ENABLE" } };
    if (code === "DISABLE") return o.status !== "ENABLE" ? { skip: "Bahan kreatif ini sudah dimatikan." } : { action: "creative_status", value: { material_id: o.id, operation_status: "DISABLE" } };
    return { skip: "Tindakan ini tidak disokong untuk bahan kreatif." };
  }
  const lvl = TT_SCOPE_LABEL[o.level];
  if (code === "ENABLE") return o.status === "ENABLE" ? { skip: `${lvl} ini sudah aktif.` } : { action: "status", value: { operation_status: "ENABLE" } };
  if (code === "DISABLE" || code === "custom_close_other_ads") return o.status !== "ENABLE" ? { skip: `${lvl} ini sudah dihentikan sementara.` } : { action: "status", value: { operation_status: "DISABLE" } };
  if (code === "DELETE") return { action: "delete", value: {} };
  if (code.startsWith("budget:")) {
    if (o.level === "ad") return { skip: "Bajet tiada di peringkat iklan." };
    if (o.budget == null) return { skip: o.level === "campaign" ? "Bajet kempen ini ditetapkan di peringkat ad group." : "Ad group ini tiada bajet sendiri." };
    const nb = r2(applyChange(code, o.budget, Number(a.value)));
    if (!(nb > 0)) return { skip: "Bajet baharu mesti lebih daripada 0." };
    if (Math.abs(nb - o.budget) < 0.005) return { skip: "Bajet sama seperti sekarang." };
    return { action: "budget", value: { budget: nb } };
  }
  if (code.startsWith("bid:")) {
    if (o.level !== "adgroup" || o.ctype !== "MANUAL") return { skip: "Bida hanya boleh diubah pada ad group kempen Manual yang guna bida tersuai." };
    if (o.bid_type !== "BID_TYPE_CUSTOM" || o.bid == null) return { skip: "Ad group ini guna bida automatik — tiada bida untuk diubah." };
    const nb = r2(applyChange(code, o.bid, Number(a.value)));
    if (!(nb > 0)) return { skip: "Bida baharu mesti lebih daripada 0." };
    if (Math.abs(nb - o.bid) < 0.005) return { skip: "Bida sama seperti sekarang." };
    return { action: "bid", value: { bid: nb } };
  }
  return { skip: "Tindakan tidak dikenali." };
}

/** Delete: the status endpoint with operation_status DELETE (Manual: /campaign|adgroup|ad/status/update/, Smart+: /smart_plus/…). */
async function planDelete(bid: number, t: Target): Promise<SpPlan> {
  const s = t.level === "campaign" ? await adsCampaignState(bid, t.adv, t.ctype, t.id)
    : t.ctype === "MANUAL" ? await manualState(bid, t.adv, t.level as ManualLevel, t.id) : await smartState(bid, t.adv, t.level, t.id);
  const name = s.level === "campaign" ? s.c.name : s.level === "adgroup" ? s.g.name : s.a.name;
  const status = s.level === "campaign" ? s.c.status : s.level === "adgroup" ? s.g.status : s.a.status;
  if (status === "DELETE") throw new Error("Objek ini sudah dipadam.");
  const smart = t.ctype === "SMART";
  const path = smart ? `/smart_plus/${t.level}/status/update/` : `/${t.level}/status/update/`;
  const ids = t.level === "campaign" ? { campaign_ids: [t.id] } : t.level === "adgroup" ? { adgroup_ids: [t.id] } : smart ? { smart_plus_ad_ids: [t.id] } : { ad_ids: [t.id] };
  return {
    before: { operation_status: status }, after: { operation_status: "DELETE" },
    warnings: ["Padam tidak boleh dibuat asal — TikTok tidak memulihkan objek yang sudah dipadam."],
    path, body: { advertiser_id: t.adv, ...ids, operation_status: "DELETE" }, objectType: t.level, objectName: name, state: s,
  };
}

async function planCall(bid: number, t: Target, call: Call): Promise<SpPlan> {
  if (call.action === "delete") return planDelete(bid, t);
  if (t.level === "campaign") return planAdsAction(bid, t.adv, t.ctype, t.id, call.action as AdsAction, call.value);
  if (t.ctype === "MANUAL") return planManualAction(bid, t.adv, t.level as ManualLevel, t.id, call.action as ManualAction, call.value);
  if (call.action === "bid") throw new Error("Bida hanya boleh diubah pada ad group kempen Manual yang guna bida tersuai.");
  return planSmartAction(bid, t.adv, t.level, t.id, call.action as SpAction, call.value);
}

const verifyOf = (t: Target, call: Call, plan: SpPlan) => (token: string) => {
  if (call.action === "creative_status") return verifySmart(token, t.adv, "ad", t.id, "creative_status");
  const a = call.action === "budget" ? "budget" : "status";
  if (t.level === "campaign") return verifyAdsCampaign(token, t.adv, t.ctype, t.id, a as AdsAction);
  if (t.ctype === "MANUAL") return verifyManual(token, t.adv, t.level as ManualLevel, t.id, plan.expect);
  return verifySmart(token, t.adv, t.level, t.id, a as SpAction);
};

async function write(bid: number, actor: Actor, t: Target, call: Call, plan: SpPlan) {
  const w = await runWrite({
    bid, actor, platform: "smart_plus", advertiserId: t.adv, objectType: plan.objectType, objectId: t.id, objectName: plan.objectName,
    action: call.action, before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
    verify: verifyOf(t, call, plan),
  });
  const ok = w.status === "ok" || w.status === "dry_run";
  if (w.status === "ok") await dropSmartCache(bid, t.adv).catch(() => null);
  return { ok, w };
}

/** Planner errors that mean "nothing to do" (logged as Skipped, not Failed). */
const ALREADY_RX = /sudah aktif|sudah dihentikan sementara|sudah dipadam|sudah hidup|sudah dimatikan|mesti kekal hidup|sama seperti sekarang|Tiada perubahan|ditetapkan di peringkat|tiada bajet sendiri|Bajet tiada di peringkat|bida automatik|tiada bida|Bida hanya/i;

/* ── Executions log ─────────────────────────────────────────────── */

type ExecIn = {
  rule: TtRuleRow; runId: number; ctx: TtCtx; o: TtObj; branch: number; action: TtAction; snaps: TtSnap[];
  result: "success" | "failed" | "skipped" | "pending_approval"; reason?: string | null; error?: string | null;
  before?: unknown; after?: unknown; warnings?: string[]; mode?: string | null; proposalId?: number | null; auditId?: number | null; value?: unknown;
};
async function logExec(e: ExecIn): Promise<number> {
  if (e.result === "skipped") {
    const last = await db
      .prepare(
        `SELECT id, result, reason FROM ads_rule_executions WHERE rule_id = ? AND object_id = ? AND action_code = ? AND account_day = ?::date
          ORDER BY executed_at DESC LIMIT 1`
      )
      .get<{ id: number; result: string; reason: string | null }>(e.rule.id, e.o.id, e.action.code, e.ctx.today);
    if (last && last.result === "skipped" && (last.reason ?? null) === (e.reason ?? null)) return Number(last.id);
  }
  const r = await db
    .prepare(
      `INSERT INTO ads_rule_executions (brand_user_id, rule_id, run_id, rule_name, engine, scope, advertiser_id, store_id, campaign_id,
          object_type, object_id, object_name, branch_idx, action_code, action_value, conditions, before, after, warnings, result,
          reason, error, mode, account_day, proposal_id, audit_id)
       VALUES (?, ?, ?, ?, 'ads', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb,
               ?, ?, ?, ?, ?::date, ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      e.rule.brand_user_id, e.rule.id, e.runId, e.rule.name, e.rule.scope, e.o.adv, e.o.campaign_id,
      e.o.level, e.o.id, e.o.name, e.branch, e.action.code, JSON.stringify(e.value != null ? { ...e.action, call: e.value } : e.action), JSON.stringify(e.snaps),
      JSON.stringify(e.before ?? null), JSON.stringify(e.after ?? null), JSON.stringify(e.warnings ?? []), e.result,
      e.reason ?? null, e.error ? String(e.error).slice(0, 500) : null, e.mode ?? null, e.ctx.today, e.proposalId ?? null, e.auditId ?? null
    );
  return Number(r?.id);
}

/** Once per target per day, and the interval protection. Only actions carried out (success) count. */
async function actionSkip(r: TtRuleRow, o: TtObj, ctx: TtCtx, code: string): Promise<string | null> {
  if (r.trigger_mode === "stop_once_daily") {
    const done = await db
      .prepare(`SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND object_id = ? AND action_code = ? AND account_day = ?::date AND result = 'success' LIMIT 1`)
      .get(r.id, o.id, code, ctx.today);
    if (done) return "Sudah dilaksana hari ini (sekali sehari bagi setiap sasaran).";
  }
  const recent = await db
    .prepare(
      `SELECT 1 AS x FROM ads_rule_executions WHERE rule_id = ? AND object_id = ? AND action_code = ? AND result = 'success'
         AND executed_at > now() - make_interval(mins => ?) LIMIT 1`
    )
    .get(r.id, o.id, code, Math.max(1, r.check_interval_min - 1));
  if (recent) return "Perlindungan selang: peraturan ini sudah bertindak ke atas sasaran ini dalam selang semakan yang sama.";
  return null;
}

/** Another TTAM rule acted on this object (this invocation, or in the last 5 minutes): no tug-of-war. */
async function conflict(r: TtRuleRow, o: TtObj, acted: Map<string, number>): Promise<string | null> {
  const by = acted.get(o.id);
  if (by !== undefined && by !== r.id) return "Konflik: peraturan lain sudah bertindak ke atas sasaran ini dalam semakan ini.";
  const other = await db
    .prepare(
      `SELECT 1 AS x FROM ads_rule_executions WHERE brand_user_id = ? AND engine = 'ads' AND rule_id <> ? AND object_id = ?
          AND result IN ('success', 'pending_approval') AND action_code <> 'notify:webhook' AND executed_at > now() - interval '5 minutes' LIMIT 1`
    )
    .get(r.brand_user_id, r.id, o.id);
  return other ? "Konflik: peraturan lain sudah bertindak ke atas sasaran ini dalam 5 minit lepas." : null;
}

function inWindow(r: TtRuleRow, now = new Date()): boolean {
  if (!r.effective_start && !r.effective_end) return true;
  const t = localParts(now, r.timezone || "Asia/Kuala_Lumpur").time;
  const s = r.effective_start ?? "00:00", e = r.effective_end ?? "23:59";
  return s <= e ? t >= s && t <= e : t >= s || t <= e;
}

const levelTag = (t: Target) => (t.level === "campaign" ? (t.ctype === "MANUAL" ? "manual" : "campaign") : t.ctype === "MANUAL" ? `manual_${t.level}` : t.level);

async function propose(r: TtRuleRow, t: Target, call: Call, plan: SpPlan, currency: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id, object_name,
          level, action, value, before, after, warnings, reason, status, currency, rule_id)
       VALUES (?, NULL, ?, 'smart_plus', ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, 'pending', ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      r.brand_user_id, `Peraturan Auto: ${r.name}`.slice(0, 120), t.adv, t.level, t.id, plan.objectName, levelTag(t), call.action,
      JSON.stringify({ ...call.value, level: t.level, ctype: t.ctype }), JSON.stringify(plan.before ?? null), JSON.stringify(plan.after ?? null),
      JSON.stringify(plan.warnings ?? []), ttRuleSummary(r, T0).slice(0, 1000), currency, r.id
    );
  return Number(row?.id);
}
const linkProposal = (pid: number, eid: number) => db.prepare("UPDATE ads_proposals SET rule_execution_id = ? WHERE id = ?").run(eid, pid);

/* ── One check ──────────────────────────────────────────────────── */

export async function runTtRule(rule: TtRuleRow, acted: Map<string, number> = new Map()): Promise<RunResult> {
  const bid = rule.brand_user_id;
  const reschedule = () => db
    .prepare("UPDATE ads_rules SET last_run_at = now(), next_run_at = now() + make_interval(mins => check_interval_min), runner_until = NULL WHERE id = ?")
    .run(rule.id);
  if (!inWindow(rule)) {
    await db.prepare("UPDATE ads_rules SET next_run_at = now() + make_interval(mins => check_interval_min), runner_until = NULL WHERE id = ?").run(rule.id);
    return { runId: null, status: "skipped", objects: 0, matched: 0, actions: 0, error: null };
  }
  const mode = await rulesMode(bid);
  const wmode: WriteMode = adsWriteModeFor(bid);
  const run = await db
    .prepare(`INSERT INTO ads_rule_runs (brand_user_id, rule_id, kind, status, rules_mode, write_mode) VALUES (?, ?, 'tick', 'running', ?, ?) RETURNING id`)
    .get<{ id: number }>(bid, rule.id, mode, wmode);
  const runId = Number(run?.id);
  await db.prepare(`UPDATE ads_proposals SET status = 'expired', decided_at = now() WHERE rule_id = ? AND status = 'pending'`).run(rule.id);
  await db.prepare(`UPDATE ads_rule_executions SET result = 'expired', decided_at = now() WHERE rule_id = ? AND result = 'pending_approval'`).run(rule.id);

  let objects = 0, matched = 0, actions = 0;
  const finish = async (status: "ok" | "error" | "skipped", error: string | null) => {
    await db.prepare(`UPDATE ads_rule_runs SET status = ?, objects = ?, matched = ?, actions = ?, error = ?, finished_at = now() WHERE id = ?`)
      .run(status, objects, matched, actions, error ? error.slice(0, 500) : null, runId);
    await reschedule();
    if (actions > 0) await db.prepare("UPDATE ads_rules SET last_triggered_at = now() WHERE id = ?").run(rule.id);
    return { runId, status, objects, matched, actions, error };
  };

  let p: Awaited<ReturnType<typeof prepare>>;
  try {
    p = await prepare(rule);
  } catch (e: any) {
    return finish("error", String(e?.message || e));
  }
  if ("error" in p) return finish("skipped", p.error);
  const { ctx } = p;
  objects = p.objects.length;
  const actor: Actor = { id: rule.created_by ?? bid, name: `Peraturan Auto: ${rule.name}`.slice(0, 120), role: "rule" };
  const notifyHits: string[] = [];
  const done = new Set<string>();

  for (let bi = 0; bi < rule.branches.length; bi++) {
    const branch = rule.branches[bi];
    const pick = await select(ctx, branch, p.perBranch[bi]);
    matched += pick.length;
    for (const a of pick) {
      const o = a.obj;
      const t: Target = targetOfObj(o);
      const objSkip = await conflict(rule, o, acted);
      for (const act of branch.actions) {
        const base = { rule, runId, ctx, o, branch: bi, action: act, snaps: a.snaps };
        const skip = objSkip ?? await actionSkip(rule, o, ctx, act.code);
        if (skip) { await logExec({ ...base, result: "skipped", reason: skip }); continue; }
        if (act.code === "notify:webhook") {
          notifyHits.push(o.name);
          await logExec({ ...base, result: "success", reason: "Notifikasi dalam aplikasi dihantar." });
          actions++;
          continue;
        }
        const dupKey = `${o.id}|${act.code}`;
        if (done.has(dupKey)) { await logExec({ ...base, result: "skipped", reason: "Sasaran ini sudah ditindak dalam semakan ini." }); continue; }
        const call = toCall(o, act);
        if ("skip" in call) { await logExec({ ...base, result: "skipped", reason: call.skip }); continue; }
        // Bahan Kreatif: never turn off the last creative that is on in a Smart+ ad (proposals in this check count too).
        const creative = call.action === "creative_status" && o.ad_id ? o.ad_id : null;
        if (creative && call.value.operation_status === "DISABLE" && (ctx.onByAd.get(creative) ?? 0) <= 1) {
          await logExec({ ...base, result: "skipped", reason: KEEP_ONE_ON });
          continue;
        }
        let plan: SpPlan;
        try {
          plan = await planCall(bid, t, call);
        } catch (e: any) {
          const msg = String(e?.message || e);
          const already = ALREADY_RX.test(msg);
          await logExec({ ...base, result: already ? "skipped" : "failed", reason: already ? msg : null, error: already ? null : msg, value: call.value });
          continue;
        }
        try {
          // Padam is irreversible: always a proposal, whatever the brand's mode.
          if (mode === "suggest" || call.action === "delete") {
            const pid = await propose(rule, t, call, plan, o.currency);
            const eid = await logExec({ ...base, result: "pending_approval", proposalId: pid, before: plan.before, after: plan.after, warnings: plan.warnings, value: call.value });
            await linkProposal(pid, eid);
          } else {
            const { ok, w } = await write(bid, actor, t, call, plan);
            await logExec({
              ...base, result: ok ? "success" : "failed", before: plan.before, after: plan.after, warnings: plan.warnings, value: call.value,
              mode: w.mode, auditId: w.auditId, error: ok ? null : w.message,
            });
            if (!ok) continue;
            if (call.action === "status" || call.action === "creative_status") o.status = String(call.value.operation_status);
            if (call.action === "budget") o.budget = Number(call.value.budget);
            if (call.action === "bid") o.bid = Number(call.value.bid);
          }
          if (creative) ctx.onByAd.set(creative, (ctx.onByAd.get(creative) ?? 0) + (call.value.operation_status === "DISABLE" ? -1 : 1));
          done.add(dupKey); acted.set(o.id, rule.id); actions++;
        } catch (e: any) {
          await logExec({ ...base, result: "failed", error: String(e?.message || e), value: call.value });
        }
      }
    }
  }

  if (notifyHits.length) {
    const list = notifyHits.slice(0, 10).join(", ") + (notifyHits.length > 10 ? ` +${notifyHits.length - 10}` : "");
    await notify(bid, { kind: "rule", title: "Peraturan \"{r}\" dicetuskan: {list}", params: { r: rule.name, list }, link: "/brand?tab=ads-log", ruleId: rule.id });
    await postWebhook(bid, `[NL Affiliate] Peraturan "${rule.name}" dicetuskan: ${list}`);
  }
  const pend = await db.prepare("SELECT COUNT(*)::int AS n FROM ads_rule_executions WHERE run_id = ? AND result = 'pending_approval'").get<{ n: number }>(runId);
  if (pend?.n) await notify(bid, { kind: "rule_pending", title: "Peraturan \"{r}\": {n} cadangan menunggu kelulusan anda", params: { r: rule.name, n: pend.n }, link: "/brand?tab=ads-log&pending=1", ruleId: rule.id });
  return finish("ok", p.warning);
}

/* ── Cron ───────────────────────────────────────────────────────── */

export async function hasDueTtRules(): Promise<boolean> {
  const r = await db
    .prepare("SELECT 1 AS x FROM ads_rules WHERE engine = 'ads' AND enabled AND next_run_at <= now() AND (runner_until IS NULL OR runner_until < now()) LIMIT 1")
    .get();
  return !!r;
}

export async function runDueTtRules(budgetMs: number): Promise<{ id: number; status: string; actions: number }[]> {
  const t0 = Date.now();
  const claimed = await db
    .prepare(
      `UPDATE ads_rules SET runner_until = now() + interval '3 minutes'
        WHERE id IN (SELECT id FROM ads_rules WHERE engine = 'ads' AND enabled AND next_run_at <= now() AND (runner_until IS NULL OR runner_until < now())
                      ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED)
        RETURNING ${TT_RULE_COLS}`
    )
    .all<any>();
  const rules = claimed.map(toTtRule).sort((a, b) => a.brand_user_id - b.brand_user_id || a.id - b.id);
  const out: { id: number; status: string; actions: number }[] = [];
  const actedByBrand = new Map<number, Map<string, number>>();
  for (const r of rules) {
    if (Date.now() - t0 > budgetMs - 12_000) {
      await db.prepare("UPDATE ads_rules SET runner_until = NULL WHERE id = ?").run(r.id);
      continue;
    }
    const acted = actedByBrand.get(r.brand_user_id) ?? new Map<string, number>();
    actedByBrand.set(r.brand_user_id, acted);
    try {
      const res = await runTtRule(r, acted);
      out.push({ id: r.id, status: res.status, actions: res.actions });
    } catch (e: any) {
      await db.prepare("UPDATE ads_rules SET runner_until = NULL, next_run_at = now() + make_interval(mins => check_interval_min) WHERE id = ?").run(r.id);
      out.push({ id: r.id, status: `error: ${String(e?.message || e).slice(0, 80)}`, actions: 0 });
    }
  }
  return out;
}

/* ── Approve / reject (Log Aktiviti → Pelaksanaan Peraturan) ─────── */

type PendRow = {
  id: number; rule_id: number | null; advertiser_id: string; campaign_id: string | null; object_id: string; object_name: string | null;
  action_code: string; proposal_id: number | null; p_action: string | null; p_value: any; p_status: string | null;
  /** The proposal's own object (a creative's proposal targets its Smart+ ad; the execution row keeps the creative). */
  p_object_id: string | null;
};
async function pending(bid: number, ids: number[]): Promise<PendRow[]> {
  return db
    .prepare(
      `SELECT e.id, e.rule_id, e.advertiser_id, e.campaign_id, e.object_id, e.object_name, e.action_code, e.proposal_id,
              p.action AS p_action, p.value AS p_value, p.status AS p_status, p.object_id AS p_object_id
         FROM ads_rule_executions e LEFT JOIN ads_proposals p ON p.id = e.proposal_id
        WHERE e.brand_user_id = ? AND e.engine = 'ads' AND e.id = ANY(?::bigint[]) AND e.result = 'pending_approval'`
    )
    .all<PendRow>(bid, ids);
}
function targetOf(e: PendRow): { t: Target; call: Call } {
  const v = obj<any>(e.p_value) ?? {};
  const level = (["campaign", "adgroup", "ad"].includes(v.level) ? v.level : "campaign") as Target["level"];
  const ctype: AdsCtype = v.ctype === "MANUAL" ? "MANUAL" : "SMART";
  const { level: _l, ctype: _c, ...value } = v;
  return { t: { adv: e.advertiser_id, id: e.p_object_id || e.object_id, level, ctype }, call: { action: e.p_action as CallAction, value } };
}

export type TtApprovalPreview = {
  id: number; object_id: string; name: string; action: string; before: unknown; after: unknown; warnings: string[]; error: string | null;
  requests: { path: string; body: unknown }[];
};

/** Re-plan each pending action against the object as it is NOW (the confirm dialog). */
export async function ttPreviewApprovals(bid: number, ids: number[]): Promise<TtApprovalPreview[]> {
  const rows = await pending(bid, ids.slice(0, 50));
  const out: TtApprovalPreview[] = [];
  for (const e of rows) {
    try {
      if (!e.p_action || e.p_status !== "pending") throw new Error("Cadangan ini sudah tamat tempoh.");
      const { t, call } = targetOf(e);
      const plan = await planCall(bid, t, call);
      out.push({ id: e.id, object_id: e.object_id, name: plan.objectName, action: e.action_code, before: plan.before, after: plan.after, warnings: plan.warnings, error: null, requests: [{ path: plan.path, body: plan.body }] });
    } catch (err: any) {
      out.push({ id: e.id, object_id: e.object_id, name: e.object_name ?? e.object_id, action: e.action_code, before: null, after: null, warnings: [], error: String(err?.message || err), requests: [] });
    }
  }
  return out;
}

/** The brand approved (a human click): plan fresh and write through lib/adsWrite.ts, one at a time. */
export async function ttApprove(bid: number, ids: number[], me: Actor): Promise<{ id: number; result: string; message: string | null }[]> {
  const rows = await pending(bid, ids.slice(0, 50));
  const out: { id: number; result: string; message: string | null }[] = [];
  for (const e of rows) {
    const decide = (result: string, extra: { audit?: number | null; mode?: string | null; error?: string | null; before?: unknown; after?: unknown } = {}) => Promise.all([
      db.prepare(
        `UPDATE ads_rule_executions SET result = ?, decided_at = now(), decided_name = ?, audit_id = COALESCE(?, audit_id), mode = COALESCE(?, mode),
            error = ?, before = COALESCE(?::text::jsonb, before), after = COALESCE(?::text::jsonb, after), executed_at = now() WHERE id = ?`
      ).run(result, me.name, extra.audit ?? null, extra.mode ?? null, extra.error ?? null,
        extra.before === undefined ? null : JSON.stringify(extra.before), extra.after === undefined ? null : JSON.stringify(extra.after), e.id),
      e.proposal_id
        ? db.prepare(`UPDATE ads_proposals SET status = 'approved', decided_at = now(), decided_by = ?, decided_name = ?, audit_id = ? WHERE id = ? AND status = 'pending'`)
            .run(me.id, me.name, extra.audit ?? null, e.proposal_id)
        : Promise.resolve(null),
    ]);
    try {
      if (!e.p_action || e.p_status !== "pending") throw new Error("Cadangan ini sudah tamat tempoh.");
      const { t, call } = targetOf(e);
      const plan = await planCall(bid, t, call);
      const { ok, w } = await write(bid, me, t, call, plan);
      await decide(ok ? "success" : "failed", { audit: w.auditId, mode: w.mode, error: ok ? null : w.message, before: plan.before, after: plan.after });
      out.push({ id: e.id, result: ok ? "success" : "failed", message: ok ? null : w.message });
    } catch (err: any) {
      const msg = String(err?.message || err);
      await decide("failed", { error: msg });
      out.push({ id: e.id, result: "failed", message: msg });
    }
  }
  return out;
}

export async function ttReject(bid: number, ids: number[], me: Actor): Promise<number> {
  const rows = await pending(bid, ids.slice(0, 200));
  for (const e of rows) {
    await db.prepare(`UPDATE ads_rule_executions SET result = 'rejected', decided_at = now(), decided_name = ? WHERE id = ?`).run(me.name, e.id);
    if (e.proposal_id)
      await db.prepare(`UPDATE ads_proposals SET status = 'rejected', decided_at = now(), decided_by = ?, decided_name = ? WHERE id = ? AND status = 'pending'`)
        .run(me.id, me.name, e.proposal_id);
  }
  return rows.length;
}
