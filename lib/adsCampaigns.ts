import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { adsWriteMode, adsWriteModeFor, scopeOk, writeGate, type Gate } from "@/lib/adsWrite";
import {
  NO_CONN, NO_SCOPE, ZERO, addDays, cacheGet, cachePut, demoAll, demoMetric, getConn, hash, lastChanges, mytToday, nOrNull, pages,
  parseAd, parseCampaignRaw, planDeleteCheck, planSmartAction, readDeleted, reportBy, reviewOf, smartAccounts, smartState, str, verifySmart,
  type SpChange, type SpMetric, type SpPlan, type SpState,
} from "@/lib/adsSmart";

/**
 * IKLAN → Ads → Campaigns (key run-smart): one list of the brand's TTAM campaigns across up to 10 ad accounts,
 * Manual (regular auction campaigns, /campaign/get/ with campaign_automation_type MANUAL) and Smart+ (Upgraded
 * Smart+, /smart_plus/campaign/get/ via lib/adsSmart). Metrics: /report/integrated/get/ AUCTION_CAMPAIGN (one
 * report covers both types). GMV Max campaigns are never listed here (they have their own pages).
 * Writes (status / budget / rename) are planned here and run through lib/adsWrite.ts as platform "smart_plus"
 * (the Sambungan switch "Kawalan iklan TTAM"). Demo brands get generated campaigns; nothing goes to TikTok.
 */

export type AdsCtype = "MANUAL" | "SMART";
export const ADS_CTYPES: AdsCtype[] = ["MANUAL", "SMART"];
export const MAX_ADS_ACCOUNTS = 10;

export type AdsCampaign = {
  advertiser_id: string; campaign_id: string; name: string; ctype: AdsCtype; objective: string;
  status: string; secondary_status: string | null;
  /** Campaign-level budget; null = the budget sits on the ad groups. */
  budget: number | null; budget_mode: string | null; cbo: boolean; currency: string;
  /** MYT "YYYY-MM-DD HH:MM" (TikTok gives UTC). */
  created: string | null;
  today: SpMetric; d7: SpMetric; last_change: SpChange | null;
  /** Enabled campaigns: TikTok's review of their enabled ads (as Ads Manager rolls it up). Absent = not read. */
  ads?: AdsRollup | null;
};
export type AdsRollup = { total: number; review: number; rejected: number };
export type AdsAccount = {
  advertiser_id: string; advertiser_name: string; currency: string; per_myr: number | null; error: string | null;
};
export type AdsPayload = {
  demo: boolean; mode: ReturnType<typeof adsWriteMode>; gate: Gate;
  scope: { ok: boolean; code: number | null; message: string | null };
  accounts: AdsAccount[]; campaigns: AdsCampaign[]; today: string;
};

