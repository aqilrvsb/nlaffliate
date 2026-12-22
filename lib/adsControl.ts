import { getInfos, splitTarget } from "@/lib/campInfo";
import type { Margin } from "@/lib/margin";
import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { TikTokError, decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { adsWriteMode, adsWriteModeFor, scopeOk, writeGate, type Gate } from "@/lib/adsWrite";
import { protectionDays } from "@/lib/roiProtection";
import { NO_COUNTS, protectionStatus, type ProtStatus } from "@/lib/roiProtectionRules";

/**
 * Read side of "Run Iklan GMV": the brand's ad accounts (balance, days of spend left, exclusive
 * GMV Max authorisation for the shop) and its GMV Max campaigns with today / yesterday / 7-day
 * spend, GMV and ROAS from our synced data. When the token has the GMV Max scopes the campaign
 * list is refreshed from TikTok (status, name, last change); otherwise it is our latest synced
 * row of each campaign. Money: RM for display; budgets also in the account's own currency,
 * because that is what TikTok takes.
 */

export type GmvAccount = {
  advertiser_id: string; advertiser_name: string; store_id: string; store_name: string;
  currency: string; per_myr: number | null;
  balance: number | null; balance_rm: number | null; avg7_rm: number; days_left: number | null;
  /** "zero_spending": TikTok reports 0 but the account still spends (credit / Business Center funds). */
  balance_note: "zero_spending" | null;
  exclusive: { advertiser_id: string; advertiser_name: string; status: string } | null;
  exclusive_self: boolean | null;
  info_error: string | null; fetched_at: string | null;
};
export type Metric = { spend: number; gmv: number; roas: number | null };
export type GmvCampaign = {
  advertiser_id: string; store_id: string; campaign_id: string; name: string;
  type: "LIVE" | "PRODUCT"; status: string; secondary_status: string | null;
  /** ROI target a change replaces (the base one — campaign info when known, else the synced report value). */
  bid_type: string | null; roas_bid: number | null;
  /** Promotion days on and today's synced row shows TikTok's lowered target: that target (else null/absent). */
  promo_roas?: number | null;
  budget: number | null; budget_rm: number | null; currency: string;
  tt_account_name: string | null; last_seen: string;
  today: Metric; yesterday: Metric; d7: Metric;
  last_change: { at: string; action: string; who: string; mode: string } | null;
  modify_time: string | null; roi_changes_today: number;
  from_tiktok: boolean;
  /** SKU orders today (for the ROI-protection credit estimate). */
  orders_today: number;
  /** SKU orders over the 7-day window (d7) — average order value for the margin layer. */
  orders_d7: number;
  /**
   * Learning phase: created, or ROI / budget changed, in the last 72 h → "avoid changes until" this
   * time (ISO, UTC). From TikTok's change log + our own live writes (demo: rehearsals too). Null = none.
   */
  learn_until?: string | null;
  /**
   * LIVE campaigns only — spend judged per LIVE session, not per calendar day (H6 "Kenapa tak spend?"):
   * on_air = the linked account is LIVE now (since = start ISO UTC, mins on air, spend RM in this
   * session); days7 = days in the 7-day window with a LIVE of that account (Seller Center) or a GMV
   * Max room of this campaign; spend_live_days = the campaign's spend (RM) on those days.
   */
  live_rule?: { on_air: { since: string; mins: number; spend: number } | null; days7: number; spend_live_days: number } | null;
  /** TikTok ROI protection today, from our audit log (see lib/roiProtectionRules.ts). */
  protection: ProtStatus | null;
};
export type GmvPayload = {
  demo: boolean; mode: ReturnType<typeof adsWriteMode>; gate: Gate;
  scope: { ok: boolean; code: number | null; message: string | null };
  accounts: GmvAccount[]; campaigns: GmvCampaign[];
  today: string;
  /** The brand's margin (Profile) → break-even ROI / estimated profit. Null when unset or for a marketer. */
  margin?: Margin | null;
  /** Currencies of ad accounts with no exchange rate (not counted) — the beginner checklist. */
  no_rate?: string[];
  /** ?quick=1: database + cached TikTok reads only; the full payload (fresh TikTok status / balance) follows. */
  partial?: boolean;
};

const mytToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const metric = (spend: number, gmv: number): Metric => ({ spend, gmv, roas: spend > 0 ? gmv / spend : null });

const ACCOUNT_TTL_MIN = 5;
/** jsonb read back: an object (or, for rows written as JSON text, parsed). */
const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
const CAMPAIGN_TTL_MIN = 2;
/** TikTok reads per brand page load run at most this many at a time (one account = 1–4 calls; the
 *  ads:other fuse is 10/s app-wide). Sequential reads over 8 accounts made the first open take ~6 s. */
const ACCOUNT_PAR = 4;
async function eachLimit<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

/** advertiser/info (balance) + store/list (exclusive authorisation), cached 5 min per account.
 *  quick: the last cached read whatever its age, never TikTok (the page's instant first paint). */
async function accountInfo(bid: number, token: string, links: { advertiser_id: string; store_id: string }[], quick = false) {
  const out = new Map<string, { balance: number | null; exclusive: GmvAccount["exclusive"]; error: string | null; fetched_at: string }>();
  const cached = await db
    .prepare(
      `SELECT advertiser_id, data, fetched_at::text AS fetched_at FROM ads_account_cache
        WHERE brand_user_id = ? AND advertiser_id NOT LIKE '%:%' AND fetched_at > now() - make_interval(mins => ?)`
    )
    .all<{ advertiser_id: string; data: any; fetched_at: string }>(bid, quick ? 7 * 24 * 60 : ACCOUNT_TTL_MIN);
  for (const c of cached) out.set(c.advertiser_id, { ...obj<object>(c.data), fetched_at: c.fetched_at } as any);
  const need = links.filter((l) => !out.has(l.advertiser_id));
  if (!need.length || quick) return out;
  await withTtContext(bid, "ui", 25_000, async () => {
    const balances = new Map<string, number | null>();
    let infoErr: string | null = null;
    try {
      const d = await ttFetch("/advertiser/info/", {
        token, query: { advertiser_ids: need.map((l) => l.advertiser_id), fields: ["advertiser_id", "balance", "currency", "status"] },
      });
      for (const a of d.list ?? []) balances.set(String(a.advertiser_id), a.balance == null ? null : Number(a.balance));
    } catch (e: any) {
      infoErr = String(e?.message || e).slice(0, 160);
    }
    await eachLimit(need, ACCOUNT_PAR, async (l) => {
      let exclusive: GmvAccount["exclusive"] = null;
      let error = infoErr;
      try {
        const d = await ttFetch("/gmv_max/store/list/", { token, query: { advertiser_id: l.advertiser_id } });
        const s = (d.store_list ?? []).find((x: any) => String(x.store_id) === l.store_id);
        const ex = s?.exclusive_authorized_advertiser_info;
        if (ex?.advertiser_id)
          exclusive = { advertiser_id: String(ex.advertiser_id), advertiser_name: String(ex.advertiser_name ?? ""), status: String(ex.advertiser_status ?? "") };
      } catch (e: any) {
        error = error ?? String(e?.message || e).slice(0, 160);
      }
      const data = { balance: balances.get(l.advertiser_id) ?? null, exclusive, error };
      await db
        .prepare(
          `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
           ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
        )
        .run(bid, l.advertiser_id, JSON.stringify(data));
      out.set(l.advertiser_id, { ...data, fetched_at: new Date().toISOString() });
    });
  }).catch(() => null);
  return out;
}

type TtCampaign = { campaign_id: string; campaign_name: string; operation_status: string; secondary_status: string | null; modify_time: string | null; type: "LIVE" | "PRODUCT" };

/** gmv_max/campaign/get for one account (LIVE + PRODUCT, up to 200 each), cached 2 min. quick: last cached list, never TikTok. */
async function tiktokCampaigns(bid: number, token: string, adv: string, quick = false): Promise<TtCampaign[] | null> {
  const key = `${adv}:campaigns`;
  const c = await db
    .prepare(
      `SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?
          AND fetched_at > now() - make_interval(mins => ?)`
    )
    .get<{ data: TtCampaign[] }>(bid, key, quick ? 24 * 60 : CAMPAIGN_TTL_MIN);
  if (c) return obj<TtCampaign[]>(c.data);
  if (quick) return null;
  const list: TtCampaign[] = [];
  try {
    await withTtContext(bid, "ui", 20_000, async () => {
      // LIVE and PRODUCT lists in parallel (each up to 2 pages in order); the order of `list` doesn't matter.
      await Promise.all(([["LIVE_GMV_MAX", "LIVE"], ["PRODUCT_GMV_MAX", "PRODUCT"]] as const).map(async ([ptype, type]) => {
        for (let page = 1; page <= 2; page++) {
          const d = await ttFetch("/gmv_max/campaign/get/", {
            token, bigIntSafe: true,
            query: { advertiser_id: adv, filtering: { gmv_max_promotion_types: [ptype] }, page, page_size: 100 },
          });
          for (const x of d.list ?? [])
            list.push({
              campaign_id: String(x.campaign_id), campaign_name: String(x.campaign_name ?? ""),
              operation_status: String(x.operation_status ?? ""), secondary_status: x.secondary_status ? String(x.secondary_status) : null,
              modify_time: x.modify_time ? String(x.modify_time) : null, type,
            });
          if (Number(d.page_info?.total_page ?? 1) <= page) break;
        }
      }));
    });
  } catch (e) {
    if (e instanceof TikTokError) return null;
    return null;
  }
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(list));
  return list;
}

/**
 * Campaigns TikTok lists for one account + shop that our synced reports have not shown yet (made minutes ago, or
 * not spent yet), so a rule can target them at once. TikTok's list has no shop ID, so this only answers for an
 * account linked to exactly ONE shop of the brand (otherwise the shop could be wrong). Same 2-minute cache as
 * Run Iklan. Never throws; demo / no token / no GMV Max scope → [].
 */
export async function unsyncedCampaigns(bid: number, adv: string, store: string): Promise<{
  campaign_id: string; campaign_name: string; operation_status: string; promotion_type: "LIVE" | "PRODUCT";
}[]> {
  try {
    const conn = await db
      .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
      .get<{ demo: boolean; access_token_enc: string | null }>(bid);
    if (!conn || conn.demo || !conn.access_token_enc) return [];
    const links = await brandLinks(bid, false);
    const mine = links.filter((l) => l.advertiser_id === adv);
    if (mine.length !== 1 || mine[0].store_id !== store) return [];
    if (!(await scopeOk(bid, "gmv_max")).ok) return [];
    const list = await tiktokCampaigns(bid, decryptToken(conn.access_token_enc), adv);
    if (!list?.length) return [];
    const known = new Set(
      (await db
        .prepare(
          `SELECT DISTINCT campaign_id FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND campaign_id = ANY(?::text[])`
        )
        .all<{ campaign_id: string }>(bid, adv, list.map((c) => c.campaign_id))).map((r) => r.campaign_id)
    );
    return list
      .filter((c) => !known.has(c.campaign_id) && c.operation_status !== "DELETE")
      .map((c) => ({ campaign_id: c.campaign_id, campaign_name: c.campaign_name || c.campaign_id, operation_status: c.operation_status, promotion_type: c.type }));
  } catch {
    return [];
  }
}

/** Drop the cached TikTok campaign list of an account (after a write). */
export async function dropCampaignCache(bid: number, adv: string) {
  await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, `${adv}:campaigns`).catch(() => null);
}

/** Demo balance: about 2–6 days of the account's own spend (BRD-REVIEW / demo brands only). */
export const demoBalance = (adv: string, avg7: number) => {
  let h = 0;
  for (const ch of adv) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return Math.round(avg7 * (0.6 + (h % 55) / 10) * 100) / 100;
};

export type Link = { advertiser_id: string; advertiser_name: string; store_id: string; store_name: string; currency: string };
type Conn = { demo: boolean; access_token_enc: string | null } | undefined;

/** Accounts: the ticked links (real), or the accounts of the demo rows. */
export async function brandLinks(bid: number, demo: boolean): Promise<Link[]> {
  return demo
    ? db
        .prepare(
          `SELECT DISTINCT advertiser_id, 'Akaun Demo ' || right(advertiser_id, 3) AS advertiser_name, store_id,
                  'Kedai Demo' AS store_name, 'MYR' AS currency
             FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND demo`
        )
        .all<Link>(bid)
    : db
        .prepare(
          `SELECT advertiser_id, COALESCE(advertiser_name, advertiser_id) AS advertiser_name, store_id,
                  COALESCE(store_name, store_id) AS store_name, COALESCE(currency, 'MYR') AS currency
             FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND store_id <> '' ORDER BY advertiser_name`
        )
        .all<Link>(bid);
}

/** Balance, days of spend left and exclusive authorisation per account. */
async function buildAccounts(bid: number, conn: Conn, links: Link[], spend7ByAdv: Map<string, number>, quick = false): Promise<GmvAccount[]> {
  const demo = !!conn?.demo;
  const rates = await rateMap(bid);
  const info = !demo && conn?.access_token_enc
    ? await accountInfo(bid, decryptToken(conn.access_token_enc), links, quick)
    : new Map<string, { balance: number | null; exclusive: GmvAccount["exclusive"]; error: string | null; fetched_at: string }>();
  return links.map((l) => {
    const per = l.currency === HOME_CURRENCY ? 1 : rates.get(l.currency) ?? null;
    const avg7 = (spend7ByAdv.get(l.advertiser_id) ?? 0) / 7;
    const i = info.get(l.advertiser_id);
    const balance = demo ? demoBalance(l.advertiser_id, avg7) : i?.balance ?? null;
    const balanceRm = balance == null ? null : per ? balance / per : null;
    const exclusive = demo ? { advertiser_id: l.advertiser_id, advertiser_name: l.advertiser_name, status: "STATUS_ENABLE" } : i?.exclusive ?? null;
    const zeroSpending = !demo && balance === 0 && avg7 > 0;
    return {
      advertiser_id: l.advertiser_id, advertiser_name: l.advertiser_name, store_id: l.store_id, store_name: l.store_name,
      currency: l.currency, per_myr: per, balance, balance_rm: balanceRm, avg7_rm: avg7,
      days_left: balanceRm != null && avg7 > 0 && !zeroSpending ? balanceRm / avg7 : null,
      balance_note: zeroSpending ? "zero_spending" : null,
      exclusive, exclusive_self: exclusive ? exclusive.advertiser_id === l.advertiser_id : null,
      info_error: demo ? null : i?.error ?? null, fetched_at: demo ? null : i?.fetched_at ?? null,
    };
  });
}

/** Accounts only (balance chip on LIVE Sekarang): no campaign list, no TikTok campaign reads. */
export async function loadGmvAccounts(bid: number): Promise<{ demo: boolean; accounts: GmvAccount[] }> {
  const today = mytToday();
  const conn: Conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn) return { demo: false, accounts: [] };
  const links = await brandLinks(bid, !!conn.demo);
  if (!links.length) return { demo: !!conn.demo, accounts: [] };
  const spend = await db
    .prepare(
      `SELECT advertiser_id, SUM(cost)::float8 AS cost FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date - 7 AND stat_date < ?::date GROUP BY 1`
    )
    .all<{ advertiser_id: string; cost: number }>(bid, !!conn.demo, today, today);
  const spend7 = new Map(spend.map((s) => [s.advertiser_id, Number(s.cost) || 0]));
  return { demo: !!conn.demo, accounts: await buildAccounts(bid, conn, links, spend7) };
}

/** quick: database + last cached TikTok reads only (instant first paint); the page then loads the full payload. */
export async function loadGmvControl(bid: number, opts: { quick?: boolean } = {}): Promise<GmvPayload> {
  const quick = !!opts.quick;
  const today = mytToday();
  const yday = addDays(today, -1);
  const from7 = addDays(today, -6);
  const conn: Conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  const demo = !!conn?.demo;
  const gate = await writeGate(bid, "gmv_max");
  const scope = demo ? { ok: true, code: null, message: null } : conn?.access_token_enc ? await scopeOk(bid, "gmv_max") : { ok: false, code: null, message: null };
  const links = await brandLinks(bid, demo);

  // Campaign rows (RM) of the last 30 days: latest settings + per-day metrics.
  const rows = await db
    .prepare(
      `SELECT advertiser_id, store_id, campaign_id, campaign_name, promotion_type, operation_status, bid_type,
              roas_bid::float8 AS roas_bid, target_roi_budget::float8 AS trb, max_delivery_budget::float8 AS mdb,
              (raw->>'target_roi_budget')::float8 AS trb_raw, (raw->>'max_delivery_budget')::float8 AS mdb_raw,
              tt_account_name, COALESCE(currency, 'MYR') AS currency, to_char(stat_date, 'YYYY-MM-DD') AS d,
              cost::float8 AS cost, gross_revenue::float8 AS gmv, COALESCE(orders, 0)::float8 AS orders
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date - 23
        ORDER BY campaign_id, stat_date DESC`
    )
    .all<any>(bid, demo, from7);

  const byCamp = new Map<string, GmvCampaign>();
  const spend7ByAdv = new Map<string, number>();
  /** Spend (RM) per campaign per day in the 7-day window — for the LIVE-session rule. */
  const costByDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    let c = byCamp.get(r.campaign_id);
    if (!c) {
      const noBid = r.bid_type === "NO_BID";
      const budgetRm = noBid ? r.mdb : r.trb;
      const raw = noBid ? r.mdb_raw : r.trb_raw;
      c = {
        advertiser_id: r.advertiser_id, store_id: r.store_id, campaign_id: r.campaign_id, name: r.campaign_name ?? r.campaign_id,
        type: r.promotion_type === "PRODUCT" ? "PRODUCT" : "LIVE", status: r.operation_status ?? "UNKNOWN", secondary_status: null,
        bid_type: r.bid_type, roas_bid: r.roas_bid, budget: raw ?? budgetRm ?? null, budget_rm: budgetRm ?? null, currency: r.currency,
        tt_account_name: r.tt_account_name, last_seen: r.d,
        today: metric(0, 0), yesterday: metric(0, 0), d7: metric(0, 0),
        last_change: null, modify_time: null, roi_changes_today: 0, from_tiktok: false, orders_today: 0, orders_d7: 0, protection: null,
      };
      byCamp.set(r.campaign_id, c);
    }
    const cost = Number(r.cost) || 0, gmv = Number(r.gmv) || 0;
    if (r.d === today) { c.today = metric(c.today.spend + cost, c.today.gmv + gmv); c.orders_today += Number(r.orders) || 0; }
    if (r.d === yday) c.yesterday = metric(c.yesterday.spend + cost, c.yesterday.gmv + gmv);
    if (r.d >= from7) {
      const m = costByDay.get(r.campaign_id) ?? new Map<string, number>();
      m.set(r.d, (m.get(r.d) ?? 0) + cost);
      costByDay.set(r.campaign_id, m);
      c.d7 = metric(c.d7.spend + cost, c.d7.gmv + gmv);
      c.orders_d7 += Number(r.orders) || 0;
      // Days of spend left: the 7 whole days before today.
    }
    if (r.d < today && r.d >= addDays(today, -7)) spend7ByAdv.set(r.advertiser_id, (spend7ByAdv.get(r.advertiser_id) ?? 0) + cost);
  }

  // Fresh status / names from TikTok when the token may read GMV Max campaigns.
  const token = !demo && conn?.access_token_enc && scope.ok ? decryptToken(conn.access_token_enc) : null;
  if (token) {
    // Read every account's list first (in parallel), then merge in link order as before.
    const lists = new Map<string, TtCampaign[] | null>();
    const advs = [...new Set(links.map((l) => l.advertiser_id))]; // an account linked to two shops is read once
    await eachLimit(advs, ACCOUNT_PAR, async (adv) => { lists.set(adv, await tiktokCampaigns(bid, token, adv, quick)); });
    for (const l of links) {
      const list = lists.get(l.advertiser_id) ?? null;
      if (!list) continue;
      for (const t of list) {
        if (t.operation_status === "DELETE") { byCamp.delete(t.campaign_id); continue; }
        const c = byCamp.get(t.campaign_id);
        if (c) {
          c.status = t.operation_status || c.status; c.name = t.campaign_name || c.name;
          c.secondary_status = t.secondary_status; c.modify_time = t.modify_time; c.from_tiktok = true;
        } else {
          byCamp.set(t.campaign_id, {
            advertiser_id: l.advertiser_id, store_id: l.store_id, campaign_id: t.campaign_id, name: t.campaign_name, type: t.type,
            status: t.operation_status, secondary_status: t.secondary_status, bid_type: null, roas_bid: null, budget: null,
            budget_rm: null, currency: l.currency, tt_account_name: null, last_seen: today,
            today: metric(0, 0), yesterday: metric(0, 0), d7: metric(0, 0), last_change: null, modify_time: t.modify_time,
            roi_changes_today: 0, from_tiktok: true, orders_today: 0, orders_d7: 0, protection: null,
          });
        }
      }
    }
  }

  // A campaign the sync hasn't read yet (created / edited minutes ago): budget and ROAS target from
  // TikTok's own read-back after our last live write, instead of "—".
  if ([...byCamp.values()].some((c) => c.budget == null || c.roas_bid == null)) {
    const back = await db
      .prepare(
        `SELECT DISTINCT ON (cid) cid, (verified->>'budget')::float8 AS budget, (verified->>'roas_bid')::float8 AS roas_bid
           FROM (SELECT COALESCE(NULLIF(object_id, 'new'), verified->>'campaign_id') AS cid, verified, at
                   FROM ads_write_audit
                  WHERE brand_user_id = ? AND platform = 'gmv_max' AND object_type = 'campaign' AND mode = 'live' AND status = 'ok'
                    AND at > now() - interval '3 days' AND verified->>'budget' IS NOT NULL) x
          WHERE cid IS NOT NULL
          ORDER BY cid, at DESC`
      )
      .all<{ cid: string; budget: number | null; roas_bid: number | null }>(bid)
      .catch(() => []);
    for (const r of back) {
      const c = byCamp.get(r.cid);
      if (!c) continue;
      if (c.budget == null && r.budget != null) { c.budget = r.budget; if (c.currency === "MYR") c.budget_rm = r.budget; }
      if (c.roas_bid == null && r.roas_bid != null) c.roas_bid = r.roas_bid;
    }
  }

  // Promotion days: the synced roas_bid is TikTok's adjusted target on a promotion day. Show the base one
  // (lib/campInfo.ts, any entry up to a week old) and keep today's adjusted one beside it.
  if (!demo) {
    const custom = [...byCamp.values()].filter((c) => c.bid_type !== "NO_BID");
    const infos = await getInfos(bid, custom, 7 * 24 * 60).catch(() => new Map());
    for (const c of custom) {
      const sp = splitTarget(c.roas_bid, infos.get(c.campaign_id));
      c.roas_bid = sp.target;
      c.promo_roas = c.last_seen === today ? sp.promo : null;
    }
  }

  // Our own last change per campaign + ROI changes today (this mode).
  const audits = await db
    .prepare(
      `SELECT DISTINCT ON (object_id) object_id, action, actor_name, mode,
              to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
         FROM ads_write_audit WHERE brand_user_id = ? AND platform = 'gmv_max' AND status IN ('ok', 'dry_run')
        ORDER BY object_id, at DESC`
    )
    .all<{ object_id: string; action: string; actor_name: string; mode: string; at: string }>(bid);
  for (const a of audits) {
    const c = byCamp.get(a.object_id);
    if (c) c.last_change = { at: a.at, action: a.action, who: a.actor_name, mode: a.mode };
  }
  // ROI protection today (account time zone) from our audit log.
  const prot = await protectionDays(bid, null);
  for (const c of byCamp.values()) {
    const d = prot.days.get(c.campaign_id);
    c.roi_changes_today = d?.counts.changes ?? 0;
    c.protection = {
      ...protectionStatus({
        type: c.type, bidType: c.bid_type, status: c.status, roasBid: c.roas_bid,
        counts: d?.counts ?? NO_COUNTS, lastRoiChange: d?.lastRoiChange ?? null, calmUntil: d?.calmUntil ?? null,
        rehearsal: prot.rehearsal, tz: d?.tz ?? prot.tzOf(c.advertiser_id),
        today: { cost: c.today.spend, gmv: c.today.gmv, orders: c.orders_today },
      }),
      external: d?.external ?? 0,
    };
  }

  // Learning phase (72 h after a create / ROI / budget change). TikTok's automatic promotion-day
  // budget raise is not an edit, so it does not start one.
  const learn = await db
    .prepare(
      `SELECT cid, to_char((MAX(at) + interval '72 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS until
         FROM (
           SELECT COALESCE(campaign_id, object_id) AS cid, at FROM ads_tt_changelog
            WHERE brand_user_id = ? AND at > now() - interval '72 hours' AND kind IN ('create', 'roi', 'budget')
              AND COALESCE(source, '') NOT ILIKE 'promotion day%'
           UNION ALL
           SELECT object_id, at FROM ads_write_audit
            WHERE brand_user_id = ? AND platform = 'gmv_max' AND at > now() - interval '72 hours'
              AND action IN ('create', 'budget_roi')
              AND ((status = 'ok' AND mode = 'live') OR (? AND status = 'dry_run'))
         ) x
        WHERE cid IS NOT NULL GROUP BY cid`
    )
    .all<{ cid: string; until: string }>(bid, bid, demo)
    .catch(() => [] as { cid: string; until: string }[]);
  for (const l of learn) {
    const c = byCamp.get(l.cid);
    if (c) c.learn_until = l.until;
  }
  const noRate = await db
    .prepare(
      `SELECT DISTINCT currency FROM tiktok_ads_links
        WHERE brand_user_id = ? AND link_status = 'no_rate' AND currency IS NOT NULL ORDER BY currency`
    )
    .all<{ currency: string }>(bid);

  const accounts = await buildAccounts(bid, conn, links, spend7ByAdv, quick);

  // LIVE campaigns: their LIVE days (Seller Center lives of the account + GMV Max rooms of the
  // campaign) and the session on air now. Matching by account = username or nickname, as elsewhere.
  const liveCamps = [...byCamp.values()].filter((c) => c.type === "LIVE");
  if (liveCamps.length) {
    const acc = (s: string | null | undefined) => (s || "").replace(/^@/, "").trim().toLowerCase();
    const shop = await db
      .prepare(
        `SELECT lower(COALESCE(creator_username, '')) AS u, lower(COALESCE(creator_nickname, '')) AS n,
                to_char(stat_date, 'YYYY-MM-DD') AS d,
                (ended_at IS NULL AND synced_at > now() - interval '45 minutes') AS on_air,
                to_char((started_at AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since
           FROM tiktok_shop_lives
          WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date`
      )
      .all<{ u: string; n: string; d: string; on_air: boolean; since: string | null }>(bid, demo, from7)
      .catch(() => []);
    const rooms = await db
      .prepare(
        `SELECT campaign_id, lower(ltrim(COALESCE(tt_account_name, ''), '@')) AS acc,
                to_char(launched_at, 'YYYY-MM-DD') AS d, COALESCE(cost, 0)::float8 AS cost,
                (live_status = 'ONGOING' AND synced_at > now() - interval '45 minutes') AS on_air,
                to_char((launched_at AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since
           FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND demo = ? AND launched_at >= ?::date`
      )
      .all<{ campaign_id: string; acc: string; d: string; cost: number; on_air: boolean; since: string | null }>(bid, demo, from7)
      .catch(() => []);
    const now = Date.now();
    for (const c of liveCamps) {
      const a = acc(c.tt_account_name);
      const days = new Set<string>();
      const mine = rooms.filter((r) => r.campaign_id === c.campaign_id);
      for (const r of mine) days.add(r.d);
      const live = mine.filter((r) => r.on_air && r.since).sort((x, y) => (x.since! < y.since! ? -1 : 1));
      let onAir: { since: string; mins: number; spend: number } | null = live.length
        ? { since: live[0].since!, mins: 0, spend: live.reduce((t, r) => t + (Number(r.cost) || 0), 0) }
        : null;
      if (a) {
        for (const s of shop) {
          if (s.u !== a && s.n !== a) continue;
          days.add(s.d);
          // On air in Seller Center but no ad room yet → this session's ad spend is 0.
          if (s.on_air && s.since && !onAir) onAir = { since: s.since, mins: 0, spend: 0 };
        }
      }
      if (onAir) onAir.mins = Math.max(0, Math.floor((now - Date.parse(onAir.since)) / 60_000));
      const byDay = costByDay.get(c.campaign_id);
      let spendLive = 0;
      for (const d of days) if (d >= from7 && d <= today) spendLive += byDay?.get(d) ?? 0;
      c.live_rule = { on_air: onAir, days7: [...days].filter((d) => d >= from7 && d <= today).length, spend_live_days: Math.round(spendLive * 100) / 100 };
    }
  }

  const order = (c: GmvCampaign) => (c.status === "ENABLE" ? 0 : 1);
  const campaigns = [...byCamp.values()]
    .filter((c) => links.some((l) => l.advertiser_id === c.advertiser_id))
    .sort((a, b) => b.d7.spend - a.d7.spend || order(a) - order(b) || a.name.localeCompare(b.name));
  return {
    demo, mode: adsWriteModeFor(bid), gate, scope: { ok: scope.ok, code: scope.code, message: scope.message }, accounts, campaigns, today,
    no_rate: demo ? [] : noRate.map((r) => r.currency),
    ...(quick && !demo ? { partial: true } : {}),
  };
}

