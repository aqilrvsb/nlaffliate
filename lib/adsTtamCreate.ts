import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { EMOJI, NO_SCOPE, cacheGet, cachePut, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { newRequestId } from "@/lib/adsCreate";
import { readManual } from "@/lib/adsCampaigns";
import { parseManualAd, parseManualAdgroup, readAdRaw, readAdgroupRaw } from "@/lib/adsManual";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { rateMap } from "@/lib/fx";

/**
 * IKLAN → Ads → Campaigns → "Cipta kempen": a regular (Manual) TikTok Ads Manager campaign built in-app, so nobody
 * has to open TikTok Ads Manager for a simple Spark Ads campaign.
 *
 * Scope (first version): objective VIDEO_VIEWS, one ad group (TikTok placement, Malaysia, 18+, daily budget,
 * Maximum delivery), one Spark Ad from a post of an identity linked to the ad account (TT_USER / BC_AUTH_TT).
 *
 * Reads (person opens the dialog / picks an identity):
 *   GET /advertiser/info/        owner Business Center (for BC_AUTH_TT identities)
 *   GET /identity/get/           TT_USER + BC_AUTH_TT identities of the ad account
 *   GET /identity/video/get/     posts of one identity (20 per page)
 *   GET /campaign/get/           a campaign with the same name already? (preview)
 * Writes — ONE confirm, then a chain run as a task (lib/adsBatch.ts → lib/adsWrite.ts, dry_run = audited only):
 *   1. POST /campaign/create/    objective VIDEO_VIEWS, no campaign budget, created PAUSED (DISABLE)
 *   2. POST /adgroup/create/     in that campaign: daily budget, ENGAGED_VIEW(_FIFTEEN) + CPV, NO_BID + SMOOTH
 *   3. POST /ad/create/          in that ad group: SINGLE_VIDEO Spark Ad (tiktok_item_id)
 *   4. (only "Mula sebaik dicipta") POST /campaign/status/update/ ENABLE
 * A failed step stops the chain; the campaign stays paused, so nothing half-built can spend.
 */

export type TtamStep = "campaign" | "adgroup" | "ad";
export const TTAM_STEPS: TtamStep[] = ["campaign", "adgroup", "ad"];
export type TtamGoal = "ENGAGED_VIEW" | "ENGAGED_VIEW_FIFTEEN";
export type TtamGender = "GENDER_UNLIMITED" | "GENDER_FEMALE" | "GENDER_MALE";
export type TtamIdentityType = "TT_USER" | "BC_AUTH_TT";

export type TtamIdentity = {
  identity_id: string; identity_type: TtamIdentityType; bc_id: string | null;
  name: string; username: string | null; avatar: string | null; can_pull: boolean;
};
export type TtamPost = { item_id: string; text: string; poster: string | null; duration: number | null; ad_auth: string | null };
export type TtamContext = {
  source: "demo" | "tiktok"; advertiser_name: string | null; currency: string; identities: TtamIdentity[]; error: string | null;
  /** The daily budget must be MORE than this (TikTok: USD 20 or the same in the account's currency); null = no rate to convert. */
  min_budget: MinBudget | null;
};
export type MinBudget = { amount: number; approx: boolean };

export type TtamCreateValue = {
  advertiser_id: string;
  campaign_name: string;
  budget: number;
  goal: TtamGoal;
  gender: TtamGender;
  identity_id: string; identity_type: TtamIdentityType; identity_bc_id: string | null; identity_name: string;
  item_id: string; post_text: string;
  start_now: boolean;
  /** TikTok idempotency keys (string int64), fixed when the dialog is confirmed. */
  rid: { campaign: string; adgroup: string };
};

export type TtamPlan = {
  value: TtamCreateValue;
  objectName: string; currency: string; source: "demo" | "tiktok";
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  steps: { step: TtamStep; name: string; path: string; body: Record<string, unknown> }[];
};

/** Placeholders in a rehearsal (dry run) and in the preview: the real IDs exist only after the step before. */
export const NEW_CAMPAIGN = "NEW_CAMPAIGN_ID";
export const NEW_ADGROUP = "NEW_ADGROUP_ID";

const MALAYSIA = "1733045"; // GeoNames ID TikTok uses for the country
const ADULTS = ["AGE_18_24", "AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_100"];
const GOALS: TtamGoal[] = ["ENGAGED_VIEW", "ENGAGED_VIEW_FIFTEEN"];
const GENDERS: TtamGender[] = ["GENDER_UNLIMITED", "GENDER_FEMALE", "GENDER_MALE"];
const ID_RX = /^[\w-]{3,80}$/;
const NUM_RX = /^\d{5,25}$/;
const RID_RX = /^\d{10,19}$/;
const IDS_TTL_MIN = 15;
const POSTS_TTL_MIN = 10;

/** "YYYY-MM-DD HH:MM:SS" in UTC (TikTok's schedule_start_time). */
const utcNow = () => new Date().toISOString().slice(0, 19).replace("T", " ");

/* ── Value (the dialog's form) ──────────────────────────────────── */

export function cleanValue(v: any): TtamCreateValue {
  const adv = str(v?.advertiser_id).trim();
  if (!ID_RX.test(adv)) throw new Error("Pilih akaun iklan.");
  const name = str(v?.campaign_name).trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Nama kempen tidak boleh kosong.");
  if (name.length > 480) throw new Error("Nama kempen terlalu panjang (maksimum 480 aksara).");
  if (EMOJI.test(name)) throw new Error("Nama tidak boleh mengandungi emoji.");
  const b = Number(v?.budget);
  if (!Number.isFinite(b) || b <= 0) throw new Error("Bajet mesti lebih daripada 0.");
  if (b > 1_000_000) throw new Error("Bajet terlalu besar.");
  const goal = GOALS.includes(v?.goal) ? (v.goal as TtamGoal) : "ENGAGED_VIEW";
  const gender = GENDERS.includes(v?.gender) ? (v.gender as TtamGender) : "GENDER_UNLIMITED";
  const type = v?.identity_type === "BC_AUTH_TT" ? "BC_AUTH_TT" : v?.identity_type === "TT_USER" ? "TT_USER" : null;
  const iid = str(v?.identity_id).trim();
  if (!type || !ID_RX.test(iid)) throw new Error("Pilih akaun TikTok (identiti) untuk iklan.");
  const bc = type === "BC_AUTH_TT" ? str(v?.identity_bc_id).trim() : "";
  if (type === "BC_AUTH_TT" && !NUM_RX.test(bc)) throw new Error("Identiti Business Center tiada ID Business Center.");
  const item = str(v?.item_id).trim();
  if (!ID_RX.test(item)) throw new Error("Pilih siaran TikTok untuk iklan.");
  const rid = {
    campaign: RID_RX.test(str(v?.rid?.campaign)) ? str(v.rid.campaign) : newRequestId(),
    adgroup: RID_RX.test(str(v?.rid?.adgroup)) ? str(v.rid.adgroup) : newRequestId(),
  };
  return {
    advertiser_id: adv, campaign_name: name, budget: Math.round(b * 100) / 100, goal, gender,
    identity_id: iid, identity_type: type, identity_bc_id: bc || null, identity_name: str(v?.identity_name).slice(0, 80),
    item_id: item, post_text: str(v?.post_text).slice(0, 160), start_now: v?.start_now === true, rid,
  };
}

const groupName = (n: string) => `${n} · AG1`.slice(0, 512);
const adName = (n: string) => `${n} · Iklan 1`.slice(0, 512);

/* ── Demo (brand 114 etc.) ──────────────────────────────────────── */

const DEMO_IDS: TtamIdentity[] = [
  { identity_id: "DEMO-TTUSER-1", identity_type: "TT_USER", bc_id: null, name: "Akaun Demo", username: "brand.demo", avatar: null, can_pull: true },
  { identity_id: "DEMO-BCAUTH-1", identity_type: "BC_AUTH_TT", bc_id: "7000000000000000001", name: "Akaun Demo BC", username: "brand.demo.bc", avatar: null, can_pull: true },
];
const DEMO_TEXTS = [
  "Cara guna serum 3 langkah — kulit nampak cerah dalam seminggu",
  "Unboxing set hadiah hujung tahun #fyp",
  "Review jujur selepas 30 hari",
  "Promo payday: beli 2 percuma 1",
  "Soalan paling ramai tanya — jawapan di sini",
  "Rutin pagi 60 saat",
];
const demoPosts = (iid: string): TtamPost[] =>
  DEMO_TEXTS.map((text, i) => ({ item_id: `DEMO-POST-${iid.slice(-1)}${i + 1}`, text, poster: null, duration: 15 + i * 7, ad_auth: "AUTHORIZED" }));

/* ── Reads ──────────────────────────────────────────────────────── */

async function liveToken(bid: number): Promise<string> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(NO_SCOPE);
  return decryptToken(conn.access_token_enc);
}