/** TikTok "YYYY-MM-DD HH:MM:SS" (UTC) → MYT "YYYY-MM-DD HH:MM". */
export function toMyt(utc: string | null | undefined): string | null {
  if (!utc) return null;
  const d = new Date(`${utc.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

export type RawManual = {
  campaign_id: string; name: string; objective: string; status: string; secondary_status: string | null;
  budget: number | null; budget_mode: string | null; cbo: boolean; modify_time: string | null; create_time: string | null;
};

/** A regular campaign: its budget is campaign-level unless the mode is "no limit" (budgets on the ad groups). */
const parseManual = (x: any): RawManual => {
  const budget = nOrNull(x.budget);
  const mode = x.budget_mode ? str(x.budget_mode) : null;
  const campLevel = !!mode && mode !== "BUDGET_MODE_INFINITE" && (budget ?? 0) > 0;
  return {
    campaign_id: str(x.campaign_id), name: str(x.campaign_name) || str(x.campaign_id), objective: str(x.objective_type) || "—",
    status: str(x.operation_status) || "UNKNOWN", secondary_status: x.secondary_status ? str(x.secondary_status) : null,
    budget: campLevel ? budget : null, budget_mode: mode, cbo: x.budget_optimize_on === true || x.budget_optimize_on === "ON",
    modify_time: x.modify_time ? str(x.modify_time) : null, create_time: x.create_time ? str(x.create_time) : null,
  };
};

/* ── Demo (BRD-REVIEW / demo brands) ────────────────────────────── */

const DEMO_MANUAL = [
  { obj: "TRAFFIC", name: "Manual — Traffic Laman Produk Utama", budget: 150, mode: "BUDGET_MODE_DAY", status: "ENABLE" },
  { obj: "LEAD_GENERATION", name: "Manual — Leads Borang Agen Baharu", budget: null, mode: "BUDGET_MODE_INFINITE", status: "ENABLE" },
  { obj: "VIDEO_VIEWS", name: "Manual — Tontonan Video Raya", budget: 70, mode: "BUDGET_MODE_DAY", status: "DISABLE" },
  { obj: "REACH", name: "Manual — Capaian Lembah Klang", budget: 900, mode: "BUDGET_MODE_TOTAL", status: "ENABLE" },
];
export function demoManual(adv: string, idx: number, today: string): AdsCampaign[] {
  const tail = adv.replace(/\D/g, "").slice(-3) || String(idx + 1);
  const picks = idx === 0 ? DEMO_MANUAL.slice(0, 3) : idx === 1 ? DEMO_MANUAL.slice(3) : [];
  return picks.map((p, i) => {
    const cid = `MN${tail}0${i + 1}`;
    const on = p.status === "ENABLE";
    return {
      advertiser_id: adv, campaign_id: cid, name: p.name, ctype: "MANUAL", objective: p.obj, status: p.status, secondary_status: null,
      budget: p.budget, budget_mode: p.mode, cbo: false, currency: "MYR",
      created: `${addDays(today, -(20 + i * 11 + (hash(cid) % 5)))} 10:${String(10 + i * 7).padStart(2, "0")}`,
      today: demoMetric(`${cid}t`, 1, on, p.obj), d7: demoMetric(cid, 7, on, p.obj), last_change: null,
    };
  });
}

async function demoCampaigns(bid: number, advs: string[], today: string): Promise<AdsCampaign[]> {
  const all = await smartAccounts(bid, true);
  const order = new Map(all.map((a, i) => [a.advertiser_id, i]));
  const smart: AdsCampaign[] = (await demoAll(bid, today)).map((t) => ({
    advertiser_id: t.campaign.advertiser_id, campaign_id: t.campaign.campaign_id, name: t.campaign.name, ctype: "SMART",
    objective: t.campaign.objective, status: t.campaign.status, secondary_status: t.campaign.secondary_status,
    budget: t.campaign.budget, budget_mode: t.campaign.budget_mode, cbo: t.campaign.cbo, currency: t.campaign.currency,
    created: t.campaign.create_time ? t.campaign.create_time.slice(0, 16) : null,
    today: t.campaign.today, d7: t.campaign.d7, last_change: null,
    ...(t.campaign.status === "ENABLE" ? { ads: demoRollup(t.ads) } : {}),
  }));
  const manual = advs.flatMap((a) => demoManual(a, order.get(a) ?? 9, today));
  return [...smart.filter((c) => advs.includes(c.advertiser_id)), ...manual];
}

function demoRollup(ads: { status: string; review: ReturnType<typeof reviewOf> }[]): AdsRollup {
  const on = ads.filter((x) => x.status === "ENABLE");
  return { total: on.length, review: on.filter((x) => x.review === "review").length, rejected: on.filter((x) => x.review === "rejected").length };
}

/* ── One account (real) ─────────────────────────────────────────── */

type AccountRead = { campaigns: AdsCampaign[]; error: string | null };

/** GMV Max campaigns of this account we already sync (never listed as Manual here). */
export async function gmvIds(bid: number, adv: string): Promise<Set<string>> {
  const rows = await db
    .prepare("SELECT DISTINCT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ?")
    .all<{ campaign_id: string }>(bid, adv)
    .catch(() => [] as { campaign_id: string }[]);
  return new Set(rows.map((r) => String(r.campaign_id)));
}

/** Smart+ + Manual campaigns of one account with today / 7-day metrics (cached 3 min; a write drops it). */
async function accountRead(bid: number, token: string, a: { advertiser_id: string; currency: string }, today: string): Promise<AccountRead> {
  // "…:sp…" so dropSmartCache (after any TTAM write on this account) forgets it too.
  const key = `${a.advertiser_id}:sp_all`;
  const cached = await cacheGet<AccountRead>(bid, key);
  if (cached) return cached;
  let out: AccountRead;
  try {
    const gmv = await gmvIds(bid, a.advertiser_id);
    out = await withTtContext(bid, "ui", 40_000, async () => {
      const smart = (await pages("/smart_plus/campaign/get/", token, { advertiser_id: a.advertiser_id }, 100, 3))
        .map(parseCampaignRaw).filter((c) => c.status !== "DELETE" && c.campaign_id);
      const smartIds = new Set(smart.map((c) => c.campaign_id));
      const manual = (await pages("/campaign/get/", token,
        { advertiser_id: a.advertiser_id, filtering: { campaign_automation_type: "MANUAL" } }, 200, 3))
        .map(parseManual).filter((c) => c.status !== "DELETE" && c.campaign_id && !smartIds.has(c.campaign_id) && !gmv.has(c.campaign_id));
      const rep = smart.length || manual.length ? await reportBy(token, a.advertiser_id, "campaign", today)
        : { today: new Map<string, SpMetric>(), d7: new Map<string, SpMetric>() };
      const roll = await adsRollup(token, a.advertiser_id, manual, smart);
      const row = (c: RawManual | ReturnType<typeof parseCampaignRaw>, ctype: AdsCtype): AdsCampaign => ({
        advertiser_id: a.advertiser_id, campaign_id: c.campaign_id, name: c.name, ctype, objective: c.objective, status: c.status,
        secondary_status: c.secondary_status, budget: c.budget, budget_mode: c.budget_mode, cbo: c.cbo, currency: a.currency,
        created: toMyt(c.create_time ?? null), today: rep.today.get(c.campaign_id) ?? ZERO, d7: rep.d7.get(c.campaign_id) ?? ZERO,
        last_change: null, ...(c.status === "ENABLE" ? { ads: roll.get(c.campaign_id) ?? (roll.has("") ? { total: 0, review: 0, rejected: 0 } : null) } : {}),
      });
      return { campaigns: [...smart.map((c) => row(c, "SMART")), ...manual.map((c) => row(c, "MANUAL"))], error: null };
    });
  } catch (e: any) {
    return { campaigns: [], error: String(e?.message || e).slice(0, 200) };
  }
  await cachePut(bid, key, out);
  return out;
}

/**
 * The review state of every enabled ad under the enabled campaigns (Manual: /ad/get/, Smart+: /smart_plus/ad/get/),
 * so the list can say "Dalam semakan" / "N iklan ditolak" / "Tidak ditayang" like Ads Manager. A hint only: if TikTok
 * doesn't answer, the list shows no rollup. The key "" marks a read that succeeded (so 0 ads = no enabled ads).
 */
async function adsRollup(token: string, adv: string, manual: { campaign_id: string; status: string }[], smart: { campaign_id: string; status: string }[]) {
  const out = new Map<string, AdsRollup>();
  const add = (cid: string, r: ReturnType<typeof reviewOf>) => {
    const x = out.get(cid) ?? { total: 0, review: 0, rejected: 0 };
    x.total++;
    if (r === "review") x.review++;
    if (r === "rejected") x.rejected++;
    out.set(cid, x);
  };
  const on = (xs: { campaign_id: string; status: string }[]) => xs.filter((c) => c.status === "ENABLE").map((c) => c.campaign_id).slice(0, 100);
  try {
    const m = on(manual), sp = on(smart);
    if (m.length)
      for (const x of await pages("/ad/get/", token, {
        advertiser_id: adv, filtering: { campaign_ids: m }, fields: ["ad_id", "campaign_id", "operation_status", "secondary_status"],
      }, 1000, 2))
        if (str(x.operation_status) === "ENABLE") add(str(x.campaign_id), reviewOf(x.secondary_status ? str(x.secondary_status) : null));
    if (sp.length)
      for (const x of await pages("/smart_plus/ad/get/", token, { advertiser_id: adv, filtering: { campaign_ids: sp }, include_effective_status: true }, 100, 3))
        { const ad = parseAd(x); if (ad.status === "ENABLE") add(ad.campaign_id, ad.review); }
    out.set("", { total: 0, review: 0, rejected: 0 });
  } catch {
    return new Map<string, AdsRollup>();
  }
  return out;
}

/** The campaigns of the chosen accounts (owned by the brand; max 10). Unknown ids are ignored. */
export async function loadAdsCampaigns(bid: number, advIds: string[], fresh = false): Promise<AdsPayload> {
  const today = mytToday();
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  const gate = await writeGate(bid, "smart_plus");
  const scope = demo ? { ok: true, code: null, message: null }
    : conn?.access_token_enc ? await scopeOk(bid, "smart_plus") : { ok: false, code: null, message: null };
  const rates = await rateMap(bid);
  const owned = conn ? await smartAccounts(bid, demo) : [];
  const want = new Set(advIds.slice(0, MAX_ADS_ACCOUNTS));
  const accounts: AdsAccount[] = owned.filter((a) => want.has(a.advertiser_id))
    .map((a) => ({ ...a, per_myr: a.currency === HOME_CURRENCY ? 1 : rates.get(a.currency) ?? null, error: null }));
  let campaigns: AdsCampaign[] = [];
  if (demo) {
    campaigns = await demoCampaigns(bid, accounts.map((a) => a.advertiser_id), today);
  } else if (conn?.access_token_enc && scope.ok) {
    const token = decryptToken(conn.access_token_enc);
    for (const a of accounts) {
      if (fresh) await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, `${a.advertiser_id}:sp_all`).catch(() => null);
      const r = await accountRead(bid, token, a, today);
      a.error = r.error;
      campaigns.push(...r.campaigns);
    }
  }
  const changes = await lastChanges(bid);
  for (const c of campaigns) c.last_change = changes.get(c.campaign_id) ?? null;
  return { demo, mode: adsWriteModeFor(bid), gate, scope: { ok: scope.ok, code: scope.code, message: scope.message }, accounts, campaigns, today };
}

/* ── One campaign, fresh (the "before" of a change) ─────────────── */

/** The campaign as SpState (campaign variant), whatever its type, so one planner / modal serves both. */
export async function adsCampaignState(bid: number, adv: string, ctype: AdsCtype, cid: string): Promise<Extract<SpState, { level: "campaign" }>> {
  if (ctype === "SMART") {
    const s = await smartState(bid, adv, "campaign", cid);
    if (s.level !== "campaign") throw new Error("Objek tidak dijumpai dalam akaun iklan brand ini.");
    return s;
  }
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const demo = !!conn.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const notFound = new Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
  if (demo) {
    const all = await smartAccounts(bid, true);
    const idx = all.findIndex((a) => a.advertiser_id === adv);
    const c = demoManual(adv, idx < 0 ? 9 : idx, mytToday()).find((x) => x.campaign_id === cid);
    if (!c) throw notFound;
    return {
      level: "campaign", source: "demo", currency: acc.currency,
      c: { campaign_id: c.campaign_id, name: c.name, objective: c.objective, status: c.status, secondary_status: null,
        budget: c.budget, budget_mode: c.budget_mode, cbo: c.cbo, modify_time: null, create_time: null },
    };
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn.access_token_enc ? NO_SCOPE : NO_CONN);
  const token = decryptToken(conn.access_token_enc);
  const c = await withTtContext(bid, "ui", 20_000, () => readManual(token, adv, cid));
  if (!c) throw notFound;
  if ((await gmvIds(bid, adv)).has(cid)) throw new Error("Ini kempen GMV Max — urus di GMV Max → Kempen.");
  return { level: "campaign", source: "tiktok", currency: acc.currency, c };
}

export async function readManual(token: string, adv: string, cid: string): Promise<RawManual | null> {
  const d = await ttFetch("/campaign/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, filtering: { campaign_ids: [cid] }, page_size: 1 } });
  const x = d.list?.[0];
  return x ? parseManual(x) : null;
}

/** Today's spend of a campaign from the cached list (TikTok refuses a budget under 105% of what was spent). */
async function spentToday(bid: number, adv: string, cid: string): Promise<number | null> {
  const c = await cacheGet<AccountRead>(bid, `${adv}:sp_all`, 30);
  const hit = c?.campaigns.find((x) => x.campaign_id === cid);
  return hit ? hit.today.spend : null;
}

const EMOJI = /\p{Extended_Pictographic}/u;
export type AdsAction = "status" | "budget" | "rename" | "delete";
export const ADS_ACTIONS: AdsAction[] = ["status", "budget", "rename", "delete"];

/** One campaign action of either type: validate and build the exact request. Throws Error(message). */
export async function planAdsAction(bid: number, adv: string, ctype: AdsCtype, cid: string, action: AdsAction, value: any,
  pre?: Extract<SpState, { level: "campaign" }>): Promise<SpPlan> {
  const s = pre ?? await adsCampaignState(bid, adv, ctype, cid);
  if (ctype === "SMART") {
    const plan = await planSmartAction(bid, adv, "campaign", cid, action, value, s);
    if (action === "budget") {
      const spent = await spentToday(bid, adv, cid);
      const nb = Number(plan.after.budget);
      if (spent != null && spent > 0 && nb < spent * 1.05)
        throw new Error("Bajet baharu terlalu rendah — TikTok memerlukan sekurang-kurangnya 105% daripada belanja kempen hari ini.");
    }
    return plan;
  }
  const c = s.c;
  if (c.status === "DELETE") throw new Error("Objek ini sudah dipadam.");
  const warnings: string[] = [];
  const base = { objectType: "campaign", objectName: c.name, state: s };
  if (action === "delete") {
    warnings.push(...planDeleteCheck(c.name, value));
    return { before: { operation_status: c.status }, after: { operation_status: "DELETE" }, warnings, path: "/campaign/status/update/",
      body: { advertiser_id: adv, campaign_ids: [cid], operation_status: "DELETE" }, ...base };
  }
  if (action === "status") {
    const op = String(value?.operation_status ?? "");
    if (op !== "ENABLE" && op !== "DISABLE") throw new Error("Status tidak sah.");
    if (op === c.status) throw new Error(op === "ENABLE" ? "Kempen ini sudah aktif." : "Kempen ini sudah dihentikan sementara.");
    if (op === "ENABLE") warnings.push("Iklan akan mula berbelanja serta-merta selepas diaktifkan.");
    else warnings.push("Semua iklan di bawahnya berhenti dihantar selagi ia dihentikan sementara.");
    return { before: { operation_status: c.status }, after: { operation_status: op }, warnings, path: "/campaign/status/update/",
      body: { advertiser_id: adv, campaign_ids: [cid], operation_status: op }, ...base };
  }
  if (action === "rename") {
    const n = String(value?.name ?? "").trim();
    if (!n) throw new Error("Nama tidak boleh kosong.");
    if (n.length > 512) throw new Error("Nama terlalu panjang (maksimum 512 aksara).");
    if (EMOJI.test(n)) throw new Error("Nama tidak boleh mengandungi emoji.");
    if (n === c.name) throw new Error("Nama sama seperti sekarang.");
    return { before: { campaign_name: c.name }, after: { campaign_name: n }, warnings, path: "/campaign/update/",
      body: { advertiser_id: adv, campaign_id: cid, campaign_name: n }, ...base };
  }
  if (action === "budget") {
    const b = Number(value?.budget);
    if (!(b > 0)) throw new Error("Bajet mesti lebih daripada 0.");
    const nb = Math.round(b * 100) / 100;
    if (c.budget == null) throw new Error("Bajet kempen ini ditetapkan di peringkat ad group.");
    const cur = c.budget;
    if (Math.abs(nb - cur) < 0.005) throw new Error("Bajet sama seperti sekarang.");
    const spent = await spentToday(bid, adv, cid);
    if (spent != null && spent > 0 && nb < spent * 1.05)
      throw new Error("Bajet baharu terlalu rendah — TikTok memerlukan sekurang-kurangnya 105% daripada belanja kempen hari ini.");
    const lifetime = /TOTAL/i.test(c.budget_mode ?? "");
    if (lifetime) warnings.push("Ini bajet sepanjang hayat kempen, bukan bajet harian.");
    if (nb > cur * 2) warnings.push("Bajet dinaikkan lebih daripada 2× — pastikan baki akaun mencukupi.");
    if (nb > cur * 1.5 || nb < cur * 0.5) warnings.push("Perubahan bajet yang besar boleh mengganggu fasa pembelajaran iklan.");
    // budget_mode (lifetime only) labels the change; the undo reads budget alone.
    const m = lifetime ? { budget_mode: c.budget_mode } : {};
    return { before: { budget: cur, ...m }, after: { budget: nb, ...m }, warnings, path: "/campaign/update/",
      body: { advertiser_id: adv, campaign_id: cid, budget: nb }, ...base };
  }
  throw new Error("Tindakan tidak dikenali.");
}

/** Live only: re-read the campaign after the write. */
export async function verifyAdsCampaign(token: string, adv: string, ctype: AdsCtype, cid: string, action: AdsAction): Promise<unknown> {
  if (ctype === "SMART") return verifySmart(token, adv, "campaign", cid, action);
  if (action === "delete") return readDeleted(token, "/campaign/get/", adv, cid);
  const c = await readManual(token, adv, cid);
  return c ? { operation_status: c.status, campaign_name: c.name, budget: c.budget, secondary_status: c.secondary_status } : { found: false };
}
