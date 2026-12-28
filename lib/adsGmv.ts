import { infoDeniedSet, isInfoDenied, markInfoDenied, putInfo, readInfo } from "@/lib/campInfo";
import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { protectionDays } from "@/lib/roiProtection";
import { NO_COUNTS, lostReasons, protectionImpact, type ProtChange, type ProtCounts } from "@/lib/roiProtectionRules";
import { LOCAL_RX, SESSION_ACTIONS, accountTz, localToDate, planSession, utcString, utcToLocal, verifySessions, type SessionAction } from "@/lib/adsSession";
import { localParts } from "@/lib/roiProtection";

/**
 * GMV Max campaign actions for "Run Iklan GMV": the fresh "before" state of a campaign, validation,
 * ROI-protection warnings and the exact TikTok request. lib/adsWrite.ts runs (or rehearses) it.
 *
 *   status      POST /campaign/gmv_max/status/update/   operation_status ENABLE / DISABLE
 *   delete      POST /campaign/gmv_max/status/update/   operation_status DELETE (typed name required)
 *   budget_roi  POST /campaign/gmv_max/update/  budget (account currency) and/or roas_bid (1 decimal)
 *   rename      POST /campaign/gmv_max/update/  campaign_name
 *   auto_budget POST /campaign/gmv_max/update/  auto_budget { enabled, 50–300 %, 1–10 times }
 *   promotion_days POST /campaign/gmv_max/update/  promotion_days { is_enabled, auto_schedule_enabled (TikTok Shop
 *               promotion days), custom_schedule_list ≤50 × {start_date, end_date} (account time zone; TikTok ends
 *               at 00:00 of end_date, so the UI's inclusive "Hingga" + 1 day), roas_bid_multiplier 90/80/70,
 *               budget_increase_percentage 50–300, increase_limit 1–10 }
 *   creative    POST /campaign/gmv_max/creative/update/  REMOVE / ADD one video (status shows after ~20 min)
 *   affiliate_posts    POST /campaign/gmv_max/update/  affiliate_posts_enabled (Product + AUTO_SELECTION videos only)
 *   accelerate_testing POST /campaign/gmv_max/update/  accelerate_testing_for_new_videos "ON" / "OFF" (What's New 6 Mar
 *               2026; offered only when TikTok's info answer carries the field — not every account has it)
 *
 * statusRequest() is the one place that builds on/off/delete. We never send campaign-level
 * custom_anchor_video_list (sunset 15 Jan 2027) — creatives go through creative/update only.
 */
export type GmvAction = "status" | "delete" | "budget_roi" | "rename" | "end_time" | "auto_budget" | "promotion_days" | "creative"
  | "affiliate_posts" | "accelerate_testing" | SessionAction;
export const GMV_ACTIONS: GmvAction[] = ["status", "delete", "budget_roi", "rename", "end_time", "auto_budget", "promotion_days", "creative",
  "affiliate_posts", "accelerate_testing", ...SESSION_ACTIONS];

/** Promotion days, normalised for the UI: custom ranges have an inclusive end date. */
export type PromoDays = {
  is_enabled: boolean; auto_schedule_enabled: boolean; custom: { start: string; end: string }[];
  roas_bid_multiplier: number | null; budget_increase_percentage: number | null; increase_limit: number | null;
};
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
const shiftDay = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const intOrNull = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
/** TikTok's promotion_days object → PromoDays (null when TikTok sent none). */
function readPromoDays(p: any): PromoDays | null {
  if (!p || typeof p !== "object") return null;
  const custom = (Array.isArray(p.custom_schedule_list) ? p.custom_schedule_list : [])
    .map((r: any) => ({ start: String(r?.start_date ?? r?.start_time ?? "").slice(0, 10), end: String(r?.end_date ?? r?.end_time ?? "").slice(0, 10) }))
    .filter((r: { start: string; end: string }) => DATE_RX.test(r.start) && DATE_RX.test(r.end))
    .map((r: { start: string; end: string }) => ({ start: r.start, end: r.end > r.start ? shiftDay(r.end, -1) : r.end }));
  return {
    is_enabled: !!p.is_enabled, auto_schedule_enabled: !!p.auto_schedule_enabled, custom,
    roas_bid_multiplier: intOrNull(p.roas_bid_multiplier), budget_increase_percentage: intOrNull(p.budget_increase_percentage),
    increase_limit: intOrNull(p.increase_limit),
  };
}

/**
 * Validate a promotion_days answer (update or create) and build TikTok's object. `today` is the ad account's
 * own date. Off → { is_enabled: false }. Throws Error(message) on a bad answer.
 */