async function readIdentityList(token: string, adv: string): Promise<TtamIdentity[]> {
  const info = await ttFetch("/advertiser/info/", { token, bigIntSafe: true, query: { advertiser_ids: [adv], fields: ["advertiser_id", "owner_bc_id"] } });
  const bc = str(info?.list?.[0]?.owner_bc_id);
  const out: TtamIdentity[] = [];
  const refs: { type: TtamIdentityType; bc: string | null }[] = [{ type: "TT_USER", bc: null }];
  if (NUM_RX.test(bc)) refs.push({ type: "BC_AUTH_TT", bc });
  for (const r of refs) {
    const d = await ttFetch("/identity/get/", {
      token, bigIntSafe: true,
      query: { advertiser_id: adv, identity_type: r.type, page_size: 100, ...(r.bc ? { identity_authorized_bc_id: r.bc } : {}) },
    });
    for (const x of (Array.isArray(d?.identity_list) ? d.identity_list : [])) {
      const id = str(x?.identity_id);
      if (!id) continue;
      out.push({
        identity_id: id, identity_type: r.type, bc_id: r.bc,
        name: str(x.display_name) || str(x.username) || id,
        username: x.username ? str(x.username).replace(/^@/, "") : null,
        avatar: httpsOrNull(x.profile_image),
        can_pull: x.can_pull_video !== false && str(x.available_status || "AVAILABLE") === "AVAILABLE",
      });
    }
  }
  return out;
}

