import db from "@/lib/db";
import { addDays } from "@/lib/tiktokAds";

/**
 * Join TikTok Shop LIVE sessions (Seller Center analytics — every LIVE that
 * sold the shop's products, ads or not) with GMV Max LIVE rooms (Marketing
 * API) for "Organik vs Iklan" and "Jurang iklan".
 *
 *  - Match: same LIVE/room id, else same TikTok account + overlapping time.
 *  - No GMV Max spend in the session → Organik. Otherwise organic GMV is an
 *    ESTIMATE: shop LIVE GMV − GMV Max room GMV (floor 0).
 *  - Jurang iklan: hours inside the LIVE with no campaign spend, after the
 *    campaign had spent earlier in the same LIVE (needs hourly rows; skipped
 *    when the hour-level data was not synced for that day).
 *  - Reasons are only stated from API facts: daily budget used up, campaign
 *    DISABLE, or the account has no GMV Max LIVE campaign at all.
 */

export type JoinedLive = {
  live_id: string; date: string; account_type: string; title: string | null;
  started_at: string; ended_at: string | null; creator_username: string | null; creator_nickname: string | null;
  /** When our sync last read this LIVE (MYT wall clock). */
  synced_at: string | null;
  gmv: number; direct_gmv: number; orders: number; sku_orders: number; customers: number; items_sold: number; products_sold: number;
  views: number; viewers: number; pcu: number; avg_view_secs: number; product_impressions: number; product_clicks: number;
  likes: number | null; comments: number | null; shares: number | null; new_followers: number | null;
  ad_cost: number; ad_gmv: number; ad_match: "id" | "akaun+masa" | null; campaign_name: string | null;
  /** GMV Max LIVE views of the matched room(s); 0 = no ad match. */
  ad_views: number;
  /** Daily budget of the matched GMV Max campaign(s) that day (null = no match / no budget). */
  ad_budget: number | null;
  /** Ad account(s) of the matched room(s). */
  ad_account: string | null;
  /** Registered affiliate for this TikTok account (display only). */
  affiliate?: string | null; marketer?: string | null;
  /** "Iklan belum disambung" = no GMV Max data yet, so the LIVE is NOT classified (never a guessed "Organik"). */
  source: "Iklan" | "Organik" | "Iklan belum disambung"; organic_est: number;
  gap_hours: string[]; gap_note: string | null; reasons: string[];
};

/**
 * True when Organik vs Iklan can be told apart: a demo ads connection, or a real
 * GMV Max connection with a selected ad account that has synced at least once
 * (a successful sync, or campaign rows already stored). Without it every LIVE
 * would look "Organik" only because there is no ad data.
 */
export async function adsReady(bid: number): Promise<boolean> {
  return (await adsState(bid)).ready;
}

/**
 * linked = a TikTok Ads (GMV Max) authorisation exists; ready = it has ad data to show
 * (demo, or an ad account + shop picked and synced). Linked but not ready → the brand still
 * runs on TikTok Shop data, with a hint to pick the ad account.
 */