export function buildPromoDays(value: any, today: string): { after: PromoDays; pd: Record<string, unknown>; warnings: string[] } {
  const warnings: string[] = [];
  if (!value?.is_enabled) {
    warnings.push("Hari promosi dimatikan — ROI target dan bajet tidak berubah pada hari promosi.");
    return {
      after: { is_enabled: false, auto_schedule_enabled: false, custom: [], roas_bid_multiplier: null, budget_increase_percentage: null, increase_limit: null },
      pd: { is_enabled: false }, warnings,
    };
  }
  const auto = value?.auto_schedule_enabled !== false;
  const mult = Number(value?.roas_bid_multiplier ?? 90);
  const pct = Number(value?.budget_increase_percentage);
  const lim = Number(value?.increase_limit);
  if (![90, 80, 70].includes(mult)) throw new Error("Penurunan ROI target mesti 10%, 20% atau 30%.");
  if (!Number.isInteger(pct) || pct < 50 || pct > 300) throw new Error("Peratus kenaikan bajet mesti 50–300%.");
  if (!Number.isInteger(lim) || lim < 1 || lim > 10) throw new Error("Had kenaikan mesti 1–10 kali sehari.");
  const raw: any[] = Array.isArray(value?.custom) ? value.custom : [];
  if (raw.length > 50) throw new Error("Maksimum 50 julat tarikh promosi.");
  const ranges = raw.map((r) => ({ start: String(r?.start ?? ""), end: String(r?.end ?? "") }));
  for (const r of ranges) {
    if (!DATE_RX.test(r.start) || !DATE_RX.test(r.end) || Number.isNaN(Date.parse(r.start)) || Number.isNaN(Date.parse(r.end)))
      throw new Error("Tarikh promosi tidak sah.");
    if (r.start > r.end) throw new Error("Tarikh mula promosi mesti sebelum atau sama dengan tarikh tamat.");
    if (r.start < today) throw new Error("Tarikh promosi tidak boleh sebelum hari ini (zon waktu akaun iklan).");
  }
  ranges.sort((a, b) => (a.start < b.start ? -1 : 1));
  for (let i = 1; i < ranges.length; i++) if (ranges[i].start <= ranges[i - 1].end) throw new Error("Tarikh promosi bertindih.");
  if (!auto && !ranges.length) throw new Error("Tambah sekurang-kurangnya satu tarikh promosi, atau guna hari promosi TikTok Shop.");
  const after: PromoDays = { is_enabled: true, auto_schedule_enabled: auto, custom: ranges, roas_bid_multiplier: mult, budget_increase_percentage: pct, increase_limit: lim };
  const pd: Record<string, unknown> = { is_enabled: true, auto_schedule_enabled: auto, roas_bid_multiplier: mult, budget_increase_percentage: pct, increase_limit: lim };
  // TikTok ends a custom range at 00:00 of end_date: send the day after the last promotion day.
  if (ranges.length) pd.custom_schedule_list = ranges.map((r) => ({ start_date: r.start, end_date: shiftDay(r.end, 1) }));
  warnings.push("Pada hari promosi, TikTok menurunkan ROI target dan menaikkan bajet harian secara automatik; bajet kembali ke asal setiap hari.");
  warnings.push("Kredit ROI protection pada hari promosi dikira ikut ROI target hari promosi.");
  if (auto) warnings.push("Hari promosi TikTok Shop (cth 11.11, 12.12) ditetapkan oleh TikTok.");
  warnings.push("Pastikan baki akaun iklan mencukupi untuk kenaikan bajet automatik.");
  return { after, pd, warnings };
}

/** Creative statuses that count as "running" (spending or about to). */
const RUNNING = new Set(["DELIVERING", "LEARNING", "IN_QUEUE"]);

export type CampaignState = {
  campaign_id: string; advertiser_id: string; store_id: string | null;
  name: string; status: string; type: "LIVE" | "PRODUCT"; currency: string;
  budget: number | null; roas_bid: number | null; bid_type: string | null;
  auto_budget: { auto_budget_enabled: boolean; budget_increase_percentage: number | null; increase_limit: number | null } | null;
  promotion_days: PromoDays | null;
  source: "tiktok" | "synced" | "demo";
  /** TikTok's own "eligible for ROI protection" flag (only when read live from TikTok). */
  roi_protection: boolean | null;
  /** Schedule (UTC "YYYY-MM-DD HH:mm:ss"), only when read live from TikTok. */
  schedule_start?: string | null;
  schedule_end?: string | null;
  /** SCHEDULE_FROM_NOW (no end) | SCHEDULE_START_END, only when read live from TikTok. */
  schedule_type?: string | null;
  /** Product only, read live from TikTok: AUTO_SELECTION | CUSTOM_SELECTION (video selection mode). */
  video_mode?: string | null;
  /** Product only, read live: affiliate posts on (true) / off (false). */
  affiliate_posts?: boolean | null;
  /** "ON" / "OFF" when TikTok's info answer carries accelerate_testing_for_new_videos; null = not offered for this account. */
  accelerate_testing?: "ON" | "OFF" | null;
};

/** TikTok's accelerate_testing_for_new_videos ("ON" / "OFF"; booleans tolerated) → "ON" | "OFF" | null (absent). */
export function readAccelerate(v: unknown): "ON" | "OFF" | null {
  if (v === true || String(v).toUpperCase() === "ON") return "ON";
  if (v === false || String(v).toUpperCase() === "OFF") return "OFF";
  return null;
}