/**
 * TikTok refuses an ad group whose daily budget is not MORE than USD 20 (or the same in the account's currency).
 * The brand's fixed USD rate (Profile → Currency Convert) converts it; without one, ≈ RM4.50 per USD (marked anggaran,
 * kept on the high side so a budget that passes here is not refused at the ad group step).
 */
const USD_MIN = 20;
const MYR_PER_USD_FALLBACK = 4.5;
export async function minDailyBudget(bid: number, cur: string): Promise<MinBudget | null> {
  if (cur === "USD") return { amount: USD_MIN, approx: false };
  const rates = await rateMap(bid); // units of a currency per 1 MYR
  const usd = rates.get("USD");
  const myrPerUsd = usd && usd > 0 ? 1 / usd : MYR_PER_USD_FALLBACK;
  const perMyr = cur === "MYR" ? 1 : rates.get(cur);
  if (!perMyr || !(perMyr > 0)) return null;
  return { amount: Math.ceil(USD_MIN * myrPerUsd * perMyr * 100) / 100, approx: !(usd && usd > 0) };
}
const fmtAmount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
function budgetTooLow(cur: string, m: MinBudget) {
  if (cur === "USD") return "Bajet harian ad group mesti melebihi USD 20 (minimum TikTok).";
  return m.approx
    ? `Bajet harian ad group mesti melebihi ${cur} ${fmtAmount(m.amount)} (anggaran setara USD 20, minimum TikTok).`
    : `Bajet harian ad group mesti melebihi ${cur} ${fmtAmount(m.amount)} (setara USD 20, minimum TikTok).`;
}