export async function adsState(bid: number): Promise<{ linked: boolean; ready: boolean; picked: boolean; no_rate: string[] }> {
  const r = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM tiktok_ads_connections c WHERE c.brand_user_id = ?) AS linked,
              EXISTS (
         SELECT 1 FROM tiktok_ads_connections c
          WHERE c.brand_user_id = ?
            AND (c.demo OR (
              EXISTS (SELECT 1 FROM tiktok_ads_links l
                       WHERE l.brand_user_id = c.brand_user_id AND l.selected AND l.store_id <> '')
              -- real GMV Max rows, not just a successful sync (one may run before any ad account is picked)
              AND (EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d WHERE d.brand_user_id = c.brand_user_id)
                   OR EXISTS (SELECT 1 FROM tiktok_live_rooms r WHERE r.brand_user_id = c.brand_user_id AND NOT r.demo))))
       ) AS ok,
              -- an ad account + shop is picked and its history synced (it may still have no GMV Max campaign)
              EXISTS (SELECT 1 FROM tiktok_ads_links l
                       WHERE l.brand_user_id = ? AND l.selected AND l.store_id <> ''
                         AND l.link_status = 'linked' AND l.history_done) AS picked,
              -- ad accounts in a currency with no rate set (Profil → Tukaran Mata Wang)
              COALESCE((SELECT array_agg(DISTINCT l.currency ORDER BY l.currency) FROM tiktok_ads_links l
                         WHERE l.brand_user_id = ? AND l.link_status = 'no_rate' AND l.currency IS NOT NULL), '{}') AS no_rate`
    )
    .get<{ linked: boolean; ok: boolean; picked: boolean; no_rate: string[] | null }>(bid, bid, bid, bid);
  return { linked: !!r?.linked, ready: !!r?.ok, picked: !!r?.picked, no_rate: r?.no_rate ?? [] };
}

type Room = {
  room_id: string; campaign_id: string; campaign_name: string | null; acc: string; start: string; end: string;
  cost: number; gmv: number; views: number; advertiser: string | null;
};

const ms = (wall: string) => new Date(`${wall.replace(" ", "T").slice(0, 19)}Z`).getTime();
const hourKey = (t: number) => new Date(t).toISOString().slice(0, 13).replace("T", " ");

export async function joinShopLives(bid: number, from: string, to: string, ready?: boolean): Promise<JoinedLive[]> {
  const sessions = await db
    .prepare(
      `SELECT live_id, to_char(stat_date, 'YYYY-MM-DD') AS date, account_type, title,
              to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_at, to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_at,
              creator_username, creator_nickname,
              to_char(synced_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS synced_at, gmv::float8 AS gmv, direct_gmv::float8 AS direct_gmv, orders, COALESCE(sku_orders, 0)::int AS sku_orders, customers, items_sold, products_sold,
              views::float8 AS views, viewers::float8 AS viewers, pcu, avg_view_secs,
              product_impressions::float8 AS product_impressions, product_clicks::float8 AS product_clicks,
              likes::float8 AS likes, comments::float8 AS comments, shares::float8 AS shares, new_followers::float8 AS new_followers
         FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date
        ORDER BY started_at DESC, live_id`
    )
    .all<Omit<JoinedLive, "ad_cost" | "ad_gmv" | "ad_match" | "campaign_name" | "source" | "organic_est" | "gap_hours" | "gap_note" | "reasons" | "ad_views" | "ad_budget" | "ad_account">>(bid, from, to);
  if (!sessions.length) return [];
  if (!(ready ?? (await adsReady(bid))))
    return sessions.map((s) => ({
      ...s, ad_cost: 0, ad_gmv: 0, ad_match: null, campaign_name: null, ad_views: 0, ad_budget: null, ad_account: null,
      source: "Iklan belum disambung" as const, organic_est: 0, gap_hours: [], gap_note: null, reasons: [],
    }));

  const lo = addDays(from, -1), hi = addDays(to, 2);
  const rooms = await db
    .prepare(
      `SELECT room_id, campaign_id, campaign_name, lower(COALESCE(tt_account_name, '')) AS acc,
              to_char(launched_at, 'YYYY-MM-DD HH24:MI:SS') AS start,
              to_char(COALESCE(ended_at, launched_at + interval '3 hours'), 'YYYY-MM-DD HH24:MI:SS') AS "end",
              cost::float8 AS cost, gross_revenue::float8 AS gmv, live_views::float8 AS views,
              COALESCE(advertiser_name, advertiser_id) AS advertiser
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < ?::date
        -- fixed order: one room id can sit under several campaigns, and byId keeps the last one
        ORDER BY launched_at, id`
    )
    .all<Room>(bid, lo, hi);
  const hourly = await db
    .prepare(
      `SELECT campaign_id, to_char(stat_hour, 'YYYY-MM-DD HH24') AS h, cost::float8 AS cost
         FROM tiktok_live_hourly
        WHERE brand_user_id = ? AND stat_hour >= ?::date AND stat_hour < ?::date AND cost > 0`
    )
    .all<{ campaign_id: string; h: string; cost: number }>(bid, lo, hi);
  const campDays = await db
    .prepare(
      `SELECT campaign_id, to_char(stat_date, 'YYYY-MM-DD') AS d, cost::float8 AS cost, operation_status,
              GREATEST(COALESCE(target_roi_budget, 0), COALESCE(max_delivery_budget, 0))::float8 AS budget
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND stat_date BETWEEN ?::date AND ?::date
          -- only campaigns of the rooms above: budgets / status are looked up for matched rooms only
          AND campaign_id IN (SELECT campaign_id FROM tiktok_live_rooms
                               WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < ?::date)
        ORDER BY campaign_id, stat_date, advertiser_id`
    )
    .all<{ campaign_id: string; d: string; cost: number; operation_status: string | null; budget: number }>(bid, lo, hi, bid, lo, hi);
  const liveAccounts = new Set(
    (await db
      .prepare(
        `SELECT DISTINCT lower(ltrim(tt_account_name, '@')) AS acc FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL`
      )
      .all<{ acc: string }>(bid)).map((r) => r.acc)
  );

  const byId = new Map(rooms.map((r) => [r.room_id, r]));
  // Rooms by normalised account with parsed times: the account+time match below looks only at the
  // LIVE's own account(s) instead of every room (was sessions × rooms — 13M steps on 90 days).
  const byAcc = new Map<string, { r: Room; s: number; e: number; i: number }[]>();
  for (const [i, r] of rooms.entries()) {
    const k = r.acc.replace(/^@/, "").trim();
    if (!k) continue;
    let list = byAcc.get(k);
    if (!list) byAcc.set(k, (list = []));
    list.push({ r, s: ms(r.start), e: ms(r.end), i });
  }
  const spend = new Map<string, number>(); // campaign|hour → cost
  for (const h of hourly) spend.set(`${h.campaign_id}|${h.h}`, (spend.get(`${h.campaign_id}|${h.h}`) ?? 0) + h.cost);
  const campDay = new Map(campDays.map((c) => [`${c.campaign_id}|${c.d}`, c]));

  return sessions.map((s) => {
    const sStart = ms(s.started_at);
    const sEnd = s.ended_at ? ms(s.ended_at) : sStart + 3 * 3600_000;
    // GMV Max names the account by its display name ("Cikgu Alim"), the shop by @username — try both.
    const accs = [s.creator_username, s.creator_nickname].map((a) => (a || "").replace(/^@/, "").trim().toLowerCase()).filter(Boolean);
    const acc = accs[0] ?? "";
    let matched: Room[] = [];
    let how: JoinedLive["ad_match"] = null;
    const idHit = byId.get(s.live_id);
    if (idHit) {
      matched = [idHit];
      how = "id";
    } else if (acc) {
      const hit = new Map<number, Room>(); // keeps the rooms' original order (matched[0] names the campaign)
      for (const a of accs) for (const x of byAcc.get(a) ?? []) if (x.s < sEnd && x.e > sStart) hit.set(x.i, x.r);
      matched = [...hit.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
      if (matched.length) how = "akaun+masa";
    }
    const adCost = matched.reduce((a, r) => a + r.cost, 0);
    const adGmv = matched.reduce((a, r) => a + r.gmv, 0);
    const adViews = matched.reduce((a, r) => a + r.views, 0);
    const budgets = [...new Set(matched.map((r) => r.campaign_id))]
      .map((c) => campDay.get(`${c}|${s.date}`)?.budget ?? 0).filter((b) => b > 0);
    const adAccount = [...new Set(matched.map((r) => r.advertiser).filter(Boolean))].join(", ") || null;
    const source: JoinedLive["source"] = adCost > 0 ? "Iklan" : "Organik";
    const organic = Math.max(0, Math.round((s.gmv - (adCost > 0 ? adGmv : 0)) * 100) / 100);

    const reasons: string[] = [];
    const gap: string[] = [];
    let note: string | null = null;
    if (source === "Iklan") {
      const camps = [...new Set(matched.map((r) => r.campaign_id))];
      // Walk the LIVE hour by hour; a gap hour must overlap the LIVE by ≥ 15 min. Only finished hours count
      // (15 min after the hour ends, so its hourly spend has been pulled): an on-air LIVE's later hours
      // haven't happened yet, and judging them flagged every running LIVE as "ads stopped".
      const judged = Date.now() + 8 * 3600_000 - 15 * 60_000; // Malaysia wall clock, same scale as ms()
      const hours: { k: string; on: boolean }[] = [];
      for (let t = Math.floor(sStart / 3600_000) * 3600_000; t < sEnd; t += 3600_000) {
        if (t + 3600_000 > judged) break;
        const overlap = Math.min(sEnd, t + 3600_000) - Math.max(sStart, t);
        if (overlap < 15 * 60_000) continue;
        const k = hourKey(t);
        hours.push({ k, on: camps.some((c) => (spend.get(`${c}|${k}`) ?? 0) > 0) });
      }
      if (!hours.length) {
        // still in its first hour — nothing to judge yet
      } else if (!hours.some((h) => h.on)) {
        note = "Tiada data spend ikut jam untuk LIVE ini";
      } else {
        const firstOn = hours.findIndex((h) => h.on);
        for (const h of hours.slice(firstOn)) if (!h.on) gap.push(`${h.k.slice(11)}:00`);
      }
      if (gap.length) {
        for (const c of camps) {
          const cd = campDay.get(`${c}|${s.date}`);
          if (!cd) continue;
          if (cd.operation_status === "DISABLE") reasons.push("Kempen dimatikan (DISABLE)");
          if (cd.budget > 0 && cd.cost >= 0.95 * cd.budget)
            reasons.push(`Bajet harian kempen habis (RM${cd.cost.toFixed(2)} / RM${cd.budget.toFixed(2)})`);
        }
      }
    } else if (acc && !accs.some((a) => liveAccounts.has(a))) {
      reasons.push("Akaun ini tiada kempen GMV Max LIVE");
    } else if (acc) {
      reasons.push("Ada kempen GMV Max LIVE, tetapi tiada spend semasa LIVE ini");
    }

    return {
      ...s,
      ad_cost: Math.round(adCost * 100) / 100, ad_gmv: Math.round(adGmv * 100) / 100, ad_match: how,
      campaign_name: matched[0]?.campaign_name ?? null, source, organic_est: organic,
      ad_views: Math.round(adViews), ad_budget: budgets.length ? Math.round(budgets.reduce((a, b) => a + b, 0) * 100) / 100 : null,
      ad_account: adAccount,
      gap_hours: gap, gap_note: note, reasons: [...new Set(reasons)],
    };
  });
}