/** The campaign's end time in the account zone ("YYYY-MM-DD HH:MM"), or null when it runs continuously. */
export function campaignEndLocal(s: CampaignState, tz: string): string | null {
  if (s.schedule_type === "SCHEDULE_FROM_NOW") return null;
  return s.schedule_end ? utcToLocal(s.schedule_end, tz) : null;
}

/** TikTok's full /campaign/gmv_max/info/ answer (products, identities, schedule…) — null for demo or when the
 *  token cannot read GMV Max campaigns. Used by Copy & Rebuild to copy every setting. */
export async function campaignInfoRaw(bid: number, adv: string, cid: string): Promise<any | null> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok) return null;
  if ((await infoDeniedSet(bid).catch(() => new Set<string>())).has(adv)) return null; // 40001: lib/campInfo
  try {
    const token = decryptToken(conn.access_token_enc);
    return await withTtContext(bid, "ui", 15_000, () =>
      ttFetch("/campaign/gmv_max/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, campaign_id: cid } }));
  } catch (e) {
    if (isInfoDenied(e)) await markInfoDenied(bid, adv, String((e as Error)?.message || e)).catch(() => null);
    return null;
  }
}

/** TikTok's ROI-protection credit status for one campaign today (/gmv_max/campaign/get/ field
 *  roi_protection_compensation_status): IN_EFFECT = eligible for an ad credit if >20 conversions in 24 h land
 *  under 90% of the target; NOT_ELIGIBLE = ROI edited, paused, Max Delivery on, or a shop/account/LIVE/product
 *  issue. Resets every 24 h. Only read when a person opens a campaign (one call); demo / no scope / error → null. */
export type RoiCompensation = "IN_EFFECT" | "NOT_ELIGIBLE";
export async function roiCompensation(bid: number, adv: string, cid: string): Promise<RoiCompensation | null> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok) return null;
  try {
    const token = decryptToken(conn.access_token_enc);
    const d = await withTtContext(bid, "ui", 10_000, () =>
      ttFetch("/gmv_max/campaign/get/", {
        token, bigIntSafe: true,
        query: { advertiser_id: adv, fields: ["campaign_id", "roi_protection_compensation_status"],
          filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX", "PRODUCT_GMV_MAX"], campaign_ids: [cid] }, page_size: 1 },
      }));
    const v = String(d.list?.[0]?.roi_protection_compensation_status ?? "");
    return v === "IN_EFFECT" || v === "NOT_ELIGIBLE" ? v : null;
  } catch {
    return null;
  }
}

/** The campaign as TikTok has it now (scope allowing), else our latest synced row. keep.raw = TikTok's full
 *  /campaign/gmv_max/info/ answer when it was read (the campaign drawer shows its configuration from it). */