/** The dialog's first read: account, currency and the identities that can run a Spark Ad. */
export async function ttamCreateContext(bid: number, adv: string): Promise<TtamContext | null> {
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) return null;
  const base = { advertiser_name: acc.advertiser_name ?? null, currency: acc.currency, min_budget: await minDailyBudget(bid, acc.currency || "MYR") };
  if (demo) return { source: "demo", ...base, identities: DEMO_IDS, error: null };
  const key = `${adv}:spi:ids`;
  const hit = await cacheGet<TtamIdentity[]>(bid, key, IDS_TTL_MIN);
  if (hit) return { source: "tiktok", ...base, identities: hit, error: null };
  try {
    const token = await liveToken(bid);
    const ids = await withTtContext(bid, "ui", 25_000, () => readIdentityList(token, adv));
    await cachePut(bid, key, ids);
    return { source: "tiktok", ...base, identities: ids, error: null };
  } catch (e: any) {
    return { source: "tiktok", ...base, identities: [], error: String(e?.message || e).slice(0, 200) };
  }
}

const parsePost = (x: any): TtamPost | null => {
  const id = str(x?.item_id);
  if (!id) return null;
  const vi = x?.video_info ?? {};
  const dur = Number(vi.duration);
  return {
    item_id: id, text: str(x?.text).slice(0, 300),
    poster: httpsOrNull(vi.poster_url) ?? httpsOrNull(vi.preview_url) ?? null,
    duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : null,
    ad_auth: x?.auth_info?.ad_auth_status ? str(x.auth_info.ad_auth_status) : null,
  };
};

/** One page (20) of an identity's video posts. cursor = the last page's cursor (TT_USER / BC_AUTH_TT: a time value). */
export async function ttamPosts(bid: number, adv: string, ident: { identity_id: string; identity_type: TtamIdentityType; bc_id: string | null },
  cursor: string | null): Promise<{ posts: TtamPost[]; cursor: string | null; has_more: boolean; source: "demo" | "tiktok" }> {
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  if (!(await smartAccounts(bid, demo)).some((a) => a.advertiser_id === adv)) throw new Error("Akaun iklan ini bukan milik brand ini.");
  if (demo) return { posts: demoPosts(ident.identity_id), cursor: null, has_more: false, source: "demo" };
  const ctx = await ttamCreateContext(bid, adv);
  const known = ctx?.identities.find((i) => i.identity_id === ident.identity_id && i.identity_type === ident.identity_type);
  if (!known) throw new Error("Identiti ini tiada dalam akaun iklan ini.");
  const key = `${adv}:spi:p:${ident.identity_id}:${cursor ?? "0"}`;
  const hit = await cacheGet<{ posts: TtamPost[]; cursor: string | null; has_more: boolean }>(bid, key, POSTS_TTL_MIN);
  if (hit) return { ...hit, source: "tiktok" };
  const token = await liveToken(bid);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/identity/video/get/", {
      token, bigIntSafe: true,
      query: {
        advertiser_id: adv, identity_id: known.identity_id, identity_type: known.identity_type, count: 20, item_type: "VIDEO",
        ...(known.identity_type === "BC_AUTH_TT" ? { identity_authorized_bc_id: known.bc_id } : {}),
        ...(cursor && /^\d{1,20}$/.test(cursor) ? { cursor } : {}),
      },
    }));
  const page = {
    posts: (Array.isArray(d?.video_list) ? d.video_list : []).map(parsePost).filter((p: TtamPost | null): p is TtamPost => !!p),
    cursor: d?.cursor != null ? str(d.cursor) : null,
    has_more: d?.has_more === true,
  };
  await cachePut(bid, key, page);
  return { ...page, source: "tiktok" };
}

/** A campaign with exactly this name already in the account? (one read; preview only) */
async function nameTaken(token: string, adv: string, name: string): Promise<boolean> {
  const d = await ttFetch("/campaign/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_name: name }, page_size: 50 } });
  return (Array.isArray(d?.list) ? d.list : []).some((x: any) => str(x?.campaign_name) === name && str(x?.operation_status) !== "DELETE"
    && str(x?.secondary_status) !== "CAMPAIGN_STATUS_DELETE");
}

/* ── Planning ───────────────────────────────────────────────────── */

/**
 * The three requests of one create. `check` (the preview) also confirms with TikTok that the identity is linked,
 * the post is one of its posts and the name is free. The task re-plans each step without those reads.
 */
export async function planTtamCreate(bid: number, raw: any, opts: { check?: boolean } = {}): Promise<TtamPlan> {
  const v = cleanValue(raw);
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === v.advertiser_id);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const cur = acc.currency || "MYR";
  const minBudget = await minDailyBudget(bid, cur);
  if (minBudget && v.budget <= minBudget.amount) throw new Error(budgetTooLow(cur, minBudget));
  if (!demo && !conn.access_token_enc) throw new Error(NO_SCOPE);

  if (opts.check) {
    const ctx = await ttamCreateContext(bid, v.advertiser_id);
    if (ctx?.error) throw new Error(ctx.error);
    const ident = ctx?.identities.find((i) => i.identity_id === v.identity_id && i.identity_type === v.identity_type);
    if (!ident) throw new Error("Identiti ini tiada dalam akaun iklan ini.");
    if (!ident.can_pull) throw new Error("Akaun TikTok ini tidak membenarkan siarannya digunakan untuk iklan.");
    if (v.identity_type === "BC_AUTH_TT" && ident.bc_id !== v.identity_bc_id) throw new Error("Identiti Business Center tiada ID Business Center.");
    // The post must be one of this identity's posts (TikTok refuses the ad otherwise) — first 3 pages.
    let cursor: string | null = null, found = false;
    for (let i = 0; i < 3 && !found; i++) {
      const page = await ttamPosts(bid, v.advertiser_id, ident, cursor);
      found = page.posts.some((p) => p.item_id === v.item_id);
      if (!page.has_more || !page.cursor) break;
      cursor = page.cursor;
    }
    if (!found) throw new Error("Siaran ini tidak dijumpai di bawah akaun TikTok yang dipilih — pilih semula siaran.");
    if (!demo) {
      const token = await liveToken(bid);
      if (await withTtContext(bid, "ui", 15_000, () => nameTaken(token, v.advertiser_id, v.campaign_name)))
        throw new Error("Nama kempen ini sudah digunakan dalam akaun iklan ini — pilih nama lain.");
    }
  }

  const warnings: string[] = [
    "Kempen dicipta dalam keadaan dijeda dahulu, kemudian ad group dan iklan di bawahnya. Jika mana-mana langkah gagal, rantai berhenti dan kempen kekal dijeda — tiada belanja.",
  ];
  if (!minBudget)
    warnings.push("TikTok menetapkan bajet harian minimum untuk ad group (melebihi USD 20 sehari, atau nilai setara dalam mata wang akaun). Jika bajet terlalu rendah, TikTok menolak langkah ad group dan kempen kosong itu kekal dijeda.");
  warnings.push(v.start_now
    ? "Iklan mula berbelanja sebaik semua langkah berjaya dan TikTok meluluskan iklan."
    : "Kempen kekal dijeda selepas dicipta — hidupkan di senarai Kempen bila sedia.");
  warnings.push("TikTok menyemak setiap iklan baharu (biasanya dalam 24 jam) sebelum ia ditayang.");
  warnings.push("Iklan Spark: siaran TikTok dipromosi seperti sedia ada, dengan kapsyen siaran itu.");

  const creative: Record<string, unknown> = {
    ad_name: adName(v.campaign_name), ad_format: "SINGLE_VIDEO",
    identity_type: v.identity_type, identity_id: v.identity_id,
    ...(v.identity_type === "BC_AUTH_TT" ? { identity_authorized_bc_id: v.identity_bc_id } : {}),
    tiktok_item_id: v.item_id, operation_status: "ENABLE",
  };
  const steps: TtamPlan["steps"] = [
    {
      step: "campaign", name: v.campaign_name, path: "/campaign/create/",
      body: {
        advertiser_id: v.advertiser_id, campaign_name: v.campaign_name, objective_type: "VIDEO_VIEWS",
        budget_mode: "BUDGET_MODE_INFINITE", operation_status: "DISABLE", request_id: v.rid.campaign,
      },
    },
    {
      step: "adgroup", name: groupName(v.campaign_name), path: "/adgroup/create/",
      body: {
        advertiser_id: v.advertiser_id, campaign_id: NEW_CAMPAIGN, adgroup_name: groupName(v.campaign_name),
        placement_type: "PLACEMENT_TYPE_NORMAL", placements: ["PLACEMENT_TIKTOK"],
        location_ids: [MALAYSIA], age_groups: ADULTS, gender: v.gender,
        budget_mode: "BUDGET_MODE_DAY", budget: v.budget,
        schedule_type: "SCHEDULE_FROM_NOW", schedule_start_time: utcNow(),
        optimization_goal: v.goal, billing_event: "CPV", bid_display_mode: "CPV",
        bid_type: "BID_TYPE_NO_BID", pacing: "PACING_MODE_SMOOTH",
        operation_status: "ENABLE", request_id: v.rid.adgroup,
      },
    },
    {
      step: "ad", name: adName(v.campaign_name), path: "/ad/create/",
      body: { advertiser_id: v.advertiser_id, adgroup_id: NEW_ADGROUP, creatives: [creative] },
    },
  ];
  const after: Record<string, unknown> = {
    campaign_name: v.campaign_name, objective: "VIDEO_VIEWS", goal: v.goal, budget: v.budget, budget_mode: "BUDGET_MODE_DAY",
    audience: { gender: v.gender }, identities: [v.identity_name || v.identity_id], post: v.post_text || v.item_id,
    start: "NOW", status_after: v.start_now ? "ENABLE" : "DISABLE",
  };
  return { value: v, objectName: v.campaign_name, currency: cur, source: demo ? "demo" : "tiktok", before: {}, after, warnings, steps };
}