export async function campaignState(bid: number, adv: string, cid: string, keep?: { raw?: any; failed?: boolean; deleted?: boolean }): Promise<CampaignState | null> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn) return null;
  const row = await db
    .prepare(
      `SELECT campaign_name, operation_status, promotion_type, bid_type, roas_bid::float8 AS roas_bid, store_id,
              COALESCE(currency, 'MYR') AS currency,
              COALESCE((raw->>'target_roi_budget')::float8, target_roi_budget::float8) AS trb,
              COALESCE((raw->>'max_delivery_budget')::float8, max_delivery_budget::float8) AS mdb
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND demo = ?
        ORDER BY stat_date DESC LIMIT 1`
    )
    .get<any>(bid, adv, cid, !!conn.demo);
  // A campaign must belong to one of the brand's ticked accounts.
  const owned = conn.demo
    ? !!row
    : !!(await db
        .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected")
        .get(bid, adv));
  if (!owned) return null;
  const synced: CampaignState | null = row
    ? {
        campaign_id: cid, advertiser_id: adv, store_id: row.store_id, name: row.campaign_name ?? cid,
        status: row.operation_status ?? "UNKNOWN", type: row.promotion_type === "PRODUCT" ? "PRODUCT" : "LIVE",
        currency: row.currency, budget: row.bid_type === "NO_BID" ? row.mdb : row.trb, roas_bid: row.roas_bid,
        bid_type: row.bid_type, auto_budget: null, promotion_days: null, source: conn.demo ? "demo" : "synced", roi_protection: null,
      }
    : null;
  // Deleted through the app (TikTok's info still answers operation_status DISABLE for it).
  const gone = !conn.demo && !!(await db
    .prepare(`SELECT 1 AS x FROM ads_write_audit WHERE brand_user_id = ? AND platform = 'gmv_max' AND object_id = ? AND action = 'delete'
                AND mode = 'live' AND status = 'ok' LIMIT 1`)
    .get(bid, cid));
  if (gone && keep) keep.deleted = true;
  if (conn.demo || !conn.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok) return synced;
  if ((await infoDeniedSet(bid).catch(() => new Set<string>())).has(adv)) {
    // 40001 (lib/campInfo): the same answer a failed read gives, without the call.
    if (keep) keep.failed = true;
    return synced;
  }
  try {
    const token = decryptToken(conn.access_token_enc);
    const info = () => withTtContext(bid, "ui", 15_000, () =>
      ttFetch("/campaign/gmv_max/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, campaign_id: cid } }));
    // A campaign created minutes ago has no synced row to fall back on: one more try before "not found"
    // (a read right after a status write sometimes fails once).
    const d = await info().catch(async (e) => {
      if (synced) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      return info();
    });
    if (keep) keep.raw = d;
    // Base ROI target / promotion days for the lists and the LIVE wall (lib/campInfo.ts).
    void putInfo(bid, adv, cid, readInfo(d)).catch(() => null);
    const ab = d.auto_budget ?? null;
    return {
      campaign_id: cid, advertiser_id: adv, store_id: d.store_id ? String(d.store_id) : synced?.store_id ?? null,
      name: String(d.campaign_name ?? synced?.name ?? cid), status: String(d.operation_status ?? synced?.status ?? "UNKNOWN"),
      type: String(d.shopping_ads_type ?? "").toUpperCase() === "PRODUCT" ? "PRODUCT" : String(d.shopping_ads_type ?? "").toUpperCase() === "LIVE" ? "LIVE" : synced?.type ?? "LIVE",
      currency: synced?.currency ?? "MYR",
      budget: d.budget == null ? synced?.budget ?? null : Number(d.budget),
      roas_bid: d.roas_bid == null ? synced?.roas_bid ?? null : Number(d.roas_bid),
      bid_type: d.deep_bid_type ? String(d.deep_bid_type) : synced?.bid_type ?? null,
      auto_budget: ab ? {
        auto_budget_enabled: !!ab.auto_budget_enabled,
        budget_increase_percentage: ab.budget_increase_percentage == null ? null : Number(ab.budget_increase_percentage),
        increase_limit: ab.increase_limit == null ? null : Number(ab.increase_limit),
      } : null,
      promotion_days: readPromoDays(d.promotion_days),
      source: "tiktok",
      roi_protection: typeof d.roi_protection_enabled === "boolean" ? d.roi_protection_enabled : null,
      schedule_start: d.schedule_start_time ? String(d.schedule_start_time) : null,
      schedule_end: d.schedule_end_time ? String(d.schedule_end_time) : null,
      schedule_type: d.schedule_type ? String(d.schedule_type) : null,
      video_mode: d.product_video_specific_type ? String(d.product_video_specific_type) : null,
      affiliate_posts: typeof d.affiliate_posts_enabled === "boolean" ? d.affiliate_posts_enabled : null,
      accelerate_testing: readAccelerate(d.accelerate_testing_for_new_videos),
      ...(gone || String(d.secondary_status ?? "") === "CAMPAIGN_STATUS_DELETE" ? { status: "DELETE" } : {}),
    };
  } catch (e) {
    if (isInfoDenied(e)) await markInfoDenied(bid, adv, String((e as Error)?.message || e)).catch(() => null);
    if (keep) keep.failed = true;
    return synced;
  }
}

/** TikTok's bid recommendation is cached per campaign (+ LIVE identity) for 6 hours (ads_account_cache). */
const BIDREC_TTL_MIN = 360;

/** Recommended ROI target + daily budget (TikTok), or a demo suggestion. Null when unavailable. */
export async function bidRecommend(bid: number, s: CampaignState, identityId?: string | null): Promise<{ roas_bid: number | null; budget: number | null } | null> {
  if (s.source === "demo")
    return { roas_bid: s.roas_bid ? Math.round(s.roas_bid * 0.9 * 10) / 10 : 3, budget: s.budget ? Math.round(s.budget * 1.2) : 100 };
  if (s.source !== "tiktok" || !s.store_id) return null;
  if (s.type === "LIVE" && !identityId) return null;
  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return null;
  const key = `${s.advertiser_id}:bidrec:${s.campaign_id}:${s.type === "LIVE" ? identityId ?? "" : ""}`;
  const hit = await db
    .prepare(
      `SELECT data FROM ads_account_cache
        WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - make_interval(mins => ?)`
    )
    .get<{ data: any }>(bid, key, BIDREC_TTL_MIN);
  if (hit?.data) {
    const v = typeof hit.data === "string" ? JSON.parse(hit.data) : hit.data;
    return { roas_bid: v.roas_bid ?? null, budget: v.budget ?? null };
  }
  try {
    const d = await withTtContext(bid, "ui", 15_000, () =>
      ttFetch("/gmv_max/bid/recommend/", {
        token: decryptToken(conn.access_token_enc!),
        query: { advertiser_id: s.advertiser_id, store_id: s.store_id, shopping_ads_type: s.type, optimization_goal: "VALUE",
          identity_id: s.type === "LIVE" ? identityId : undefined },
      }));
    const out = { roas_bid: d.roas_bid == null ? null : Number(d.roas_bid), budget: d.budget == null ? null : Number(d.budget) };
    // Only a real answer is cached; an error is retried on the next (human) open.
    await db
      .prepare(
        `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
         ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
      )
      .run(bid, key, JSON.stringify(out))
      .catch(() => null);
    return out;
  } catch {
    return null;
  }
}

/**
 * Status changes (on / off / delete) use TikTok's dedicated GMV Max endpoint. The legacy
 * /campaign/status/update/ stops accepting GMV Max campaigns on 28 Feb 2027 (v1.3 deprecation
 * timeline). Request shape per the v1.3 doc: one campaign_id (string, not an array).
 */
export function statusRequest(adv: string, cid: string, op: "ENABLE" | "DISABLE" | "DELETE") {
  return { path: "/campaign/gmv_max/status/update/", body: { advertiser_id: adv, campaign_id: cid, operation_status: op } };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export type Plan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  path: string; body: Record<string, unknown>; objectName: string; state: CampaignState;
  roiChangesToday: number;
  /** What this action does to today's ROI protection (warn, never block). */
  protection: { loses: boolean; already: boolean; reason: string | null; counts: ProtCounts; rehearsal: boolean };
};

/** Validate one action and build its request. Throws Error(message) on invalid input (shown to the user).
 *  pre: the campaign state the caller has just read (bulk preview), so it is not read twice. */
export async function planGmvAction(bid: number, adv: string, cid: string, action: GmvAction, value: any, pre?: CampaignState | null): Promise<Plan> {
  const s = pre ?? await campaignState(bid, adv, cid);
  if (!s) throw new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
  if (s.status === "DELETE") throw new Error("Kempen ini sudah dipadam.");
  const prot = await protectionDays(bid, cid);
  const counts = prot.days.get(cid)?.counts ?? NO_COUNTS;
  const roiToday = counts.changes;
  const warnings: string[] = [];
  const base = { advertiser_id: adv, campaign_id: cid };
  let protection: Plan["protection"] = { loses: false, already: false, reason: null, counts, rehearsal: prot.rehearsal };
  const impact = (ch: ProtChange) => {
    const r = protectionImpact(s.type, s.bid_type, counts, ch);
    protection = { ...r, counts, rehearsal: prot.rehearsal };
    if (r.reason) warnings.push(r.reason);
    else if (r.already) warnings.push("ROI protection hari ini sudah hilang — perubahan ini tidak menjejaskannya lagi.");
  };

  // Boost sessions (Product): lib/adsSession.ts validates and builds the request.
  if ((SESSION_ACTIONS as string[]).includes(action)) {
    const sp = await planSession(bid, s, action as SessionAction, value);
    if (sp.endsProtection && s.bid_type !== "NO_BID" && !lostReasons(s.type, counts).length) {
      const reason = "Kempen yang ada produk guna max delivery tidak layak ROI protection.";
      protection = { loses: true, already: false, reason, counts, rehearsal: prot.rehearsal };
      sp.warnings.unshift(reason);
    }
    return { before: sp.before, after: sp.after, warnings: sp.warnings, path: sp.path, body: sp.body, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  if (action === "status") {
    const op = String(value?.operation_status ?? "");
    if (op !== "ENABLE" && op !== "DISABLE") throw new Error("Status tidak sah.");
    if (op === s.status) throw new Error(op === "ENABLE" ? "Kempen sudah aktif." : "Kempen sudah dihentikan sementara.");
    if (op === "ENABLE") warnings.push("Iklan akan mula berbelanja serta-merta selepas diaktifkan.");
    else impact("pause");
    const r = statusRequest(adv, cid, op);
    return { before: { operation_status: s.status }, after: { operation_status: op }, warnings, ...r, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  if (action === "delete") {
    if (String(value?.confirm_name ?? "").trim() !== s.name.trim())
      throw new Error("Taip nama kempen dengan tepat untuk mengesahkan padam.");
    warnings.push("Kempen yang dipadam tidak boleh dipulihkan atau diubah lagi.");
    if (s.status === "ENABLE") impact("delete");
    const r = statusRequest(adv, cid, "DELETE");
    return { before: { operation_status: s.status, campaign_name: s.name }, after: { operation_status: "DELETE" }, warnings, ...r, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  if (action === "rename") {
    const name = String(value?.campaign_name ?? "").trim();
    if (!name) throw new Error("Nama kempen tidak boleh kosong.");
    if (name.length > 512) throw new Error("Nama kempen terlalu panjang (maksimum 512 aksara).");
    if (name === s.name) throw new Error("Nama sama seperti sekarang.");
    return { before: { campaign_name: s.name }, after: { campaign_name: name }, warnings, path: "/campaign/gmv_max/update/",
      body: { ...base, campaign_name: name }, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  // Campaign end time (/campaign/gmv_max/update/: schedule_type + schedule_end_time in UTC; typed in the account zone).
  if (action === "end_time") {
    if (s.source === "synced") throw new Error("Jadual kempen tidak dapat dibaca dari TikTok sekarang — cuba lagi sebentar.");
    const tz = await accountTz(bid, adv);
    const nowEnd = campaignEndLocal(s, tz);
    const raw = typeof value?.end_local === "string" ? value.end_local.trim() : "";
    const path = "/campaign/gmv_max/update/";
    const rest = { objectName: s.name, state: s, roiChangesToday: roiToday, protection };
    if (!raw) {
      if (!nowEnd) throw new Error("Kempen ini sudah berjalan berterusan (tiada masa tamat).");
      warnings.push("Kempen akan berjalan berterusan tanpa masa tamat sehingga dihentikan sementara atau dipadam.");
      return { before: { end_local: nowEnd }, after: { end_local: "SCHEDULE_FROM_NOW" }, warnings, path,
        body: { ...base, schedule_type: "SCHEDULE_FROM_NOW" }, ...rest };
    }
    if (!LOCAL_RX.test(raw)) throw new Error("Masa tamat tidak sah.");
    const d = localToDate(raw, tz);
    if (d.getTime() < Date.now() + 10 * 60_000) throw new Error("Masa tamat mesti sekurang-kurangnya 10 minit dari sekarang.");
    const start = s.schedule_start ? Date.parse(s.schedule_start.slice(0, 19).replace(" ", "T") + "Z") : NaN;
    if (Number.isFinite(start) && d.getTime() <= start) throw new Error("Masa tamat mesti selepas masa mula kempen.");
    const local = raw.replace("T", " ");
    if (nowEnd === local) throw new Error("Masa tamat sama seperti sekarang.");
    warnings.push("Pada masa tamat, kempen berhenti menghantar iklan dengan sendirinya. Untuk sambung selepas itu, tetapkan masa tamat baharu atau pilih Berterusan.");
    if (s.status !== "ENABLE") warnings.push("Kempen ini sedang dihentikan sementara — masa tamat hanya berkesan selepas ia diaktifkan.");
    return { before: { end_local: nowEnd ?? "SCHEDULE_FROM_NOW" }, after: { end_local: local }, warnings, path,
      body: { ...base, schedule_type: "SCHEDULE_START_END", schedule_end_time: utcString(d) }, ...rest };
  }

  if (action === "auto_budget") {
    const on = !!value?.auto_budget_enabled;
    const pct = Number(value?.budget_increase_percentage);
    const lim = Number(value?.increase_limit);
    const ab: Record<string, unknown> = { auto_budget_enabled: on };
    if (on) {
      if (!Number.isInteger(pct) || pct < 50 || pct > 300) throw new Error("Peratus kenaikan bajet mesti 50–300%.");
      if (!Number.isInteger(lim) || lim < 1 || lim > 10) throw new Error("Had kenaikan mesti 1–10 kali sehari.");
      ab.budget_increase_percentage = pct;
      ab.increase_limit = lim;
    }
    return { before: { auto_budget: s.auto_budget ?? "—" }, after: { auto_budget: ab }, warnings, path: "/campaign/gmv_max/update/",
      body: { ...base, auto_budget: ab }, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  if (action === "promotion_days") {
    if (s.bid_type === "NO_BID") throw new Error("Hari promosi hanya untuk kempen dengan ROI target (bukan max delivery).");
    const today = localParts(new Date(), await accountTz(bid, adv)).day;
    const { after, pd, warnings: pw } = buildPromoDays(value, today);
    warnings.push(...pw);
    if (s.promotion_days && JSON.stringify(s.promotion_days) === JSON.stringify(after)) throw new Error("Tetapan sama seperti sekarang.");
    return { before: { promotion_days: s.promotion_days ?? "—" }, after: { promotion_days: after }, warnings, path: "/campaign/gmv_max/update/",
      body: { ...base, promotion_days: pd }, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  if (action === "budget_roi") {
    const body: Record<string, unknown> = { ...base };
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
    if (value?.budget !== undefined && value?.budget !== null && value?.budget !== "") {
      const b = Number(value.budget);
      if (!(b > 0)) throw new Error("Bajet harian mesti lebih daripada 0.");
      if (s.budget != null && Math.abs(b - s.budget) < 0.005) throw new Error("Bajet sama seperti sekarang.");
      body.budget = Math.round(b * 100) / 100;
      before.budget = s.budget; after.budget = body.budget;
      if (s.budget && b > s.budget * 2) warnings.push("Bajet dinaikkan lebih daripada 2× — pastikan baki akaun mencukupi.");
    }
    if (value?.roas_bid !== undefined && value?.roas_bid !== null && value?.roas_bid !== "") {
      if (s.bid_type === "NO_BID") throw new Error("Kempen Max Delivery tiada ROI target.");
      const r = round1(Number(value.roas_bid));
      if (!(r > 0)) throw new Error("ROI target mesti lebih daripada 0.");
      if (s.roas_bid != null && r === round1(s.roas_bid)) throw new Error("ROI target sama seperti sekarang.");
      body.roas_bid = r;
      before.roas_bid = s.roas_bid; after.roas_bid = r;
      // Unknown current target: count it as a raise (the stricter rule for Product).
      impact(s.roas_bid == null || r > s.roas_bid ? "raise" : "lower");
      warnings.push("Disyorkan kekalkan ROI target sekurang-kurangnya 3 hari selepas perubahan supaya sistem TikTok sempat belajar.");
    }
    if (!("budget" in after) && !("roas_bid" in after)) throw new Error("Tiada perubahan.");
    return { before, after, warnings, path: "/campaign/gmv_max/update/", body, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  // Affiliate posts on a running Product campaign (TikTok: valid only for Product + AUTO_SELECTION videos).
  if (action === "affiliate_posts") {
    if (s.type !== "PRODUCT") throw new Error("Video affiliate hanya untuk kempen Product GMV Max.");
    if (s.source !== "tiktok" && s.source !== "demo") throw new Error("Tetapan video kempen tidak dapat dibaca dari TikTok sekarang — cuba lagi sebentar.");
    if (s.source === "tiktok" && s.video_mode !== "AUTO_SELECTION")
      throw new Error("Video affiliate hanya boleh diubah untuk kempen yang memilih video secara automatik.");
    if (typeof value?.affiliate_posts_enabled !== "boolean") throw new Error("Permintaan tidak sah.");
    const on = value.affiliate_posts_enabled as boolean;
    if (s.affiliate_posts != null && s.affiliate_posts === on) throw new Error("Tetapan sama seperti sekarang.");
    warnings.push(on
      ? "TikTok boleh menggunakan video affiliate (kreator TikTok Shop) yang dibenarkan untuk produk kempen ini — lebih banyak video, lebih banyak tontonan."
      : "Video affiliate tidak lagi digunakan dalam kempen ini — hanya video akaun TikTok yang dipilih.");
    if (!on) warnings.push("Mematikan video affiliate biasanya mengurangkan bilangan kreatif — jualan boleh turun buat sementara.");
    return { before: { affiliate_posts: s.affiliate_posts ?? "—" }, after: { affiliate_posts: on }, warnings, path: "/campaign/gmv_max/update/",
      body: { ...base, affiliate_posts_enabled: on }, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }

  // Accelerated testing of new videos (What's New 6 Mar 2026). Offered only where TikTok's info answer has the field.
  if (action === "accelerate_testing") {
    if (s.type !== "PRODUCT") throw new Error("Uji video baru hanya untuk kempen Product GMV Max.");
    if (s.source === "synced") throw new Error("Tetapan video kempen tidak dapat dibaca dari TikTok sekarang — cuba lagi sebentar.");
    if (s.source === "tiktok" && s.accelerate_testing == null)
      throw new Error("TikTok belum menawarkan tetapan uji video baru untuk akaun iklan ini.");
    const v = String(value?.accelerate_testing ?? "").toUpperCase();
    if (v !== "ON" && v !== "OFF") throw new Error("Permintaan tidak sah.");
    if (s.accelerate_testing === v) throw new Error("Tetapan sama seperti sekarang.");
    if (v === "ON") {
      warnings.push("TikTok akan mengutamakan ujian video yang dimuat naik atau dibenarkan dalam 7 hari lepas (termasuk post khas dan video dengan pautan produk baharu).");
      warnings.push("Jualan kasar mungkin turun buat sementara, tetapi ROI keseluruhan kekal dalam julat ROI target. Kempen masih layak perlindungan ROI.");
    } else warnings.push("Video baharu akan diuji pada kadar biasa.");
    return { before: { accelerate_testing: s.accelerate_testing ?? "—" }, after: { accelerate_testing: v }, warnings, path: "/campaign/gmv_max/update/",
      body: { ...base, accelerate_testing_for_new_videos: v }, objectName: s.name, state: s, roiChangesToday: roiToday, protection };
  }
  if (action === "creative") {
    const item = String(value?.item_id ?? "");
    const op = String(value?.op ?? "");
    if (!/^(\d{5,25}|DEMO-VID-\d+)$/.test(item) || (op !== "REMOVE" && op !== "ADD")) throw new Error("Permintaan tidak sah.");
    if (s.status !== "ENABLE") throw new Error("Kempen mesti aktif untuk buang atau pulihkan video.");
    const rows = await db
      .prepare(
        `SELECT item_id, item_group_id, title, delivery_status FROM tiktok_gmv_creatives
          WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ?`
      )
      .all<{ item_id: string; item_group_id: string | null; title: string | null; delivery_status: string | null }>(bid, adv, cid);
    const mine = rows.filter((r) => r.item_id === item);
    if (!mine.length) throw new Error("Video ini tiada dalam kempen ini.");
    const status = mine.find((r) => r.delivery_status)?.delivery_status ?? null;
    const spus = [...new Set(mine.map((r) => r.item_group_id).filter((x): x is string => !!x && x !== "-1"))];
    if (s.type === "PRODUCT" && !spus.length) throw new Error("Produk bagi video ini belum diketahui — cuba selepas kemas kini seterusnya.");
    // A change sent in the last 30 min counts as the current status (TikTok shows it after ~20 min).
    const pend = await db
      .prepare(
        `SELECT after->>'creative_op' AS op FROM ads_write_audit
          WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'creative' AND object_id = ?
            AND after->>'item_id' = ? AND status IN ('ok', 'dry_run') AND at > now() - interval '30 minutes'
          ORDER BY at DESC LIMIT 1`
      )
      .get<{ op: string }>(bid, cid, item);
    const removed = pend ? pend.op === "REMOVE" : status === "EXCLUDED";
    if (op === "REMOVE" && removed) throw new Error("Video ini sudah dibuang dari kempen.");
    if (op === "ADD" && !removed) throw new Error("Hanya video yang dibuang boleh dipulihkan.");
    if (op === "REMOVE" && (status === "REJECTED" || status === "UNAVAILABLE"))
      warnings.push("Video ini memang tidak berjalan (ditolak / tidak tersedia) — membuangnya hanya mengemaskan senarai.");

    if (op === "REMOVE") {
      const perf = await db
        .prepare(
          `SELECT item_id, SUM(cost)::float8 AS cost, SUM(gross_revenue)::float8 AS gmv FROM tiktok_gmv_creative_daily
            WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND item_id NOT IN ('', '-1')
              AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 6
            GROUP BY item_id`
        )
        .all<{ item_id: string; cost: number; gmv: number }>(bid, adv, cid);
      const me = perf.find((p) => p.item_id === item);
      const top = [...perf].sort((a, b) => b.cost - a.cost)[0];
      if (me && top && top.item_id === item && me.cost > 0)
        warnings.push("Ini video paling banyak berbelanja dalam 7 hari — membuangnya boleh menurunkan jualan kempen buat sementara.");
      if (me && me.cost > 0 && s.roas_bid && me.gmv / me.cost >= s.roas_bid)
        warnings.push("ROAS 7 hari video ini melepasi ROI target — video yang untung biasanya lebih baik dikekalkan.");
      const othersRunning = new Set(rows.filter((r) => r.item_id !== item && RUNNING.has(String(r.delivery_status))).map((r) => r.item_id));
      if (status && RUNNING.has(status) && othersRunning.size === 0)
        warnings.push("Ini satu-satunya video yang sedang berjalan — kempen mungkin berhenti berbelanja sehingga ada video lain.");
    }
    warnings.push("TikTok ambil kira-kira 20 minit sebelum status video dikemas kini.");
    if (s.type === "PRODUCT")
      warnings.push("Hanya kempen Product yang memilih video secara automatik boleh buang / pulihkan video — jika tidak, TikTok akan menolak.");
    const title = mine.find((r) => r.title)?.title ?? item;
    return {
      before: { creative_status: status ?? "—" },
      after: { creative_status: op === "REMOVE" ? "EXCLUDED" : "RESTORED", video: title, item_id: item, creative_op: op },
      warnings, path: "/campaign/gmv_max/creative/update/",
      body: { ...base, action: op, item_list: [{ item_id: item, ...(s.type === "PRODUCT" ? { spu_id_list: spus } : {}) }] },
      objectName: s.name, state: s, roiChangesToday: roiToday, protection,
    };
  }
  throw new Error("Tindakan tidak dikenali.");
}

/** Live only: re-read what the write changed. */
export async function verifyCampaign(token: string, adv: string, cid: string, action: GmvAction): Promise<unknown> {
  // TikTok updates a creative's status ~20 min later: the detail panel shows it as pending until then.
  if (action === "creative") return { note: "creative status updates in ~20 min" };
  if ((SESSION_ACTIONS as string[]).includes(action)) return verifySessions(token, adv, cid);
  if (action === "status" || action === "delete") {
    const d = await ttFetch("/gmv_max/campaign/get/", {
      token, bigIntSafe: true,
      query: { advertiser_id: adv, filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX", "PRODUCT_GMV_MAX"], campaign_ids: [cid] }, page_size: 1 },
    });
    const c = d.list?.[0];
    return c ? { operation_status: c.operation_status, secondary_status: c.secondary_status ?? null } : { operation_status: "DELETE?" };
  }
  const d = await ttFetch("/campaign/gmv_max/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, campaign_id: cid } });
  return { campaign_name: d.campaign_name, budget: d.budget, roas_bid: d.roas_bid, auto_budget: d.auto_budget ?? null, promotion_days: d.promotion_days ?? null,
    schedule_type: d.schedule_type ?? null, schedule_end_time: d.schedule_end_time ?? null,
    ...(action === "affiliate_posts" ? { affiliate_posts_enabled: d.affiliate_posts_enabled ?? null } : {}),
    ...(action === "accelerate_testing" ? { accelerate_testing_for_new_videos: d.accelerate_testing_for_new_videos ?? null } : {}) };
}