/** The request of one step with the IDs the steps before it returned (placeholders in a rehearsal). */
export function stepRequest(plan: TtamPlan, step: TtamStep, ids: { campaign_id?: string | null; adgroup_id?: string | null }) {
  const s = plan.steps.find((x) => x.step === step)!;
  const body = JSON.parse(JSON.stringify(s.body)) as Record<string, unknown>;
  if (step === "adgroup") body.campaign_id = ids.campaign_id || NEW_CAMPAIGN;
  if (step === "ad") body.adgroup_id = ids.adgroup_id || NEW_ADGROUP;
  return { ...s, body };
}

/* ── After a live step ──────────────────────────────────────────── */

const newId = (step: TtamStep, data: any): string | null => {
  const v = step === "campaign" ? data?.campaign_id
    : step === "adgroup" ? data?.adgroup_id
    : (Array.isArray(data?.ad_ids) ? data.ad_ids[0] : null) ?? data?.creatives?.[0]?.ad_id ?? data?.ad_id;
  return v != null && str(v) ? str(v) : null;
};

/** Live only: re-read what the step created. Always keeps the new ID (the next step needs it). */
export async function verifyTtamStep(token: string, adv: string, step: TtamStep, data: any): Promise<unknown> {
  const id = newId(step, data);
  if (!id) return { error: "TikTok tidak memulangkan ID objek baharu." };
  try {
    if (step === "campaign") {
      const c = await readManual(token, adv, id);
      return { id, campaign_id: id, name: c?.name ?? null, operation_status: c?.status ?? null, objective: c?.objective ?? null };
    }
    if (step === "adgroup") {
      const x = await readAdgroupRaw(token, adv, id);
      const g = x ? parseManualAdgroup(x) : null;
      return { id, adgroup_id: id, name: g?.name ?? null, operation_status: g?.status ?? null, budget: g?.budget ?? null, secondary_status: g?.secondary_status ?? null };
    }
    const x = await readAdRaw(token, adv, id);
    const a = x ? parseManualAd(x, new Set()) : null;
    return { id, ad_id: id, name: a?.name ?? null, operation_status: a?.status ?? null, secondary_status: a?.secondary_status ?? null, review: a?.review ?? null };
  } catch (e: any) {
    return { id, error: String(e?.message || e).slice(0, 200) };
  }
}

/**
 * Retry safety (live, attempt 2+): the step before may already have succeeded at TikTok even though its answer was
 * lost. Returns the existing object's ID so the step isn't created twice:
 *   campaign: a campaign with exactly this name (the preview refused a name already in use);
 *   adgroup:  any ad group in the new campaign;  ad: any ad in the new ad group.
 */
export async function existingObject(bid: number, adv: string, step: TtamStep, ref: { name: string; campaign_id?: string | null; adgroup_id?: string | null }): Promise<string | null> {
  const conn = await getConn(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return null;
  const token = decryptToken(conn.access_token_enc);
  return withTtContext(bid, "ui", 15_000, async () => {
    if (step === "campaign") {
      const d = await ttFetch("/campaign/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_name: ref.name }, page_size: 50 } });
      const hit = (Array.isArray(d?.list) ? d.list : []).find((x: any) => str(x?.campaign_name) === ref.name && str(x?.objective_type) === "VIDEO_VIEWS"
        && str(x?.operation_status) !== "DELETE");
      return hit ? str(hit.campaign_id) : null;
    }
    if (step === "adgroup" && ref.campaign_id) {
      const d = await ttFetch("/adgroup/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [ref.campaign_id] }, page_size: 10 } });
      const hit = (Array.isArray(d?.list) ? d.list : []).find((x: any) => str(x?.operation_status) !== "DELETE");
      return hit ? str(hit.adgroup_id) : null;
    }
    if (step === "ad" && ref.adgroup_id) {
      const d = await ttFetch("/ad/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { adgroup_ids: [ref.adgroup_id] }, page_size: 10 } });
      const hit = (Array.isArray(d?.list) ? d.list : []).find((x: any) => str(x?.operation_status) !== "DELETE");
      return hit ? str(hit.ad_id) : null;
    }
    return null;
  }).catch(() => null);
}

/* ── The task's items ───────────────────────────────────────────── */

export const ttamStepName = (v: TtamCreateValue, step: TtamStep) =>
  step === "campaign" ? v.campaign_name : step === "adgroup" ? groupName(v.campaign_name) : adName(v.campaign_name);

/** What each step makes (shown on the task's item). */
export function ttamStepAfter(v: TtamCreateValue, step: TtamStep): Record<string, unknown> {
  if (step === "campaign") return { campaign_name: v.campaign_name, objective: "VIDEO_VIEWS", status_after: "DISABLE" };
  if (step === "adgroup")
    return { adgroup_name: groupName(v.campaign_name), budget: v.budget, budget_mode: "BUDGET_MODE_DAY", goal: v.goal, audience: { gender: v.gender } };
  return { identities: [v.identity_name || v.identity_id], post: v.post_text || v.item_id };
}
