import { infoDeniedSet, isInfoDenied, markInfoDenied, markInfoError, putInfo, readInfo } from "@/lib/campInfo";
import { queueRedo } from "@/lib/reconRedo";
import db from "@/lib/db";
import { dbJson } from "@/lib/dbJson";
import { CRE_RATES } from "@/lib/adsRules";
import { recordSyncSample } from "@/lib/syncProgress";
import { demoOnAirCard, demoPersona, demoText, personaRows, type DemoText } from "@/lib/demoPersona";
import { refreshAdAccounts, type AccountsResult } from "@/lib/adsAccounts";
import { HOME_CURRENCY, MONEY, rateMap, recomputeCurrency, toHome, tzOffsetHours } from "@/lib/fx";
import { durationToSeconds } from "@/lib/format";
import { DAILY_PAUSE_CODE, DAILY_PAUSE_MESSAGE, withTtContext, type TtLane } from "@/lib/ttLimit";
import { getSetting, setSetting } from "@/lib/settings";
import { snapBoosts } from "@/lib/liveSheet";
import { atLeast, currentLevel } from "@/lib/dbHealth";
import { recordSync } from "@/lib/syncHealth";
import { backfillGate } from "@/lib/backfill";
import { markBrandMonthsDirty, markCreativeMonthsDirty } from "@/lib/creativeMonthly";
import {
  TikTokError, VIDEO_IDENTITY_TYPES, addDays, decryptToken, getGmvMaxIdentities, getGmvMaxVideosPage, identityRef, integratedAll,
  listGmvMaxStores, nowMYT, num, parseWall, reportAll, tiktokConfigured, ts, ttFetch, windows, ymd,
} from "@/lib/tiktokAds";

/**
 * Brand v2 sync — every Brand tab reads ONLY the tables written here, and
 * every column comes straight from a documented TikTok Marketing API v1.3
 * field (GMV Max report + BASIC integrated report for TTAM). Nothing here
 * reads the marketer/manual tables.
 *
 * Real accounts, per run (cron every ~10 min):
 *   fast  — LIVE + PRODUCT campaign/day (yesterday..today), rooms of active
 *           LIVE campaigns, LIVE campaign/hour for today;
 *   deep  — (hourly) product/day, creative/day, creative status snapshot, TTAM;
 *   posts — (daily, time left) GMV Max authorized posts per ad account × store
 *           (identity/get + video/get) for the Creator tab's "Beg Kuning";
 *   week  — (daily) re-pull day-7..day-1 so late attribution settles;
 *   history — first connection back-fills 90 days (hourly: last 30) in
 *           7-day chunks, one chunk per run, resumable via history_cursor.
 */

type Row = Record<string, unknown>;
type Col = [string, string];

/* ── Bulk upsert (one statement per 500 rows) ─────────────────────── */

export async function bulkUpsert(
  table: string, key: string[], cols: Col[], bid: number, demo: boolean, rows: Row[],
  onConflict: "update" | "nothing" | "keepmax" = "update",
  alwaysWrite?: string,
  skipEmpty?: string[]
): Promise<number> {
  if (!rows.length) return 0;
  // Postgres refuses to update the same row twice in one statement.
  const uniq = new Map<string, Row>();
  for (const r of rows) uniq.set(key.map((k) => String(r[k] ?? "")).join("\u0001"), r);
  const list = [...uniq.values()];
  const names = cols.map((c) => c[0]);
  // keepmax (a window that saw only part of the row's period, e.g. a LIVE room that started before
  // it): additive numbers never go down — each keeps the larger of stored / new; roi follows cost.
  const numeric = new Set(cols.filter(([, t]) => t === "numeric" || t === "int").map(([n]) => n));
  const setCols = names.filter((n) => !key.includes(n));
  const upd = setCols.map((n) =>
    onConflict !== "keepmax" || !numeric.has(n) ? `${n} = EXCLUDED.${n}`
      : n === "roi" && numeric.has("cost")
        ? `roi = CASE WHEN EXCLUDED.cost > ${table}.cost THEN EXCLUDED.roi ELSE ${table}.roi END`
        : `${n} = GREATEST(${table}.${n}, EXCLUDED.${n})`);
  const action = onConflict === "nothing"
    ? "DO NOTHING"
    : `DO UPDATE SET ${[...upd, "demo = EXCLUDED.demo", "synced_at = now()"].join(", ")}`;
  // Skip rows the UPDATE above would leave exactly as stored: no write, no row lock, no WAL.
  // (ON CONFLICT … DO UPDATE still locks — and so dirties — every conflicting row; re-pulling
  // unchanged history that way was the database's largest writer.) `alwaysWrite` (SQL over x)
  // keeps the rows whose synced_at readers rely on, e.g. LIVEs still on air. Same expressions as
  // the UPDATE, so a skipped row is one the UPDATE could not have changed (bar synced_at).
  const after = (n: string) =>
    onConflict !== "keepmax" || !numeric.has(n) ? `x.${n}`
      : n === "roi" && numeric.has("cost") ? `CASE WHEN x.cost > o.cost THEN x.roi ELSE o.roi END`
        : `GREATEST(o.${n}, x.${n})`;
  const skipSame = alwaysWrite !== undefined && onConflict !== "nothing";
  const same = skipSame
    ? `WHERE ((${alwaysWrite}) OR NOT EXISTS (
         SELECT 1 FROM ${table} o
          WHERE o.brand_user_id = ? ${key.map((k) => `AND o.${k} = x.${k}`).join(" ")}
            AND (o.demo, ${setCols.map((n) => `o.${n}`).join(", ")})
                IS NOT DISTINCT FROM (?::boolean, ${setCols.map(after).join(", ")})))`
    : "";
  // `skipEmpty` (real syncs only): a row whose listed numbers are all 0 / null is not stored — unless a row
  // with its key already is, so a row that was non-zero and comes back all-zero (a refund, a TikTok
  // correction) is still updated to zero and never left stale. Readers treat "no row" as 0.
  const empty = skipEmpty?.length && !demo
    ? `NOT (${skipEmpty.map((n) => `COALESCE(x.${n}, 0) = 0`).join(" AND ")})
         OR EXISTS (SELECT 1 FROM ${table} e WHERE e.brand_user_id = ? ${key.map((k) => `AND e.${k} = x.${k}`).join(" ")})`
    : "";
  const where = same && empty ? `${same} AND (${empty})` : same || (empty ? `WHERE ${empty}` : "");
  const sql = `INSERT INTO ${table} (brand_user_id, demo, synced_at, ${names.join(", ")})
    SELECT ?, ?, now(), ${names.map((n) => `x.${n}`).join(", ")}
      FROM jsonb_to_recordset((?::text)::jsonb) AS x(${cols.map(([n, t]) => `${n} ${t}`).join(", ")})
    ${where}
    ON CONFLICT (brand_user_id, ${key.join(", ")}) ${action}`;
  for (let i = 0; i < list.length; i += 500) {
    const chunk = dbJson(list.slice(i, i + 500));
    await db.prepare(sql).run(...[bid, demo, chunk, ...(skipSame ? [bid, demo] : []), ...(empty ? [bid] : [])]);
  }
  return list.length;
}

const T = {
  rooms: {
    table: "tiktok_live_rooms", key: ["advertiser_id", "campaign_id", "room_id"],
    cols: [["advertiser_id", "text"], ["advertiser_name", "text"], ["store_id", "text"], ["campaign_id", "text"],
      ["campaign_name", "text"], ["room_id", "text"], ["tt_account_name", "text"], ["live_name", "text"],
      ["live_status", "text"], ["launched_at", "timestamp"], ["ended_at", "timestamp"], ["duration", "text"],
      ["live_views", "numeric"], ["cost", "numeric"], ["gross_revenue", "numeric"], ["roi", "numeric"], ["orders", "int"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  camp: {
    table: "tiktok_gmv_campaign_daily", key: ["advertiser_id", "campaign_id", "stat_date"],
    cols: [["advertiser_id", "text"], ["store_id", "text"], ["promotion_type", "text"], ["campaign_id", "text"],
      ["stat_date", "date"], ["campaign_name", "text"], ["operation_status", "text"], ["tt_account_name", "text"],
      ["bid_type", "text"], ["roas_bid", "numeric"], ["target_roi_budget", "numeric"], ["max_delivery_budget", "numeric"],
      ["cost", "numeric"], ["net_cost", "numeric"], ["orders", "int"], ["gross_revenue", "numeric"], ["roi", "numeric"],
      ["live_views", "numeric"], ["schedule_start_time", "timestamp"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  prod: {
    table: "tiktok_gmv_product_daily", key: ["advertiser_id", "campaign_id", "item_group_id", "stat_date"],
    cols: [["advertiser_id", "text"], ["store_id", "text"], ["campaign_id", "text"], ["item_group_id", "text"],
      ["stat_date", "date"], ["product_name", "text"], ["product_image_url", "text"], ["product_status", "text"],
      ["cost", "numeric"], ["orders", "int"], ["gross_revenue", "numeric"], ["roi", "numeric"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  cre: {
    table: "tiktok_gmv_creative_daily", key: ["advertiser_id", "campaign_id", "item_group_id", "item_id", "stat_date"],
    cols: [["advertiser_id", "text"], ["store_id", "text"], ["campaign_id", "text"], ["item_group_id", "text"],
      ["item_id", "text"], ["stat_date", "date"], ["cost", "numeric"], ["orders", "int"], ["gross_revenue", "numeric"],
      ["roi", "numeric"], ["product_impressions", "numeric"], ["product_clicks", "numeric"],
      ...CRE_RATES.map((k): Col => [k, "numeric"]), ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  attr: {
    table: "tiktok_gmv_creatives", key: ["advertiser_id", "campaign_id", "item_group_id", "item_id"],
    cols: [["advertiser_id", "text"], ["campaign_id", "text"], ["item_group_id", "text"], ["item_id", "text"],
      ["title", "text"], ["tt_account_name", "text"], ["authorization_type", "text"], ["shop_content_type", "text"],
      ["delivery_status", "text"], ["last_seen_date", "date"]] as Col[],
  },
  /** Daily snapshot of creative_delivery_status (the API only gives the CURRENT status). */
  stat: {
    table: "tiktok_gmv_creative_status_daily", key: ["advertiser_id", "campaign_id", "item_group_id", "item_id", "snap_date"],
    cols: [["advertiser_id", "text"], ["campaign_id", "text"], ["item_group_id", "text"], ["item_id", "text"],
      ["snap_date", "date"], ["delivery_status", "text"]] as Col[],
  },
  /** GMV Max authorized posts (video/get), current state per item. */
  posts: {
    table: "tiktok_gmv_posts", key: ["advertiser_id", "store_id", "item_id"],
    cols: [["advertiser_id", "text"], ["store_id", "text"], ["item_id", "text"], ["identity_id", "text"],
      ["identity_type", "text"], ["user_name", "text"], ["display_name", "text"], ["spu_count", "int"], ["text", "text"],
      ["first_seen", "date"], ["last_seen", "date"]] as Col[],
  },
  /** "Beg Kuning" daily counts per ad account × store (+ status / TikTok's error). */
  pday: {
    table: "tiktok_gmv_post_daily", key: ["advertiser_id", "store_id", "snap_date"],
    cols: [["advertiser_id", "text"], ["store_id", "text"], ["snap_date", "date"], ["status", "text"], ["error", "text"],
      ["posts", "int"], ["posts_with_links", "int"], ["creators", "int"], ["mass_auth_creators", "int"],
      ["identities", "int"], ["product_identities", "int"]] as Col[],
  },
  hour: {
    table: "tiktok_live_hourly", key: ["advertiser_id", "campaign_id", "stat_hour"],
    cols: [["advertiser_id", "text"], ["campaign_id", "text"], ["stat_hour", "timestamp"], ["cost", "numeric"],
      ["gross_revenue", "numeric"], ["orders", "int"], ["live_views", "numeric"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  ghour: {
    table: "tiktok_gmv_hourly", key: ["advertiser_id", "campaign_id", "item_group_id", "stat_hour"],
    cols: [["advertiser_id", "text"], ["campaign_id", "text"], ["item_group_id", "text"], ["stat_hour", "timestamp"],
      ["cost", "numeric"], ["orders", "int"], ["gross_revenue", "numeric"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
  ttam: {
    table: "tiktok_ttam_daily", key: ["advertiser_id", "stat_date"],
    cols: [["advertiser_id", "text"], ["stat_date", "date"], ["spend", "numeric"],
      ["shop_gross_revenue", "numeric"], ["shop_purchases", "numeric"], ["currency", "text"], ["raw", "jsonb"]] as Col[],
  },
};
type TKey = keyof typeof T;
/**
 * Tables whose unchanged rows are skipped on re-pull (see bulkUpsert), with the rows that are
 * still always written because something reads their synced_at:
 *  - rooms: a LIVE still on air (every "on air now" read is ONGOING + synced in the last 45 min);
 *  - camp:  today and yesterday (late attribution still moves them; "data at HH:MM" labels);
 *  - cre, prod: nothing reads their synced_at (rule freshness has its own markers, tiktok_rule_fresh).
 * Not here on purpose: attr (tiktok_gmv_creatives) and pday — their synced_at schedules the
 * next TikTok check ("checked today" / "fresh"), so they must keep moving.
 */
const SKIP_SAME: Partial<Record<TKey, string>> = {
  rooms: "x.live_status = 'ONGOING' OR x.ended_at IS NULL",
  camp: "x.stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1",
  cre: "false",
  prod: "false",
};
/**
 * Rows not stored when every listed number is 0 / null (data diet step 2, 22-12-2026): TikTok returns
 * creatives that did not deliver as all-zero rows (61% of 120's creative rows); every reader sums, and
 * "no row" already means 0. A stored row is still updated (refund / correction to zero). Demo untouched.
 */
const SKIP_EMPTY: Partial<Record<TKey, string[]>> = {
  cre: ["cost", "orders", "gross_revenue", "roi", "product_impressions", "product_clicks", ...CRE_RATES],
};
export const put = async (t: TKey, bid: number, demo: boolean, rows: Row[], mode: "update" | "nothing" | "keepmax" = "update") => {
  const r = await bulkUpsert(T[t].table, T[t].key, T[t].cols, bid, demo,
    MONEY[T[t].table] ? rows.map((r) => (r.currency ? r : { ...r, currency: HOME_CURRENCY, raw: null })) : rows, mode,
    SKIP_SAME[t], SKIP_EMPTY[t]);
  // Creative rows of a closed month changed: its monthly roll-up must be redone (lib/creativeMonthly.ts).
  if (t === "cre" && rows.length) await markCreativeMonthsDirty(bid, demo, rows.map((x) => String(x.stat_date ?? "")));
  return r;
};
/** Campaign totals since yesterday (RM), read before and after a full sync's pull (see meaningfulChange). */
export type ChangeTotals = { rows: number; cost: number; cost_today: number; gross: number; orders: number };
async function changeTotals(bid: number, yest: string, today: string): Promise<ChangeTotals | null> {
  const r = await db
    .prepare(`SELECT COUNT(*)::int AS rows, COALESCE(SUM(cost), 0)::float8 AS cost,
                      COALESCE(SUM(cost) FILTER (WHERE stat_date = ?::date), 0)::float8 AS cost_today,
                      COALESCE(SUM(gross_revenue), 0)::float8 AS gross, COALESCE(SUM(orders), 0)::int AS orders
                 FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND NOT demo AND stat_date >= ?::date`)
    .get<ChangeTotals>(today, bid, yest)
    .catch(() => null);
  return r ? { rows: Number(r.rows), cost: Number(r.cost), cost_today: Number(r.cost_today), gross: Number(r.gross), orders: Number(r.orders) } : null;
}
/** Spend that moves less than this is drift, not news: RM25, or 5% of today's spend when that is larger. */
export const CHANGE_COST_MIN_RM = 25;
export const CHANGE_COST_SHARE = 0.05;
/**
 * Does a sync's before → after count as a change (15-min cadence for the next 30 min)? Yes when a campaign
 * row appeared, orders or gross moved, or spend moved by at least max(RM25, 5% of today's spend). Spend alone
 * creeping by a few ringgit (every enabled campaign does, all day) no longer keeps a brand on the fast lane;
 * a brand with a LIVE on air is fast anyway (the dispatcher's on-air rule).
 */
export function meaningfulChange(a: ChangeTotals, b: ChangeTotals): boolean {
  if (a.rows !== b.rows || a.orders !== b.orders) return true;
  if (Math.abs(b.gross - a.gross) >= 0.005) return true;
  return Math.abs(b.cost - a.cost) >= Math.max(CHANGE_COST_MIN_RM, CHANGE_COST_SHARE * Math.max(a.cost_today, b.cost_today));
}

/** Real sync: rows of ONE ad account, converted to RM when it bills in another currency. */
const putFx = async (c: SyncCtx, t: TKey, adv: string, rows: Row[], mode: "update" | "nothing" | "keepmax" = "update") => {
  if (c.dry) { c.dry[t] = (c.dry[t] ?? 0) + rows.length; return rows.length; }
  return put(t, c.bid, false, toHome(rows, MONEY[T[t].table] ?? [], c.fx.get(adv)), mode);
};

/* ── Real sync ─────────────────────────────────────────────────────── */

type Link = { advertiser_id: string; advertiser_name: string | null; store_id: string; currency?: string | null; timezone?: string | null };
type SyncCtx = {
  bid: number; token: string; deadline: number; errors: string[]; rooms: number;
  /** TikTok error codes seen this run (sync health: token / scope / rate). */
  codes: number[];
  /** A call was refused for rate (TikTok's answer or our shared budget): this run's windows are incomplete. */
  limited: boolean;
  /** The daily guard paused this lane (lib/ttLimit DailyPaused): not an error, the brand waits for 08:00 MYT. */
  paused?: boolean;
  /** Ad accounts billing in another currency → the brand's fixed rate (1 MYR = per_myr). */
  fx: Map<string, { currency: string; per_myr: number }>;
  /** Ad account → its UTC offset (report hours are in the account's own timezone). */
  tz: Map<string, number>;
  /** A history / gap window's campaign step failed (any error, not only rate): its cursor must stay. */
  campFail?: boolean;
  /** Dry run (admin gap probe): rows counted per table, nothing written. */
  dry?: Record<string, number>;
  /** Dry run only: the campaign step fails, to prove the cursor stays. */
  failCamp?: boolean;
  /** Time this run spent draining the creative backlog (the history slot caps it over all brands). */
  creDrainMs?: number;
  /** History run: the gap re-pull read something (no creative drain in that slot). */
  gapRan?: boolean;
};

const left = (c: SyncCtx) => c.deadline - Date.now();
const day10 = (v: unknown) => String(v ?? "").slice(0, 10);
const nn = (v: unknown) => (v === undefined || v === null || v === "" ? null : num(v));
/** A TikTok rate (percent): a finite number, else null ("-", "", missing). */
const rateOrNull = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
/** TikTok returns "0" / "-1" when the token can't see the TikTok account. */
const acct = (v: unknown) => {
  const s = String(v ?? "").trim();
  return !s || s === "0" || s === "-1" ? null : s;
};

async function step<X>(c: SyncCtx, label: string, fn: () => Promise<X>): Promise<X | null> {
  try {
    return await fn();
  } catch (e: any) {
    if (isRateErr(e)) c.limited = true;
    if (e?.code === DAILY_PAUSE_CODE) { c.paused = true; return null; }
    if (typeof e?.code === "number" && e.code) c.codes.push(e.code);
    // Message only — never the request URL/headers, which carry the token.
    c.errors.push(`${label}: ${String(e?.message || e).slice(0, 140)}`);
    return null;
  }
}

/** ttFetch turns every rate refusal (TikTok's, or no turn in the shared budget) into code 40100. */
const isRateErr = (e: unknown) => e instanceof TikTokError && (e.code === 40100 || e.code === DAILY_PAUSE_CODE);

const CAMP_METRICS = [
  "campaign_name", "operation_status", "bid_type", "roas_bid", "target_roi_budget", "max_delivery_budget", "schedule_start_time",
  "cost", "net_cost", "orders", "gross_revenue", "roi",
];
/** TikTok's "YYYY-MM-DD HH:MM:SS" (UTC) → the same text, or null. */
const tsOrNull = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim()) ? v.trim() : null);

/** Campaign level per day — attribute metrics are allowed at campaign level. */
async function pullCampaigns(c: SyncCtx, l: Link, type: "LIVE" | "PRODUCT", from: string, to: string): Promise<Row[]> {
  if (c.failCamp) throw new Error("dry run: campaign step made to fail");
  const rows: Row[] = [];
  for (const [s, e] of windows(from, to, 30)) {
    const list = await reportAll(c.token, {
      advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: s, end_date: e,
      dimensions: ["campaign_id", "stat_time_day"],
      metrics: type === "LIVE" ? [...CAMP_METRICS, "tt_account_name", "live_views"] : CAMP_METRICS,
      filtering: { gmv_max_promotion_types: [type] },
    });
    for (const r of list) {
      const m = r.metrics ?? {};
      const cid = String(r.dimensions?.campaign_id ?? m.campaign_id ?? "");
      const date = day10(r.dimensions?.stat_time_day);
      if (!cid || !date) continue;
      rows.push({
        advertiser_id: l.advertiser_id, store_id: l.store_id, promotion_type: type, campaign_id: cid,
        stat_date: date, campaign_name: m.campaign_name ?? null, operation_status: m.operation_status ?? null,
        tt_account_name: type === "LIVE" ? acct(m.tt_account_name) : null, bid_type: m.bid_type ?? null,
        roas_bid: nn(m.roas_bid), target_roi_budget: nn(m.target_roi_budget), max_delivery_budget: nn(m.max_delivery_budget),
        cost: num(m.cost), net_cost: nn(m.net_cost), orders: Math.round(num(m.orders)),
        gross_revenue: num(m.gross_revenue), roi: num(m.roi), live_views: type === "LIVE" ? num(m.live_views) : null,
        schedule_start_time: tsOrNull(m.schedule_start_time),
      });
    }
  }
  await putFx(c, "camp", l.advertiser_id, rows);
  return rows;
}

/**
 * Whether TikTok honours sort_field on the room report. Proven once (a page of spenders in falling
 * order, then zeros), it is kept in settings so every instance trusts it — then an all-zero first page
 * (no room spent in the window yet) also ends the paging.
 */
let roomSort: "unknown" | "on" | "off" = "unknown";
let roomSortRead = 0;
async function loadRoomSort() {
  if (roomSort !== "unknown" || Date.now() - roomSortRead < 300_000) return;
  roomSortRead = Date.now();
  if ((await getSetting("tt_room_sort").catch(() => null)) === "on") roomSort = "on";
}
const isZeroRoom = (r: any) => {
  const m = r?.metrics ?? {};
  return !num(m.cost) && !num(m.gross_revenue) && !num(m.orders) && !num(m.live_views);
};

/**
 * Livestream level for ONE campaign with ONE ID dimension — the only shape in
 * which TikTok returns the attribute metrics (live_name, live_status,
 * live_launched_time, live_duration).
 */
async function pullRooms(
  c: SyncCtx, l: Link, cid: string, info: { name: string | null; acc: string | null },
  from: string, to: string, earlyStop = false
) {
  const query = {
    advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: from, end_date: to,
    dimensions: ["room_id"],
    metrics: ["live_name", "live_status", "live_launched_time", "live_duration", "cost", "gross_revenue", "orders", "roi", "live_views"],
    filtering: { campaign_ids: [cid] },
  };
  let list: any[];
  if (earlyStop) await loadRoomSort();
  if (earlyStop && roomSort !== "off") {
    // TikTok answers EVERY room the campaign ever had (outside the window with zeros): 4,000+ rooms
    // = 5 pages for a big shop, every 2 minutes. Sorted by cost (high → low), the rooms that spent in
    // the window come first; once a page ends on an all-zero row, the next pages hold no spend.
    // Rooms with GMV but no spend in the window may sit past that point: the daily re-pull and the
    // history read every page, so they still land the same day.
    try {
      list = await reportAll(c.token, { ...query, sort_field: "cost", sort_type: "DESC" }, (page) => {
        const sorted = page.every((r, i) => i === 0 || num(r.metrics?.cost) <= num(page[i - 1].metrics?.cost));
        const tail = page.length > 0 && isZeroRoom(page[page.length - 1]);
        // Proof the sort is honoured: spenders first, in falling order, zeros after. Until seen,
        // every page is read (an all-zero first page proves nothing).
        if (sorted && tail && !isZeroRoom(page[0]) && roomSort !== "on") {
          roomSort = "on";
          setSetting("tt_room_sort", "on").catch(() => null);
        }
        return sorted && tail && roomSort === "on";
      });
    } catch (e) {
      if (!(e instanceof TikTokError) || !/sort/i.test(e.message)) throw e;
      roomSort = "off"; // this report does not take sort_field: read every page, as before
      list = await reportAll(c.token, query);
    }
  } else {
    list = await reportAll(c.token, query);
  }
  const rows: Row[] = [];
  const whole: boolean[] = [];
  const today = ymd(nowMYT());
  for (const r of list) {
    const rid = String(r.dimensions?.room_id ?? "");
    if (!rid) continue;
    const m = r.metrics ?? {};
    // live_launched_time comes back in UTC+0 (stat_time_hour / stat_time_day are in the ad account's
    // Malaysia time): checked against Seller Center start times for the same room id (BRD-002,
    // 14-12-2026: 03:07 = 11:07 MYT). Store Malaysia wall clock like every other time here.
    const utc = parseWall(m.live_launched_time);
    const launched = utc ? new Date(utc.getTime() + 8 * 3600_000) : null;
    const status = m.live_status ? String(m.live_status).toUpperCase() : null;
    const secs = durationToSeconds(m.live_duration);
    const ended = launched && status === "END" && secs > 0 ? new Date(launched.getTime() + secs * 1000) : null;
    rows.push({
      advertiser_id: l.advertiser_id, advertiser_name: l.advertiser_name, store_id: l.store_id,
      campaign_id: cid, campaign_name: info.name, room_id: rid, tt_account_name: info.acc,
      live_name: m.live_name ?? null, live_status: status,
      launched_at: launched ? ts(launched) : null, ended_at: ended ? ts(ended) : null,
      duration: m.live_duration ?? null, live_views: num(m.live_views), cost: num(m.cost),
      gross_revenue: num(m.gross_revenue), roi: num(m.roi), orders: Math.round(num(m.orders)),
    });
    // TikTok answers every room of the campaign with the metrics INSIDE the window — a room that
    // started before it (e.g. last week's, in today's 2-minute pull) comes back with ~RM0. Only a
    // window that holds the whole LIVE (start → end, or → now while on air) may replace the stored
    // figures; any other window can only raise them (keepmax).
    const day0 = launched ? ymd(launched) : null;
    whole.push(!!day0 && day0 >= from && day0 <= to && (ended ? ymd(ended) <= to : to >= today));
  }
  c.rooms += await putFx(c, "rooms", l.advertiser_id, rows.filter((_, i) => whole[i]), "update");
  c.rooms += await putFx(c, "rooms", l.advertiser_id, rows.filter((_, i) => !whole[i]), "keepmax");
  if (!c.dry) await snapRooms(c.bid, l.advertiser_id, cid).catch(() => null);
}

/**
 * Room totals snapshot (Auto Rules "last N hours" for LIVE rooms): TikTok can't filter its hourly
 * report by room, so a room's last N hours = its total now − its total at the window start. One row
 * per room per minute, for rooms on air or ended in the last 30 min, after each room pull (every
 * 2 min while on air, else with the 10-min sync). Kept 35 days (pruneRuleData).
 */
async function snapRooms(bid: number, adv: string, cid: string | null) {
  await db
    .prepare(
      `INSERT INTO tiktok_live_room_snaps (brand_user_id, advertiser_id, campaign_id, room_id, captured_at, cost, orders, gross_revenue, live_views, demo)
       SELECT brand_user_id, advertiser_id, campaign_id, room_id, date_trunc('minute', now() AT TIME ZONE 'Asia/Kuala_Lumpur'),
              COALESCE(cost, 0), COALESCE(orders, 0), COALESCE(gross_revenue, 0), COALESCE(live_views, 0), demo
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND advertiser_id = ? AND (?::text IS NULL OR campaign_id = ?) AND NOT demo AND room_id IS NOT NULL
          AND (live_status = 'ONGOING' OR ended_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '30 minutes')
       ON CONFLICT (brand_user_id, advertiser_id, campaign_id, room_id, captured_at)
       DO UPDATE SET cost = EXCLUDED.cost, orders = EXCLUDED.orders, gross_revenue = EXCLUDED.gross_revenue, live_views = EXCLUDED.live_views`
    )
    .run(bid, adv, cid, cid);
}

/* ── Rooms of many campaigns in one report ──
 * One /gmv_max/report/get/ per ad account (≤ 100 campaigns a call): dimensions [campaign_id, room_id]
 * give every room's spend / GMV / orders / views — QASTCADE 21-12-2026: 25 campaigns in 2 calls
 * instead of 25, same 72 rooms, same GMV. TikTok refuses the room attributes in that shape
 * (live_status, live_name, launched time, duration), so a campaign is still read alone (pullRooms)
 * only when it has a room we have not stored yet, or an on-air room to close: its Seller Center
 * LIVE has ended, or (no Seller Center LIVE to go by) its attributes are over ATTR_STALE_MIN old.
 * At most ATTR_PER_PASS such reads per account a pass, new rooms first. */
const ATTR_PER_PASS = 4;
const ATTR_STALE_MIN = 10;
/** On-air room whose Seller Center LIVE is still open: attributes re-read every 30 min at most. */
const ATTR_SHOP_MIN = 30;
type CampInfo = { name: string | null; acc: string | null };
async function pullRoomsMulti(c: SyncCtx, l: Link, camps: [string, CampInfo][], from: string, to: string): Promise<boolean> {
  if (!camps.length) return true;
  const info = new Map(camps);
  const cids = [...info.keys()];
  const today = ymd(nowMYT());
  await loadRoomSort();
  const list: any[] = [];
  for (let i = 0; i < cids.length; i += 100) {
    if (c.limited || left(c) < 3000) return false;
    const query = {
      advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: from, end_date: to,
      dimensions: ["campaign_id", "room_id"], metrics: ["cost", "gross_revenue", "orders", "roi", "live_views"],
      filtering: { campaign_ids: cids.slice(i, i + 100) },
    };
    if (roomSort === "on") {
      try {
        // Sorted by cost (high → low): once a page ends on an all-zero row, the next pages hold no spend.
        list.push(...(await reportAll(c.token, { ...query, sort_field: "cost", sort_type: "DESC" }, (page) =>
          page.length > 0 && isZeroRoom(page[page.length - 1]))));
        continue;
      } catch (e) {
        if (!(e instanceof TikTokError) || !/sort/i.test(e.message)) throw e;
      }
    }
    list.push(...(await reportAll(c.token, query)));
  }
  const nz = list.filter((r) => r.dimensions?.room_id && info.has(String(r.dimensions?.campaign_id ?? "")) && !isZeroRoom(r));
  const ids = [...new Set(nz.map((r) => String(r.dimensions.room_id)))];
  const known = ids.length
    ? await db
        .prepare(
          `SELECT campaign_id, room_id, launched_at::text AS launched_at, ended_at::text AS ended_at FROM tiktok_live_rooms
            WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo
              AND campaign_id = ANY(string_to_array(?, ',')) AND room_id = ANY(string_to_array(?, ','))`
        )
        .all<{ campaign_id: string; room_id: string; launched_at: string | null; ended_at: string | null }>(c.bid, l.advertiser_id, cids.join(","), ids.join(","))
    : [];
  const km = new Map(known.map((k) => [`${k.campaign_id}|${k.room_id}`, k]));
  const need = new Map<string, number>(); // campaign → why (0 new room, 1 LIVE ended, 2 stale)
  const upd: Row[] = [];
  for (const r of nz) {
    const cid = String(r.dimensions.campaign_id), rid = String(r.dimensions.room_id);
    const k = km.get(`${cid}|${rid}`);
    if (!k) { need.set(cid, 0); continue; }
    const m = r.metrics ?? {};
    // Same rule as pullRooms: only a window holding the whole LIVE may replace stored figures.
    const d0 = k.launched_at ? k.launched_at.slice(0, 10) : null;
    const whole = !!d0 && d0 >= from && d0 <= to && (k.ended_at ? k.ended_at.slice(0, 10) <= to : to >= today);
    upd.push({ campaign_id: cid, room_id: rid, cost: num(m.cost), gross_revenue: num(m.gross_revenue), roi: num(m.roi),
      orders: Math.round(num(m.orders)), live_views: num(m.live_views), whole });
  }
  if (upd.length) {
    const rows = toHome(upd, MONEY.tiktok_live_rooms, c.fx.get(l.advertiser_id));
    const v = (n: string) => n === "roi" ? `CASE WHEN x.whole OR x.cost > r.cost THEN x.roi ELSE r.roi END`
      : `CASE WHEN x.whole THEN x.${n} ELSE GREATEST(r.${n}, x.${n}) END`;
    const cols = ["cost", "gross_revenue", "roi", "orders", "live_views"];
    await db
      .prepare(
        `UPDATE tiktok_live_rooms r SET ${cols.map((n) => `${n} = ${v(n)}`).join(", ")}, currency = x.currency, raw = x.raw, synced_at = now()
           FROM jsonb_to_recordset((?::text)::jsonb) AS x(campaign_id text, room_id text, cost numeric, gross_revenue numeric, roi numeric,
                orders int, live_views numeric, whole boolean, currency text, raw jsonb)
          WHERE r.brand_user_id = ? AND r.advertiser_id = ? AND NOT r.demo AND r.campaign_id = x.campaign_id AND r.room_id = x.room_id
            AND (r.live_status = 'ONGOING' OR r.ended_at IS NULL
                 OR (r.cost, r.gross_revenue, r.orders, r.live_views) IS DISTINCT FROM (${["cost", "gross_revenue", "orders", "live_views"].map(v).join(", ")}))`
      )
      .run(dbJson(rows), c.bid, l.advertiser_id);
    c.rooms += upd.length;
  }
  // On-air rooms of these campaigns: close the ones whose Seller Center LIVE ended; refresh stale ones.
  const open = await db
    .prepare(
      `SELECT r.campaign_id,
              bool_or(EXISTS (SELECT 1 FROM tiktok_shop_lives s
                               WHERE s.brand_user_id = r.brand_user_id AND NOT s.demo AND s.stat_date >= ?::date - 1
                                 AND lower(ltrim(s.creator_username, '@')) = lower(ltrim(r.tt_account_name, '@'))
                                 AND s.started_at >= r.launched_at - interval '30 minutes')) AS shop_seen,
              bool_or(EXISTS (SELECT 1 FROM tiktok_shop_lives s
                               WHERE s.brand_user_id = r.brand_user_id AND NOT s.demo AND s.stat_date >= ?::date - 1 AND s.ended_at IS NULL
                                 AND lower(ltrim(s.creator_username, '@')) = lower(ltrim(r.tt_account_name, '@'))
                                 AND s.started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours')) AS shop_on_air,
              EXTRACT(EPOCH FROM now() - MAX(a.at))::int AS attr_age_s
         FROM tiktok_live_rooms r
         LEFT JOIN tiktok_room_attrs_at a ON a.brand_user_id = r.brand_user_id AND a.advertiser_id = r.advertiser_id AND a.campaign_id = r.campaign_id
        WHERE r.brand_user_id = ? AND r.advertiser_id = ? AND NOT r.demo AND r.live_status = 'ONGOING'
          AND r.launched_at >= ?::date - 1 AND r.campaign_id = ANY(string_to_array(?, ','))
        GROUP BY r.campaign_id`
    )
    .all<{ campaign_id: string; shop_seen: boolean; shop_on_air: boolean; attr_age_s: number | null }>(from, from, c.bid, l.advertiser_id, from, cids.join(","))
    .catch(() => [] as { campaign_id: string; shop_seen: boolean; shop_on_air: boolean; attr_age_s: number | null }[]);
  for (const o of open) {
    const cid = String(o.campaign_id);
    if (need.has(cid)) continue;
    const age = o.attr_age_s == null ? Infinity : Number(o.attr_age_s);
    if (o.shop_seen && !o.shop_on_air) need.set(cid, 1);
    else if (age > (o.shop_seen ? ATTR_SHOP_MIN : ATTR_STALE_MIN) * 60) need.set(cid, 2);
  }
  const order = [...need].sort((a, b) => a[1] - b[1]).slice(0, ATTR_PER_PASS);
  for (const [cid] of order) {
    if (c.limited || left(c) < 3000) break;
    const ok = await step(c, "Room LIVE", () => pullRooms(c, l, cid, info.get(cid)!, from, to, true).then(() => true));
    if (ok)
      await db
        .prepare(
          `INSERT INTO tiktok_room_attrs_at (brand_user_id, advertiser_id, campaign_id, at) VALUES (?, ?, ?, now())
           ON CONFLICT (brand_user_id, advertiser_id, campaign_id) DO UPDATE SET at = now()`
        )
        .run(c.bid, l.advertiser_id, cid)
        .catch(() => null);
  }
  await snapRooms(c.bid, l.advertiser_id, null).catch(() => null);
  // Reporting Sheet: Viewer Boost of the LIVEs on air (one read per ad account per 5 min; best effort, never fails the pull).
  if (!c.dry && !c.limited && to >= today && left(c) > 8000)
    await snapBoosts(c.bid, c.token, l.advertiser_id, l.store_id, c.fx.get(l.advertiser_id)).catch((e) => console.error("[boost snap]", c.bid, String(e?.message || e).slice(0, 120)));
  if (to >= today && !c.limited)
    await db
      .prepare("UPDATE tiktok_ads_links SET rooms_at = now() WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?")
      .run(c.bid, l.advertiser_id, l.store_id)
      .catch(() => null);
  return !c.limited;
}

/** The LIVE campaigns the 2-minute pass reads for one ad account: active today, with a room on air,
 *  or promoting a TikTok account whose Seller Center LIVE is on air (DB only, no TikTok call). */
async function liveCamps(bid: number, l: Link, today: string): Promise<[string, CampInfo][]> {
  const rows = await db
    .prepare(
      // Three index reads (~2 ms for QASTCADE; one query with correlated INs read 80k buffers).
      `WITH oa AS (
         SELECT DISTINCT lower(ltrim(creator_username, '@')) AS acc FROM tiktok_shop_lives
          WHERE brand_user_id = ? AND NOT demo AND ended_at IS NULL AND stat_date >= ?::date - 1
            AND started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours'),
       cand AS (
         SELECT campaign_id, campaign_name, tt_account_name, stat_date FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo AND promotion_type = 'LIVE'
            AND stat_date >= ?::date AND (cost > 0 OR live_views > 0 OR orders > 0 OR gross_revenue > 0)
         UNION ALL
         SELECT campaign_id, campaign_name, tt_account_name, launched_at::date FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo
            AND live_status = 'ONGOING' AND launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours'
         UNION ALL
         SELECT campaign_id, campaign_name, tt_account_name, stat_date FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo AND promotion_type = 'LIVE'
            AND tt_account_name IS NOT NULL AND lower(ltrim(tt_account_name, '@')) IN (SELECT acc FROM oa)
            AND stat_date >= ?::date - 90)
       SELECT DISTINCT ON (campaign_id) campaign_id, campaign_name, tt_account_name FROM cand ORDER BY campaign_id, stat_date DESC`
    )
    .all<{ campaign_id: string; campaign_name: string | null; tt_account_name: string | null }>(
      bid, today, bid, l.advertiser_id, l.store_id, today, bid, l.advertiser_id, l.store_id, bid, l.advertiser_id, l.store_id, today);
  return rows.map((r) => [String(r.campaign_id), { name: r.campaign_name, acc: r.tt_account_name }]);
}

/** Auto Rules data kept short: Product hours 3 days, room snapshots 35 days (Reporting Sheet), refresh stamps 3 days. */
async function pruneRuleData(bid: number) {
  await db.prepare(`DELETE FROM tiktok_gmv_hourly WHERE brand_user_id = ? AND NOT demo AND stat_hour < (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '3 days'`).run(bid);
  await db.prepare(`DELETE FROM tiktok_live_room_snaps WHERE brand_user_id = ? AND NOT demo AND captured_at < (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '35 days'`).run(bid);
  await db.prepare(`DELETE FROM tiktok_live_boost_snaps WHERE brand_user_id = ? AND NOT demo AND captured_at < (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '35 days'`).run(bid);
  await db.prepare(`DELETE FROM tiktok_rule_fresh WHERE brand_user_id = ? AND COALESCE(fetched_at, failed_at, claim_until, now() - interval '4 days') < now() - interval '3 days'`).run(bid);
}

/** LIVE campaign level per hour (stat_time_hour allows a 1-day range only), for the campaigns active
 *  that day only: unfiltered, TikTok answers every LIVE campaign the account ever had × 24 h (3–5
 *  pages for a big account, SOMEBYMI 21-12-2026), almost all zeros. */
async function pullHourly(c: SyncCtx, l: Link, day: string, cids: string[]) {
  const list: any[] = [];
  for (let i = 0; i < cids.length; i += 100)
    list.push(...(await reportAll(c.token, {
      advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: day, end_date: day,
      dimensions: ["campaign_id", "stat_time_hour"],
      metrics: ["cost", "gross_revenue", "orders", "live_views"],
      filtering: { gmv_max_promotion_types: ["LIVE"], campaign_ids: cids.slice(i, i + 100) },
    })));
  const rows: Row[] = [];
  // stat_time_hour is in the ad account's own timezone (e.g. Asia/Jakarta = UTC+7) → Malaysia time.
  const shift = (8 - (c.tz.get(l.advertiser_id) ?? 8)) * 3600_000;
  for (const r of list) {
    const m = r.metrics ?? {};
    const cid = String(r.dimensions?.campaign_id ?? "");
    const at = parseWall(r.dimensions?.stat_time_hour);
    if (!cid || !at) continue;
    const hour = new Date(at.getTime() + shift);
    const row = {
      advertiser_id: l.advertiser_id, campaign_id: cid, stat_hour: ts(hour),
      cost: num(m.cost), gross_revenue: num(m.gross_revenue), orders: Math.round(num(m.orders)), live_views: num(m.live_views),
    };
    if (row.cost || row.gross_revenue || row.orders || row.live_views) rows.push(row);
  }
  await putFx(c, "hour", l.advertiser_id, rows);
}

/**
 * Product GMV Max per hour, for the campaigns an Auto Rule watches by the hour (never in the regular
 * sync): campaign totals (item_group_id '') for many campaigns, or per product of ONE campaign.
 * stat_time_hour allows a 1-day range; hours are moved from the account's timezone to Malaysia time.
 */
async function pullGmvHourly(c: SyncCtx, l: Link, level: "campaign" | "product", cids: string[], day: string) {
  const shift = (8 - (c.tz.get(l.advertiser_id) ?? 8)) * 3600_000;
  const size = level === "campaign" ? 100 : 1;
  for (let i = 0; i < cids.length; i += size) {
    const part = cids.slice(i, i + size);
    const list = await reportAll(c.token, {
      advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: day, end_date: day,
      dimensions: level === "campaign" ? ["campaign_id", "stat_time_hour"] : ["item_group_id", "stat_time_hour"],
      metrics: ["cost", "orders", "gross_revenue"],
      filtering: level === "campaign" ? { campaign_ids: part, gmv_max_promotion_types: ["PRODUCT"] } : { campaign_ids: part },
    });
    const rows: Row[] = [];
    for (const r of list) {
      const d = r.dimensions ?? {};
      const m = r.metrics ?? {};
      const at = parseWall(d.stat_time_hour);
      const cid = level === "campaign" ? String(d.campaign_id ?? "") : part[0];
      const gid = level === "campaign" ? "" : String(d.item_group_id ?? "");
      if (!cid || !at || (level === "product" && (!gid || gid === "-1"))) continue;
      rows.push({
        advertiser_id: l.advertiser_id, campaign_id: cid, item_group_id: gid, stat_hour: ts(new Date(at.getTime() + shift)),
        cost: num(m.cost), orders: Math.round(num(m.orders)), gross_revenue: num(m.gross_revenue),
      });
    }
    await putFx(c, "ghour", l.advertiser_id, rows);
  }
}

/** Product level for ONE campaign (one ID dimension → product_name is returned). */
async function pullProducts(c: SyncCtx, l: Link, cid: string, from: string, to: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (const [s, e] of windows(from, to, 30)) {
    const list = await reportAll(c.token, {
      advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: s, end_date: e,
      dimensions: ["item_group_id", "stat_time_day"],
      metrics: ["product_name", "product_image_url", "product_status", "cost", "orders", "gross_revenue", "roi"],
      filtering: { campaign_ids: [cid] },
    });
    for (const r of list) {
      const m = r.metrics ?? {};
      const gid = String(r.dimensions?.item_group_id ?? m.item_group_id ?? "");
      const date = day10(r.dimensions?.stat_time_day);
      if (!gid || !date) continue;
      rows.push({
        advertiser_id: l.advertiser_id, store_id: l.store_id, campaign_id: cid, item_group_id: gid, stat_date: date,
        product_name: m.product_name ?? null, product_image_url: m.product_image_url ?? null,
        product_status: m.product_status ?? null, cost: num(m.cost), orders: Math.round(num(m.orders)),
        gross_revenue: num(m.gross_revenue), roi: num(m.roi),
      });
    }
  }
  await putFx(c, "prod", l.advertiser_id, rows);
  return rows;
}

/**
 * Product level per day for many campaigns at once (regular deep pass): [campaign_id, item_group_id,
 * stat_time_day], ≤ 100 campaigns a call — HARIKA's 56 Product campaigns in 1 call instead of 56.
 * TikTok gives no product attributes in that shape: name / image / status come from the latest
 * stored row (the night re-pull reads every campaign alone and keeps them fresh); a product never
 * stored has its campaign read alone (pullProducts), at most PROD_ALONE_PER_PASS a pass. If TikTok
 * refuses the shape, every campaign is read alone, as before.
 */
const PROD_ALONE_PER_PASS = 4;
async function pullProductsMulti(c: SyncCtx, l: Link, cids: string[], from: string, to: string, keepUnnamed = false): Promise<Row[]> {
  const list: any[] = [];
  try {
    for (let i = 0; i < cids.length; i += 100) {
      if (c.limited || left(c) < 3000) break;
      list.push(...(await reportAll(c.token, {
        advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: from, end_date: to,
        dimensions: ["campaign_id", "item_group_id", "stat_time_day"],
        metrics: ["cost", "orders", "gross_revenue", "roi"],
        filtering: { campaign_ids: cids.slice(i, i + 100) },
      })));
    }
  } catch (e) {
    if (!(e instanceof TikTokError) || e.code !== 40002) throw e;
    const all: Row[] = [];
    for (const cid of cids) {
      if (c.limited || left(c) < 4000) break;
      all.push(...((await step(c, "Produk", () => pullProducts(c, l, cid, from, to))) ?? []));
    }
    return all;
  }
  const gids = [...new Set(list.map((r) => String(r.dimensions?.item_group_id ?? "")).filter(Boolean))];
  const known = gids.length
    ? await db
        .prepare(
          `SELECT DISTINCT ON (item_group_id) item_group_id, product_name, product_image_url, product_status
             FROM tiktok_gmv_product_daily
            WHERE brand_user_id = ? AND NOT demo AND product_name IS NOT NULL AND item_group_id = ANY(string_to_array(?, ','))
            ORDER BY item_group_id, stat_date DESC`
        )
        .all<{ item_group_id: string; product_name: string; product_image_url: string | null; product_status: string | null }>(c.bid, gids.join(","))
    : [];
  const names = new Map(known.map((k) => [String(k.item_group_id), k]));
  const rows: Row[] = [];
  const alone = new Set<string>();
  for (const r of list) {
    const d = r.dimensions ?? {};
    const m = r.metrics ?? {};
    const cid = String(d.campaign_id ?? ""), gid = String(d.item_group_id ?? ""), date = day10(d.stat_time_day);
    if (!cid || !gid || !date) continue;
    const k = names.get(gid);
    // A one-off window (keepUnnamed) is not read again: keep the row without a name (the latest named
    // row of the product names it everywhere; the reads alone below name the first few).
    if (!k) { alone.add(cid); if (!keepUnnamed) continue; }
    rows.push({
      advertiser_id: l.advertiser_id, store_id: l.store_id, campaign_id: cid, item_group_id: gid, stat_date: date,
      product_name: k?.product_name ?? null, product_image_url: k?.product_image_url ?? null, product_status: k?.product_status ?? null,
      cost: num(m.cost), orders: Math.round(num(m.orders)), gross_revenue: num(m.gross_revenue), roi: num(m.roi),
    });
  }
  await putFx(c, "prod", l.advertiser_id, rows);
  for (const cid of [...alone].slice(0, PROD_ALONE_PER_PASS)) {
    if (c.limited || left(c) < 4000) break;
    rows.push(...((await step(c, "Produk", () => pullProducts(c, l, cid, from, to))) ?? []));
  }
  return rows;
}

/**
 * Whether TikTok honours sort_field on the creative report. Proven once (spend falling, zeros
 * after), it is kept in settings so every instance trusts it. A page out of order turns it off in
 * this process; then every page is read, as before.
 */
let creSort: "unknown" | "on" | "off" = "unknown";
let creSortRead = 0;
async function loadCreSort() {
  if (creSort !== "unknown" || Date.now() - creSortRead < 300_000) return;
  creSortRead = Date.now();
  if ((await getSetting("tt_cre_sort").catch(() => null)) === "on") creSort = "on";
}
const falling = (page: any[], k: string) => page.every((r, i) => i === 0 || num(r.metrics?.[k]) <= num(page[i - 1].metrics?.[k]));

/**
 * The creative report without the creatives that had neither spend nor sales (55–70% of the rows
 * on big shops). Read sorted by spend (high → low) up to the first page that ends on zero spend,
 * then sorted by orders up to zero orders, so creatives with sales and no spend still come in
 * (every such row has orders; a few have orders but 0 GMV, and those come in too).
 */
async function creReport(token: string, query: Record<string, unknown>): Promise<any[]> {
  await loadCreSort();
  if (creSort === "off") return reportAll(token, query);
  let stopped = false;
  let bySpend: any[];
  try {
    bySpend = await reportAll(token, { ...query, sort_field: "cost", sort_type: "DESC" }, (page) => {
      if (!page.length) return false;
      if (!falling(page, "cost")) {
        creSort = "off";
        return false;
      }
      const tail = !num(page[page.length - 1].metrics?.cost);
      if (tail && num(page[0].metrics?.cost) > 0 && creSort !== "on") {
        creSort = "on";
        setSetting("tt_cre_sort", "on").catch(() => null);
      }
      stopped = tail && creSort === "on";
      return stopped;
    });
  } catch (e) {
    if (!(e instanceof TikTokError) || !/sort/i.test(e.message)) throw e;
    creSort = "off";
    return reportAll(token, query);
  }
  if (!stopped) return bySpend; // every page was read
  const bySales = (k: string) => reportAll(token, { ...query, sort_field: k, sort_type: "DESC" }, (page) =>
    page.length > 0 && falling(page, k) && !num(page[page.length - 1].metrics?.[k]));
  let sold: any[];
  try {
    sold = await bySales("orders");
  } catch (e) {
    if (!(e instanceof TikTokError) || !/sort/i.test(e.message)) throw e;
    sold = await bySales("gross_revenue");
  }
  return [...bySpend, ...sold];
}

/**
 * Creative level per day for many campaigns × products at once. Multi-ID, so
 * no attribute metrics — but item_id is a dimension, and item_id "-1" is the
 * product card (per the docs). Creatives with no spend and no sales are skipped (creReport).
 */
async function pullCreatives(c: SyncCtx, l: Link, cids: string[], gids: string[], from: string, to: string) {
  for (let i = 0; i < cids.length; i += 100) {
    for (let j = 0; j < gids.length; j += 100) {
      for (const [s, e] of windows(from, to, 30)) {
        if (left(c) < 4000) throw new Error("masa tamat");
        const list = await creReport(c.token, {
          advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: s, end_date: e,
          dimensions: ["campaign_id", "item_group_id", "item_id", "stat_time_day"],
          metrics: ["cost", "orders", "gross_revenue", "roi", "product_impressions", "product_clicks", ...CRE_RATES],
          filtering: { campaign_ids: cids.slice(i, i + 100), item_group_ids: gids.slice(j, j + 100) },
        });
        const rows: Row[] = [];
        const seen = new Set<string>(); // the spend and GMV reads overlap
        for (const r of list) {
          const d = r.dimensions ?? {};
          const m = r.metrics ?? {};
          const date = day10(d.stat_time_day);
          if (!d.campaign_id || !d.item_group_id || d.item_id == null || !date) continue;
          const k = `${d.campaign_id}|${d.item_group_id}|${d.item_id}|${date}`;
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push({
            advertiser_id: l.advertiser_id, store_id: l.store_id, campaign_id: String(d.campaign_id),
            item_group_id: String(d.item_group_id), item_id: String(d.item_id), stat_date: date,
            cost: num(m.cost), orders: Math.round(num(m.orders)), gross_revenue: num(m.gross_revenue), roi: num(m.roi),
            product_impressions: nn(m.product_impressions), product_clicks: nn(m.product_clicks),
            ...Object.fromEntries(CRE_RATES.map((k) => [k, rateOrNull(m[k])])),
          });
        }
        await putFx(c, "cre", l.advertiser_id, rows);
      }
    }
  }
}

/** TTAM = BASIC auction report, advertiser level per day (GMV Max is not in it). */
async function pullTtam(c: SyncCtx, advertiserId: string, from: string, to: string) {
  const rows: Row[] = [];
  for (const [s, e] of windows(from, to, 30)) {
    const list = await integratedAll(c.token, {
      advertiser_id: advertiserId, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_ADVERTISER",
      dimensions: ["advertiser_id", "stat_time_day"],
      metrics: ["spend", "total_onsite_shopping_value", "onsite_shopping"],
      start_date: s, end_date: e,
    });
    for (const r of list) {
      const m = r.metrics ?? {};
      const date = day10(r.dimensions?.stat_time_day);
      if (!date) continue;
      rows.push({
        advertiser_id: advertiserId, stat_date: date, spend: num(m.spend),
        shop_gross_revenue: num(m.total_onsite_shopping_value), shop_purchases: num(m.onsite_shopping),
      });
    }
  }
  await putFx(c, "ttam", advertiserId, rows);
}

const ALL_STATUSES = [
  "IN_QUEUE", "LEARNING", "DELIVERING", "NOT_DELIVERYING", "AUTHORIZATION_NEEDED",
  "EXCLUDED", "UNAVAILABLE", "REJECTED", "NOT_ACTIVE",
];
const CREATIVE_ATTRS = ["title", "tt_account_name", "tt_account_authorization_type", "shop_content_type"];

/**
 * Creative attributes + delivery status need ONE campaign and ONE SPU with a
 * single ID dimension (["item_id","stat_time_day"]). So this walks the
 * (campaign, product) pairs that spent in the last 14 days, least-recently
 * refreshed first, a few per run. A marker row (item_id '') records each
 * attempt so empty pairs don't starve the rest.
 */
/**
 * Creative status (Data Quality): every (campaign, product) pair that spent in the last
 * 30 days is re-checked at least once per MYT day — pairs not yet checked today first,
 * then the oldest check — as far as the run's time budget allows (deep pass, hourly).
 * Each check also writes today's row in the daily status snapshot.
 */
async function syncCreativeAttrs(
  c: SyncCtx, limit = 40,
  o: { staleOnly?: boolean; until?: number; reserve?: number } = {}
) {
  const today = ymd(nowMYT());
  const checkedToday = "COALESCE(MAX((a.synced_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date) >= ?::date, false)";
  const pairs = await db
    .prepare(
      `SELECT d.advertiser_id, d.store_id, d.campaign_id, d.item_group_id
         FROM tiktok_gmv_product_daily d
         LEFT JOIN tiktok_gmv_creatives a
           ON a.brand_user_id = d.brand_user_id AND a.advertiser_id = d.advertiser_id
          AND a.campaign_id = d.campaign_id AND a.item_group_id = d.item_group_id AND a.item_id = ''
        WHERE d.brand_user_id = ? AND d.stat_date >= ?::date AND (d.cost > 0 OR d.gross_revenue > 0)
        GROUP BY d.advertiser_id, d.store_id, d.campaign_id, d.item_group_id
        ${o.staleOnly ? `HAVING NOT ${checkedToday}` : ""}
        ORDER BY ${checkedToday}, MAX(d.stat_date) DESC, MAX(a.synced_at) NULLS FIRST
        LIMIT ?`
    )
    .all<{ advertiser_id: string; store_id: string; campaign_id: string; item_group_id: string }>(
      c.bid, addDays(today, -29), ...(o.staleOnly ? [today] : []), today, limit);

  for (const p of pairs) {
    // Leave room for the weekly re-pull / history chunk; the rest rotate into the next pass.
    if (left(c) < (o.reserve ?? 12000) || (o.until && Date.now() > o.until)) break;
    await step(c, "Status kreatif", async () => {
      const base = {
        advertiser_id: p.advertiser_id, store_ids: [p.store_id], start_date: addDays(today, -6), end_date: today,
        dimensions: ["item_id", "stat_time_day"],
      };
      let list: any[];
      try {
        list = await reportAll(c.token, {
          ...base, metrics: [...CREATIVE_ATTRS, "creative_delivery_status", "cost"],
          filtering: { campaign_ids: [p.campaign_id], item_group_ids: [p.item_group_id], creative_delivery_statuses: ALL_STATUSES },
        });
      } catch (e) {
        if (!(e instanceof TikTokError) || isRateErr(e)) throw e;
        // Older accounts: the to-be-deprecated creative_types filter (no status metric).
        list = await reportAll(c.token, {
          ...base, metrics: [...CREATIVE_ATTRS, "cost"],
          filtering: { campaign_ids: [p.campaign_id], item_group_ids: [p.item_group_id], creative_types: ["ADS_AND_ORGANIC"] },
        });
      }
      const latest = new Map<string, Row>();
      for (const r of list) {
        const id = r.dimensions?.item_id ?? r.metrics?.item_id;
        if (id == null || String(id) === "") continue;
        const m = r.metrics ?? {};
        const date = day10(r.dimensions?.stat_time_day) || today;
        const prev = latest.get(String(id));
        if (prev && String(prev.last_seen_date) >= date) continue;
        latest.set(String(id), {
          advertiser_id: p.advertiser_id, campaign_id: p.campaign_id, item_group_id: p.item_group_id,
          item_id: String(id), title: m.title ?? null, tt_account_name: acct(m.tt_account_name),
          authorization_type: m.tt_account_authorization_type ?? null, shop_content_type: m.shop_content_type ?? null,
          delivery_status: m.creative_delivery_status ? String(m.creative_delivery_status).toUpperCase() : null,
          last_seen_date: date,
        });
      }
      const rows = [...latest.values()];
      await put("stat", c.bid, false, rows.filter((r) => r.delivery_status).map((r) => ({
        advertiser_id: r.advertiser_id, campaign_id: r.campaign_id, item_group_id: r.item_group_id, item_id: r.item_id,
        snap_date: today, delivery_status: r.delivery_status,
      })));
      rows.push({
        advertiser_id: p.advertiser_id, campaign_id: p.campaign_id, item_group_id: p.item_group_id, item_id: "",
        title: null, tt_account_name: null, authorization_type: null, shop_content_type: null, delivery_status: null,
        last_seen_date: today,
      });
      await put("attr", c.bid, false, rows);
    });
  }
}

/**
 * TTAM-only ad accounts: picked by the brand in Sambungan ("Akaun iklan tanpa kedai") because they
 * match no TikTok Shop — TTAM ads need no shop. Only the TTAM (auction) report is read for them;
 * GMV Max pages never see them. An account that is also linked to the shop is synced as a pair.
 */
type TtamLink = { advertiser_id: string; advertiser_name: string | null; currency: string | null; timezone: string | null; history_done: boolean; spend7: boolean };
async function ttamOnlyLinks(bid: number, today: string): Promise<TtamLink[]> {
  return db
    .prepare(
      `SELECT l.advertiser_id, MAX(l.advertiser_name) AS advertiser_name, MAX(l.currency) AS currency, MAX(l.timezone) AS timezone,
              bool_and(l.ttam_history_done) AS history_done,
              EXISTS (SELECT 1 FROM tiktok_ttam_daily t
                       WHERE t.brand_user_id = l.brand_user_id AND t.advertiser_id = l.advertiser_id
                         AND NOT t.demo AND t.stat_date >= ?::date - 7 AND t.spend > 0) AS spend7
         FROM tiktok_ads_links l
        WHERE l.brand_user_id = ?
        GROUP BY l.brand_user_id, l.advertiser_id
       HAVING bool_or(l.ttam_linked) AND NOT bool_or(l.selected AND l.store_id <> '')`
    )
    .all<TtamLink>(today, bid);
}

/**
 * TTAM report for the TTAM-only accounts: the 90-day history once (30-day windows), then
 * yesterday..today when due (hourly, every run while it spends, or on Refresh), and the daily
 * day-7..day-1 re-pull. One advertiser-level call per window — read only.
 */
async function pullTtamOnly(c: SyncCtx, ttam: TtamLink[], today: string, o: { recent: (a: TtamLink) => boolean; week: boolean }) {
  for (const a of ttam) {
    if (c.limited || left(c) < 5000) return;
    if (!a.history_done) {
      const before = c.errors.length;
      await step(c, "TTAM", () => pullTtam(c, a.advertiser_id, addDays(today, -HISTORY_DAYS), today));
      if (!c.limited && c.errors.length === before)
        await db.prepare("UPDATE tiktok_ads_links SET ttam_history_done = true WHERE brand_user_id = ? AND advertiser_id = ?").run(c.bid, a.advertiser_id);
      continue;
    }
    if (o.recent(a)) await step(c, "TTAM", () => pullTtam(c, a.advertiser_id, addDays(today, -1), today));
    if (o.week && !c.limited && left(c) > 5000) await step(c, "TTAM", () => pullTtam(c, a.advertiser_id, addDays(today, -7), addDays(today, -1)));
  }
}

type PullOpts = {
  rooms: boolean; hourlyDays: string[]; deep: boolean; backfill: boolean; liveOnly?: boolean;
  /** Room report: stop paging after the rooms with spend (see pullRooms). Fast lanes only. */
  earlyStop?: boolean;
  /** Products of many campaigns per call (pullProductsMulti) in a one-off window (day-7 re-pull, history),
   *  keeping rows of products not named yet. The regular pass (earlyStop) always reads them that way. */
  prodMulti?: boolean;
  /** Gap re-pull: products are read, creatives are not (they come later, in their own day slices). */
  noCreatives?: boolean;
};

/** Pull one date window for every ticked pair. Returns false if time ran out or a call was refused for rate. */
async function pullWindow(c: SyncCtx, links: Link[], from: string, to: string, o: PullOpts): Promise<boolean> {
  const advertisers = new Set<string>();
  for (const l of links) {
    if (c.limited || left(c) < 6000) return false;
    advertisers.add(l.advertiser_id);
    const live0 = await step(c, "Kempen LIVE", () => pullCampaigns(c, l, "LIVE", from, to));
    const prod0 = o.liveOnly ? [] : await step(c, "Kempen Product", () => pullCampaigns(c, l, "PRODUCT", from, to));
    // Any error, not only a rate refusal: a history / gap window without its campaign rows is not done.
    if (live0 === null || prod0 === null) c.campFail = true;
    const live = live0 ?? [], prod = prod0 ?? [];

    if (o.rooms) {
      const info = new Map<string, { name: string | null; acc: string | null; active: boolean }>();
      for (const r of live) {
        const id = String(r.campaign_id);
        const cur = info.get(id) ?? { name: null, acc: null, active: false };
        info.set(id, {
          name: (r.campaign_name as string) ?? cur.name, acc: (r.tt_account_name as string) ?? cur.acc,
          active: cur.active || num(r.cost) > 0 || num(r.live_views) > 0 || num(r.orders) > 0,
        });
      }
      const camps = [...info].filter(([, v]) => v.active);
      if (o.earlyStop) {
        // Regular pass: every active campaign's rooms in one report per account (pullRoomsMulti).
        if (camps.length) {
          if (c.limited || left(c) < 4000) return false;
          await step(c, "Room LIVE", () => pullRoomsMulti(c, l, camps.map(([id, v]) => [id, { name: v.name, acc: v.acc }]), from, to));
        }
      } else {
        // Night re-pull / history: every room page of every active campaign, one campaign at a time.
        for (const [cid, v] of camps) {
          if (c.limited || left(c) < 4000) return false;
          await step(c, "Room LIVE", () => pullRooms(c, l, cid, v, from, to, false));
        }
      }
    }
    for (const d of o.hourlyDays) {
      const cids = [...new Set(live.filter((r) => r.stat_date === d &&
        (num(r.cost) > 0 || num(r.live_views) > 0 || num(r.orders) > 0 || num(r.gross_revenue) > 0)).map((r) => String(r.campaign_id)))];
      if (!cids.length) continue;
      if (c.limited || left(c) < 4000) return false;
      await step(c, "LIVE ikut jam", () => pullHourly(c, l, d, cids));
    }
    if (o.deep) {
      const activeCamps = [...new Set(prod.filter((r) => num(r.cost) > 0 || num(r.gross_revenue) > 0).map((r) => String(r.campaign_id)))];
      const gids = new Set<string>();
      if ((o.earlyStop || o.prodMulti) && activeCamps.length) {
        // Every active campaign's products in one report per account (the day-7 re-pull and history too:
        // read one campaign at a time, HARIKA's 56 campaigns never fitted a run and the re-pull retried all day).
        if (c.limited || left(c) < 4000) return false;
        const rows = (await step(c, "Produk", () => pullProductsMulti(c, l, activeCamps, from, to, !o.earlyStop))) ?? [];
        for (const r of rows) if (num(r.cost) > 0 || num(r.gross_revenue) > 0) gids.add(String(r.item_group_id));
      } else for (const cid of activeCamps) {
        if (c.limited || left(c) < 4000) return false;
        const rows = (await step(c, "Produk", () => pullProducts(c, l, cid, from, to))) ?? [];
        for (const r of rows) if (num(r.cost) > 0 || num(r.gross_revenue) > 0) gids.add(String(r.item_group_id));
      }
      if (!o.noCreatives && activeCamps.length && gids.size) {
        if (c.limited || left(c) < 4000) return false;
        const creOk = await step(c, "Kreatif", async () => { await pullCreatives(c, l, activeCamps, [...gids], from, to); return true; });
        // A creative read that did not finish is never counted as read: its days wait in the backlog (the window's
        // answer is unchanged — campaigns, rooms and products stay done). Rate leaves the window not done already.
        if (creOk === null && !c.limited && !c.paused)
          await creBacklogMiss(c, l, from, to, c.errors[c.errors.length - 1] ?? "Kreatif tidak siap").catch(() => null);
      }
    }
  }
  if (o.deep) {
    for (const adv of advertisers) {
      if (c.limited || left(c) < 3000) return false;
      await step(c, "TTAM", () => pullTtam(c, adv, from, to));
    }
  }
  return !c.limited;
}

type SyncState = {
  demo: boolean; access_token_enc: string | null; history_status: string;
  history_cursor: string | null; history_from: string | null; deep_due: boolean; week_due: boolean;
  /** Real connection with no ad account found yet: re-list them (hourly). */
  accounts_due: boolean;
  /** The 90-day backfill may pull now: its turn in the queue, no WhatsApp slot, under the daily-cap guard (lib/backfill). */
  history_now: boolean;
  /** Day-by-day re-pull (step 3): next day to pull, the night it belongs to (also marks a brand that needed
   *  day-by-day once), and how many re-pulls in a row did not finish. */
  week_cursor: string | null; week_anchor: string | null; week_fails: number;
};

/**
 * "Beg Kuning" — once a day per ticked (ad account, store): every post GMV Max may use
 * (identity/get → identities with product_gmv_max_available, then video/get with
 * need_auth_code_video + identity_list in batches of 20, 50 per page, de-duplicated by item_id).
 * Read-only. TikTok's refusal is stored on the day's row and shown in the Creator tab; it does
 * not fail the rest of the sync. Errors retry after 3 h.
 */
const POST_MAX_PAGES = 20; // per identity batch → at most 1,000 posts each
async function syncPosts(c: SyncCtx, links: Link[], today: string) {
  const seen = await db
    .prepare(
      `SELECT advertiser_id, store_id, status, synced_at > now() - interval '3 hours' AS fresh
         FROM tiktok_gmv_post_daily WHERE brand_user_id = ? AND snap_date = ?::date AND NOT demo`
    )
    .all<{ advertiser_id: string; store_id: string; status: string; fresh: boolean }>(c.bid, today);
  const skip = new Set(seen.filter((r) => r.status !== "error" || r.fresh).map((r) => `${r.advertiser_id}|${r.store_id}`));
  const storeCache = new Map<string, Map<string, { bc: string | null; ok: boolean }>>();
  const errText = (e: any) => e instanceof TikTokError
    ? `${e.message} (kod ${e.code}${e.requestId ? `, request_id ${e.requestId}` : ""})`
    : String(e?.message || e);
  for (const l of links) {
    if (skip.has(`${l.advertiser_id}|${l.store_id}`)) continue;
    if (left(c) < 12000) break;
    const day = { advertiser_id: l.advertiser_id, store_id: l.store_id, snap_date: today };
    try {
      if (!storeCache.has(l.advertiser_id)) {
        const stores = await listGmvMaxStores(c.token, l.advertiser_id);
        storeCache.set(l.advertiser_id, new Map(stores.map((x) => [x.store_id, { bc: x.store_authorized_bc_id, ok: x.is_gmv_max_available }])));
      }
      const st = storeCache.get(l.advertiser_id)!.get(l.store_id);
      if (st && !st.ok) {
        // store/list says this store cannot run GMV Max — nothing to ask for today.
        await put("pday", c.bid, false, [{ ...day, status: "skipped", error: "Kedai tidak layak GMV Max (store/list)", posts: 0,
          posts_with_links: 0, creators: 0, mass_auth_creators: 0, identities: 0, product_identities: 0 }]);
        continue;
      }
      const bc = st?.bc ?? null;
      const ids = await getGmvMaxIdentities(c.token, l.advertiser_id, l.store_id, bc);
      // identity_list takes TT_USER / BC_AUTH_TT / TTS_TT only; AUTH_CODE posts come via need_auth_code_video.
      const usable = ids.filter((i) => i.product_gmv_max_available && VIDEO_IDENTITY_TYPES.includes(String(i.identity_type)));
      const batches: Record<string, string>[][] = [];
      for (let i = 0; i < usable.length; i += 20) batches.push(usable.slice(i, i + 20).map((x) => identityRef(x, l.store_id)));
      if (!batches.length) batches.push([]);
      const items = new Map<string, any>();
      let capped = false;
      const batchErrors: string[] = [];
      for (let b = 0; b < batches.length; b++) {
        try {
          for (let page = 1; page <= POST_MAX_PAGES; page++) {
            if (left(c) < 6000) { capped = true; break; }
            const r = await getGmvMaxVideosPage(c.token, {
              advertiserId: l.advertiser_id, storeId: l.store_id, bcId: bc, identities: batches[b], needAuthCode: b === 0, page,
            });
            for (const it of r.items) if (it?.item_id) items.set(String(it.item_id), it);
            if (page >= r.totalPage) break;
            if (page === POST_MAX_PAGES) capped = true;
          }
        } catch (e: any) {
          // One batch refused: keep the others' posts, mark the day partial with TikTok's answer.
          batchErrors.push(`kumpulan ${b + 1}: ${errText(e)}`);
        }
        if (capped && left(c) < 6000) break;
      }
      if (batchErrors.length === batches.length) throw new Error(batchErrors[0]);
      const rows: Row[] = [...items.values()].map((it) => {
        const idn = it.identity_info ?? {};
        return {
          advertiser_id: l.advertiser_id, store_id: l.store_id, item_id: String(it.item_id),
          identity_id: idn.identity_id ? String(idn.identity_id) : null, identity_type: idn.identity_type ?? null,
          user_name: acct(idn.user_name), display_name: idn.display_name ?? null,
          spu_count: Array.isArray(it.spu_id_list) ? it.spu_id_list.length : 0,
          text: it.text ? String(it.text).slice(0, 300) : null, first_seen: today, last_seen: today,
        };
      });
      // first_seen keeps the earliest day an item was seen.
      const known = new Map(
        (await db
          .prepare(`SELECT item_id, to_char(first_seen, 'YYYY-MM-DD') AS f FROM tiktok_gmv_posts
                      WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND first_seen IS NOT NULL`)
          .all<{ item_id: string; f: string }>(c.bid, l.advertiser_id, l.store_id)).map((r) => [r.item_id, r.f])
      );
      for (const r of rows) r.first_seen = known.get(String(r.item_id)) ?? today;
      await put("posts", c.bid, false, rows);
      const creatorKey = (r: Row) => String(r.user_name ?? r.identity_id ?? "").toLowerCase();
      const creators = new Set(rows.map(creatorKey).filter(Boolean));
      const aff = new Set(
        (await db
          .prepare(`SELECT DISTINCT lower(tt_account_name) AS a FROM tiktok_gmv_creatives
                      WHERE brand_user_id = ? AND authorization_type = 'AFFILIATE' AND tt_account_name IS NOT NULL`)
          .all<{ a: string }>(c.bid)).map((r) => r.a)
      );
      await put("pday", c.bid, false, [{
        ...day, status: capped || batchErrors.length ? "partial" : "done",
        error: batchErrors.length ? batchErrors.join(" · ").slice(0, 300) : null,
        posts: rows.length, posts_with_links: rows.filter((r) => Number(r.spu_count) > 0).length,
        creators: creators.size, mass_auth_creators: [...creators].filter((k) => aff.has(k)).length,
        identities: ids.length, product_identities: usable.length,
      }]);
    } catch (e: any) {
      // Message + code only — never the URL/headers (they carry the token).
      await put("pday", c.bid, false, [{
        ...day, status: "error", error: errText(e).slice(0, 300), posts: 0, posts_with_links: 0, creators: 0,
        mass_auth_creators: 0, identities: 0, product_identities: 0,
      }]);
    }
  }
}

const HISTORY_DAYS = 90;
const HOURLY_HISTORY_DAYS = 30;
const CHUNK_DAYS = 7;

export type SyncMode = "full" | "live" | "history" | "repair";
/** force: the brand pressed Refresh / "Segerak sekarang" — every ticked ad account, fast lane or not.
 *  light: database back-pressure at red (lib/dbHealth.ts) — today / yesterday only: no products + creatives
 *  pass, no week re-pull, no ad-account re-check, no back-fill (they run again once the level drops). */
export type SyncOpts = {
  force?: boolean; light?: boolean;
  /** history: the creative backlog drain pass only (workHistory, after every brand's own pass), within drainMs. */
  drainOnly?: boolean; drainMs?: number;
};

/**
 * Lanes (DB only, no TikTok call). An ad account is polled often only while it spends:
 *  - live lane (2-min LIVE pull): LIVE spend since yesterday, an ONGOING room, or a Seller Center
 *    LIVE on air right now for a TikTok account that one of its LIVE campaigns promotes;
 *  - 10-min sync: any spend (GMV Max or auction) in the last 7 days, or the two LIVE signals above;
 *  - every other ad account: once an hour (poll_due), plus the daily day-7..day-1 re-pull.
 * New spend found by the hourly poll puts the account back in the fast lanes on the next run.
 */
type Activity = { spend7: boolean; spend1: boolean; ongoing: boolean; shop_live: boolean; poll_due: boolean };
async function linkActivity(bid: number, today: string): Promise<Map<string, Activity>> {
  const rows = await db
    .prepare(
      `SELECT l.advertiser_id, l.store_id,
         (l.last_polled_at IS NULL OR l.last_polled_at < now() - interval '55 minutes') AS poll_due,
         (EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d
                   WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id AND d.store_id = l.store_id
                     AND NOT d.demo AND d.stat_date >= ?::date - 7 AND d.cost > 0)
          OR EXISTS (SELECT 1 FROM tiktok_ttam_daily t
                   WHERE t.brand_user_id = l.brand_user_id AND t.advertiser_id = l.advertiser_id
                     AND NOT t.demo AND t.stat_date >= ?::date - 7 AND t.spend > 0)) AS spend7,
         EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d
                  WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id AND d.store_id = l.store_id
                    AND NOT d.demo AND d.promotion_type = 'LIVE' AND d.stat_date >= ?::date - 1 AND d.cost > 0) AS spend1,
         EXISTS (SELECT 1 FROM tiktok_live_rooms r
                  WHERE r.brand_user_id = l.brand_user_id AND r.advertiser_id = l.advertiser_id AND r.store_id = l.store_id
                    AND NOT r.demo AND r.live_status = 'ONGOING' AND r.launched_at >= ?::date - 1
                    AND r.launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours') AS ongoing,
         EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d
                   JOIN tiktok_shop_lives s ON s.brand_user_id = d.brand_user_id
                    AND lower(ltrim(s.creator_username, '@')) = lower(ltrim(d.tt_account_name, '@'))
                  WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id AND d.store_id = l.store_id
                    AND NOT d.demo AND d.promotion_type = 'LIVE' AND d.tt_account_name IS NOT NULL
                    AND d.stat_date >= ?::date - 90
                    AND NOT s.demo AND s.ended_at IS NULL AND s.stat_date >= ?::date - 1
                    AND s.started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours') AS shop_live
         FROM tiktok_ads_links l
        WHERE l.brand_user_id = ? AND l.selected AND l.store_id <> ''`
    )
    .all<Activity & { advertiser_id: string; store_id: string }>(today, today, today, today, today, today, bid);
  return new Map(rows.map((r) => [`${r.advertiser_id}|${r.store_id}`, r]));
}

async function markPolled(bid: number, links: Link[]) {
  if (!links.length) return;
  await db
    .prepare(
      `UPDATE tiktok_ads_links SET last_polled_at = now()
        WHERE brand_user_id = ? AND advertiser_id || '|' || store_id = ANY(string_to_array(?, ','))`
    )
    .run(bid, links.map((l) => `${l.advertiser_id}|${l.store_id}`).join(","));
}

async function syncReal(
  bid: number, token: string, st: SyncState, budgetMs: number, mode: SyncMode = "full", opts: SyncOpts = {}
) {
  const links = await db
    .prepare(
      `SELECT advertiser_id, advertiser_name, store_id, currency, timezone FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> ''
        ORDER BY gmv_max_available DESC, advertiser_name`
    )
    .all<Link>(bid);
  const rates = await rateMap(bid);
  const c: SyncCtx = { bid, token, deadline: Date.now() + budgetMs, errors: [], codes: [], rooms: 0, limited: false, fx: new Map(), tz: new Map() };
  for (const l of links) {
    c.tz.set(l.advertiser_id, tzOffsetHours(l.timezone));
    if (l.currency && l.currency !== HOME_CURRENCY && rates.has(l.currency))
      c.fx.set(l.advertiser_id, { currency: l.currency, per_myr: rates.get(l.currency)! });
  }
  // Never store another currency's figures as RM: no rate → that account is skipped.
  const usable = links.filter((l) => !l.currency || l.currency === HOME_CURRENCY || c.fx.has(l.advertiser_id));
  links.splice(0, links.length, ...usable);

  const now = nowMYT();
  const today = ymd(now);
  const yest = addDays(today, -1);
  // TTAM-only accounts (no shop): same currency rule — no rate → skipped, never stored as RM.
  const ttam = (await ttamOnlyLinks(bid, today).catch(() => [] as TtamLink[])).filter((a) => {
    c.tz.set(a.advertiser_id, tzOffsetHours(a.timezone));
    if (a.currency && a.currency !== HOME_CURRENCY && rates.has(a.currency))
      c.fx.set(a.advertiser_id, { currency: a.currency, per_myr: rates.get(a.currency)! });
    return !a.currency || a.currency === HOME_CURRENCY || c.fx.has(a.advertiser_id);
  });
  if (!links.length && !ttam.length) return c;
  const set = (sql: string, ...args: unknown[]) =>
    db.prepare(`UPDATE tiktok_ads_connections SET ${sql} WHERE brand_user_id = ?`).run(...args, bid);

  // Lanes (see linkActivity). If the activity read fails, every account counts as active (old behaviour).
  const act = await linkActivity(bid, today).catch(() => null);
  const actOf = (l: Link) => act?.get(`${l.advertiser_id}|${l.store_id}`);
  const hot = (l: Link) => { const x = actOf(l); return !x || x.spend1 || x.ongoing || x.shop_live; };
  const onAir = (l: Link) => { const x = actOf(l); return !x || x.ongoing || x.shop_live; };
  const fast = (l: Link) => { const x = actOf(l); return !x || x.spend7 || x.ongoing || x.shop_live || x.poll_due; };

  // "live" (LIVE Sekarang refresh / 2-minute on-air pass): ONE room report per ad account with a LIVE
  // on air (every account when the brand pressed Refresh), for the LIVE campaigns of that account
  // that are active today or promote the on-air TikTok account (liveCamps, from the DB). Campaign
  // totals and LIVE hours come with the full sync (every 10 min while on air).
  if (mode === "live") {
    const ls = opts.force ? links.filter(hot) : links.filter(onAir);
    for (const l of ls) {
      if (c.limited || left(c) < 4000) break;
      const camps = await liveCamps(bid, l, today).catch(() => [] as [string, CampInfo][]);
      if (camps.length) await step(c, "Room LIVE", () => pullRoomsMulti(c, l, camps, today, today));
    }
    return c;
  }
  if (mode === "repair") {
    if (links.length) await runRepair(c, links, today);
    return c;
  }
  // "history" (own cron slot): the whole budget goes to the 90-day backfill — with many linked ad
  // accounts the regular pass leaves it almost no time.
  // It also checks creative status / attributes first (pairs not checked today, capped at ~18 s):
  // after the regular pass over many ad accounts there is rarely time left for them.
  if (mode === "history") {
    // The slot's creative backlog drain pass: nothing else.
    if (opts.drainOnly) {
      if (links.length && opts.drainMs) await drainCreBacklog(c, links, opts.drainMs).catch(() => null);
      return c;
    }
    // Gap re-pull first (its hours: settings gap_repull_hours, one brand at a time): it needs this run's time more than the extras below.
    if (links.length)
      c.gapRan = await pullGap(c, links, today).catch((e) => {
        c.errors.push(`Tarik semula jurang: ${String(e?.message || e).slice(0, 120)}`);
        return true;
      });
    // Avatars first: ~2 calls a day, and this slot has time once the backfill is done.
    if (links.length) await syncAvatars(c, links).catch(() => null);
    // Base ROI target / promotion days of enabled Target-ROI campaigns (lib/campInfo.ts), slowly.
    await refreshCampInfo(c).catch(() => null);
    if (links.length) await syncCreativeAttrs(c, 40, { staleOnly: true, until: Date.now() + Math.min(18_000, budgetMs / 2), reserve: 4000 });
    if (ttam.some((a) => !a.history_done)) await pullTtamOnly(c, ttam.filter((a) => !a.history_done), today, { recent: () => false, week: false });
    if (st.history_status !== "done" && st.history_now) await pullHistory(c, links, st, today, set);
    // First-sync progress samples (Sambungan bars' measured ETA) — never fails the run.
    await recordSyncSample(c.bid, st.history_status !== "done" ? ["creatives", "ads"] : ["creatives"]).catch(() => null);
    return c;
  }

  if (st.deep_due) await pruneRuleData(bid).catch(() => null);

  // 1) Every run: yesterday..today for the accounts in the fast lane or due their hourly poll
  //    (+ deep pass once an hour).
  const hourlyDays = now.getUTCHours() < 3 ? [yest, today] : [today];
  const ls = opts.force ? links : links.filter(fast);
  const fp0 = await changeTotals(bid, yest, today);
  const ok = await pullWindow(c, ls, yest, today, { rooms: true, hourlyDays, deep: st.deep_due, backfill: false, earlyStop: true });
  const fp1 = await changeTotals(bid, yest, today);
  // Totals moved in a way that matters: the dispatcher keeps this brand on the 15-min cadence for 30 min.
  if (fp0 && fp1 && meaningfulChange(fp0, fp1)) await set("last_change_at = now()").catch(() => null);
  if (!c.limited) await markPolled(bid, ls);
  if (ttam.length)
    await pullTtamOnly(c, ttam, today, { recent: (a) => !!opts.force || st.deep_due || a.spend7, week: st.week_due });
  if (st.deep_due) {
    if (ok) {
      await syncCreativeAttrs(c);
      await set("last_deep_sync_at = now()");
    }
    // Leak guard: a pass that never finishes would be due again on every run (see deep_due's back-off).
    await recordSync(bid, "gmvmax", "deep", { ok, error: ok ? null : "Pas produk & kreatif tidak siap (masa tamat atau dihadkan TikTok)" });
  }
  // 2) History: walk back 90 days per linked ad account (each keeps its own cursor), before the
  //    posts snapshot so a busy run still moves it forward.
  //    It queues in the history tier (behind LIVE and every brand's regular sync), not this run's sync tier.
  if (st.history_status !== "done" && st.history_now && left(c) > 12000)
    await withTtContext(bid, "history", Math.max(0, c.deadline - Date.now()), () => pullHistory(c, links, st, today, set));

  // 3) Once a day: re-pull day-7..day-1 so late attribution / net cost settle (ending at day-1,
  //    not day-2, so a LIVE that crossed midnight into yesterday is inside one window whole).
  if (st.week_due && left(c) > 15000) {
    // Every ticked account, idle ones too (their daily check); every room page.
    const WEEK: PullOpts = { rooms: true, hourlyDays: [], deep: true, backfill: false, prodMulti: true };
    const end = addDays(today, -1);
    // A brand whose 7-day re-pull did not fit one run (SKIN1004: "Kreatif: masa tamat" every night)
    // goes day by day and keeps its place, so each run moves it on instead of starting over. Once a
    // brand needed it, it stays day by day (week_anchor kept); the others keep the one-shot window.
    const byDay = st.week_anchor != null || Number(st.week_fails) > 0;
    if (!byDay) {
      const ok2 = await pullWindow(c, links, addDays(today, -7), end, WEEK);
      if (ok2) await set("last_week_sync_at = now()");
      await recordSync(bid, "gmvmax", "week", { ok: ok2, error: ok2 ? null : "Tarik semula 7 hari tidak siap (masa tamat atau dihadkan TikTok)" });
    } else {
      let cur = st.week_anchor === today && st.week_cursor ? st.week_cursor : addDays(today, -7);
      let moved = 0;
      while (cur <= end && !c.limited && left(c) > 15000) {
        // The day and the next (to day-1): a LIVE that crossed midnight is read whole, so its room
        // figures may still be replaced (a window cutting it can only raise them). Every other
        // report is per day, so the overlap just writes the same rows again.
        const ok = await pullWindow(c, links, cur, cur < end ? addDays(cur, 1) : end, WEEK);
        if (!ok) break;
        cur = addDays(cur, 1);
        moved++;
        await set("week_cursor = ?::date, week_anchor = ?::date", cur, today);
      }
      const done = cur > end;
      if (done) await set("last_week_sync_at = now(), week_cursor = NULL, week_anchor = ?::date", today);
      // Progress without finishing is not a failure (no back-off): the next run goes on from cur.
      await recordSync(bid, "gmvmax", "week", done ? { ok: true }
        : moved > 0 ? { ok: true, error: `Tarik semula 7 hari: ${moved} hari siap, sambung dari ${cur} (masa tamat)` }
        : { ok: false, error: "Tarik semula 7 hari tidak siap (masa tamat atau dihadkan TikTok)" });
    }
  }
  if (links.length && left(c) > 15000) await syncAvatars(c, links).catch(() => null);
  if (links.length && left(c) > 15000) await syncPosts(c, links, today);
  return c;
}

/**
 * Creator avatars for the LIVE cards / report rows: profile_image of every identity that
 * /gmv_max/identity/get/ returns for the brand's shops (affiliates authorised to the BC + the
 * shop's own accounts), keyed by lower(user_name). Only the URL is kept, never the image. The
 * URL is signed and expires after ~48 h, so it is re-read once a night (00:00–07:00 MYT), or after
 * 40 h whatever the hour (3 h after an error).
 * One store/list + one identity/get per shop — every ad account of a shop sees the same list.
 */
/**
 * The GMV Max report gives a campaign's roas_bid as TikTok's promotion-days ADJUSTED target on a promotion day;
 * the lists and the LIVE wall show / edit the base one (lib/campInfo.ts). Read /campaign/gmv_max/info/ for
 * enabled Target-ROI campaigns whose entry is missing or older than 12 h: ≤20 a run, most stale first
 * (≈2 reads per campaign a day; the wall, the settings dialog and our own writes refresh it in between).
 */
async function refreshCampInfo(c: SyncCtx) {
  // Ad accounts whose token may not read campaign info (40001) are left out until the marker expires or the brand
  // reconnects; a campaign whose read failed otherwise waits 12 h (lib/campInfo).
  const denied = await infoDeniedSet(c.bid).catch(() => new Set<string>());
  const due = await db
    .prepare(
      `SELECT x.advertiser_id, x.campaign_id FROM (
         SELECT DISTINCT ON (campaign_id) campaign_id, advertiser_id, operation_status, bid_type
           FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND NOT demo AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 2
          ORDER BY campaign_id, stat_date DESC) x
         LEFT JOIN ads_account_cache k
           ON k.brand_user_id = ? AND k.advertiser_id = x.advertiser_id || ':cinfo:' || x.campaign_id
        LEFT JOIN ads_account_cache e
           ON e.brand_user_id = ? AND e.advertiser_id = x.advertiser_id || ':cinfo_err:' || x.campaign_id
        WHERE x.operation_status = 'ENABLE' AND x.bid_type IS DISTINCT FROM 'NO_BID'
          AND (k.fetched_at IS NULL OR k.fetched_at < now() - interval '12 hours')
          AND (e.fetched_at IS NULL OR e.fetched_at < now() - interval '12 hours')
          AND NOT (x.advertiser_id = ANY(?::text[]))
        ORDER BY k.fetched_at NULLS FIRST
        LIMIT 20`
    )
    .all<{ advertiser_id: string; campaign_id: string }>(c.bid, c.bid, c.bid, `{${[...denied].map((a) => `"${a}"`).join(",")}}`);
  const deniedNow = new Set<string>();
  let read = 0;
  for (const r of due) {
    if (deniedNow.has(r.advertiser_id)) continue;
    if (left(c) < 6000) break;
    try {
      const d = await ttFetch("/campaign/gmv_max/info/", { token: c.token, bigIntSafe: true, query: { advertiser_id: r.advertiser_id, campaign_id: r.campaign_id } });
      await putInfo(c.bid, r.advertiser_id, r.campaign_id, readInfo(d));
      read += 1;
    } catch (e) {
      if (isRateErr(e)) { c.limited = true; break; }
      if (isInfoDenied(e)) {
        deniedNow.add(r.advertiser_id);
        await markInfoDenied(c.bid, r.advertiser_id, String((e as Error)?.message || e)).catch(() => null);
      } else {
        await markInfoError(c.bid, r.advertiser_id, r.campaign_id, String((e as Error)?.message || e)).catch(() => null);
      }
    }
  }
  // Admin-only note (Kesihatan Sync "Info kempen"): Amaran while TikTok refuses it, OK again once a read works.
  // Never a brand notice, never an alert, never resolves one (noResolve).
  if (deniedNow.size) {
    const n = new Set([...denied, ...deniedNow]).size;
    await recordSync(c.bid, "gmvmax", "cinfo", {
      ok: true, noResolve: true,
      error: `Info kempen: tiada kebenaran (40001) — ${n} akaun iklan; sambung semula diperlukan untuk Base ROI, hari promosi dan bajet automatik`,
    });
  } else if (read && !denied.size) {
    const h = await db
      .prepare("SELECT partial FROM sync_health WHERE brand_user_id = ? AND source = 'gmvmax' AND job = 'cinfo'")
      .get<{ partial: boolean }>(c.bid)
      .catch(() => null);
    if (h?.partial) await recordSync(c.bid, "gmvmax", "cinfo", { ok: true, noResolve: true, error: null });
  }
}

async function syncAvatars(c: SyncCtx, links: Link[]) {
  const st = await db
    .prepare(
      `SELECT CASE WHEN NOT ok THEN checked_at > now() - interval '3 hours'
              ELSE checked_at > now() - interval '40 hours'
                   AND ((checked_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                        OR EXTRACT(HOUR FROM now() AT TIME ZONE 'Asia/Kuala_Lumpur') >= 7) END AS fresh
         FROM brand_avatar_sync WHERE brand_user_id = ?`
    )
    .get<{ fresh: boolean }>(c.bid);
  if (st?.fresh) return;
  const byStore = new Map<string, Link[]>();
  for (const l of links) byStore.set(l.store_id, [...(byStore.get(l.store_id) ?? []), l]);
  const found = new Map<string, { u: string; n: string | null; url: string }>();
  let okStores = 0;
  let lastErr: string | null = null;
  for (const [store, ls] of byStore) {
    for (const l of ls.slice(0, 3)) {
      if (left(c) < 8000) break;
      try {
        const s = (await listGmvMaxStores(c.token, l.advertiser_id)).find((x) => x.store_id === store);
        if (s && !s.is_gmv_max_available) continue;
        const ids = await getGmvMaxIdentities(c.token, l.advertiser_id, store, s?.store_authorized_bc_id ?? null);
        for (const i of ids) {
          const u = acct(i.user_name)?.replace(/^@/, "").toLowerCase();
          const url = typeof i.profile_image === "string" && /^https:\/\//.test(i.profile_image) ? i.profile_image : null;
          if (u && url && !found.has(u)) found.set(u, { u, n: i.display_name ? String(i.display_name).slice(0, 120) : null, url });
        }
        okStores++;
        break;
      } catch (e: any) {
        lastErr = (e instanceof TikTokError ? `${e.message} (kod ${e.code})` : String(e?.message || e)).slice(0, 300);
      }
    }
  }
  const rows = [...found.values()];
  if (rows.length) {
    await db
      .prepare(
        `INSERT INTO brand_creator_avatars (brand_user_id, username, display_name, image_url, fetched_at)
         SELECT ?, x.u, x.n, x.url, now() FROM json_to_recordset(?::text::json) AS x(u text, n text, url text)
         ON CONFLICT (brand_user_id, username) DO UPDATE
           SET display_name = EXCLUDED.display_name, image_url = EXCLUDED.image_url, fetched_at = EXCLUDED.fetched_at`
      )
      .run(c.bid, dbJson(rows));
  }
  // Links past their ~48 h life only break images — drop them.
  await db.prepare(`DELETE FROM brand_creator_avatars WHERE brand_user_id = ? AND fetched_at < now() - interval '2 days'`).run(c.bid);
  await db
    .prepare(
      `INSERT INTO brand_avatar_sync (brand_user_id, checked_at, ok, avatars, error) VALUES (?, now(), ?, ?, ?)
       ON CONFLICT (brand_user_id) DO UPDATE
         SET checked_at = now(), ok = EXCLUDED.ok, avatars = EXCLUDED.avatars, error = EXCLUDED.error`
    )
    .run(c.bid, okStores > 0, rows.length, okStores > 0 ? null : lastErr ?? "Tiada kedai GMV Max");
}

/**
 * One history step per linked ad account while time is left. A chunk is
 * CHUNK_DAYS days; one that does not finish in the run's time is halved next
 * time (down to 1 day), and a single day that still does not fit twice is
 * kept as pulled so far and passed — so the history can never get stuck.
 */
async function pullHistory(
  c: SyncCtx, links: Link[], st: SyncState, today: string,
  set: (sql: string, ...args: unknown[]) => Promise<unknown>
) {
  const target = st.history_from ?? addDays(today, -HISTORY_DAYS);
  const hourFloor = addDays(today, -HOURLY_HISTORY_DAYS);
  const upd = (h: { advertiser_id: string; store_id: string }, sql: string, ...args: unknown[]) =>
    db.prepare(`UPDATE tiktok_ads_links SET ${sql} WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?`)
      .run(...args, c.bid, h.advertiser_id, h.store_id);
  let open = 0;
  // A pair whose campaign step failed waits for the next run (not retried pass after pass in this one).
  const campFailed = new Set<string>();
  // Passes over the open links (one chunk each) while time is left.
  for (let pass = 0; pass < 30; pass++) {
  const todo = await db
    .prepare(
      `SELECT advertiser_id, store_id, to_char(history_cursor, 'YYYY-MM-DD') AS cursor, history_chunk, history_fails
         FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> '' AND NOT history_done
        ORDER BY history_chunk DESC, gmv_max_available DESC, history_cursor DESC NULLS FIRST`
    )
    .all<{ advertiser_id: string; store_id: string; cursor: string | null; history_chunk: number; history_fails: number }>(c.bid);
  // Healthy (full-chunk) accounts first: a heavy account whose chunk TikTok made us halve to 1 day
  // would otherwise eat every run's budget and leave the light accounts' history frozen.
  open = todo.length;
  if (!open || left(c) < 12000) break;
  for (const h of todo) {
    const l = links.find((x) => x.advertiser_id === h.advertiser_id && x.store_id === h.store_id);
    if (!l) continue; // e.g. its currency has no rate any more
    if (campFailed.has(`${h.advertiser_id}:${h.store_id}`)) continue;
    if (left(c) < 12000) break;
    const end = h.cursor ? addDays(h.cursor, -1) : addDays(today, -2);
    if (end < target) { await upd(h, "history_done = true"); open--; continue; }
    const chunk = Math.min(CHUNK_DAYS, Math.max(1, Number(h.history_chunk) || CHUNK_DAYS));
    const start = addDays(end, -(chunk - 1)) < target ? target : addDays(end, -(chunk - 1));
    const hourly: string[] = [];
    for (let d = end; d >= start; d = addDays(d, -1)) if (d >= hourFloor) hourly.push(d);
    c.campFail = false;
    const ok = await pullWindow(c, [l], start, end, { rooms: true, hourlyDays: hourly, deep: true, backfill: true, prodMulti: true });
    // Refused for rate (TikTok, or no turn in the shared budget): keep this chunk as it is and stop;
    // it is pulled again next run. (Before, the cursor moved on and the chunk stayed incomplete.)
    if (c.limited) break;
    // Campaign rows not read (any other error): the chunk stays too, next run reads it again. Before
    // 23-12-2026 the cursor moved on and the window was marked done with nothing stored.
    if (c.campFail) {
      campFailed.add(`${h.advertiser_id}:${h.store_id}`);
      c.errors.push(`Sejarah ${l.advertiser_name ?? l.advertiser_id} ${start}: kempen tidak dibaca, cuba semula`);
      continue;
    }
    if (ok || (chunk === 1 && h.history_fails >= 2)) {
      if (!ok) c.errors.push(`Sejarah ${l.advertiser_name ?? l.advertiser_id} ${start}: sebahagian sahaja (masa tamat)`);
      const done = start <= target;
      await upd(h, "history_cursor = ?::date, history_done = ?, history_fails = 0", start, done);
      if (done) open--;
    } else if (chunk > 1) {
      await upd(h, "history_chunk = ?, history_fails = 0", Math.floor(chunk / 2));
    } else {
      await upd(h, "history_fails = history_fails + 1");
    }
  }
  if (c.limited || left(c) < 12000) break;
  if (campFailed.size && todo.every((h) => campFailed.has(`${h.advertiser_id}:${h.store_id}`))) break;
  }
  await set("history_status = ?", open > 0 ? "running" : "done");
}

/* ── Gap re-pull (23-12-2026) ─────────────────────────────────────────
 * Brands connected on 15-12-2026 had their 90-day history marked done with nothing before their first
 * chunk: that code counted a window TikTok refused for rate as done (fixed 17-12-2026, 6112623).
 * Brands listed in settings `gap_repull_queue` (comma list, in order) are read again, ONE brand at a
 * time (the first unfinished one): from the oldest held day of every ticked pair back to history_from —
 * campaigns, rooms, LIVE by hour (last 30 days), products and TTAM, never creatives (they follow in their
 * own day slices). History lane only, never at database level amber or worse, in the hours of settings
 * `gap_repull_hours` ("0-6" = 00:00–06:59 MYT, the default; "all" = any hour; "a-b" = hours a..b MYT).
 * Outside 00:00–06:59 no gap chunk starts within ±5 min of :00 or :30 MYT (the WhatsApp report slots).
 * State per brand in `gap_repull:<bid>` (a cursor per pair), saved after every chunk: a brand cut off
 * by the hours or by amber goes on at the next allowed run. Every write is an upsert on the table key, so a chunk
 * read twice leaves no duplicate.
 * No brand blocks the queue (23-12-2026):
 *   1. a ticked pair that never held a campaign row is read only if TikTok's cost report shows spend in its gap
 *      (one advertiser × day check, LIVE + PRODUCT); cost 0 → done, "tiada kempen";
 *   2. a pair whose campaign step (or that check) failed in GAP_MAX_CAMPFAIL_RUNS runs in a row is given up,
 *      its remaining days listed in `partial` with the last error;
 *   3. a pair no longer ticked is done (listed in `skipped`);
 *   4. a queued brand with no usable connection is marked finished with `skipped_reason`.
 * Each brand has its own Kesihatan Sync row (job "gap"): every failed run, a give-up or a skip, and how it ended.
 */
const GAP_QUEUE_KEY = "gap_repull_queue";
const gapKey = (bid: number) => `gap_repull:${bid}`;
const GAP_CHUNK = 7;
/** A day that timed out this many times at a 1-day chunk is given up (listed in `partial`, never hidden). */
const GAP_MAX_FAILS = 3;
/** Rule 2: a pair whose campaign step (or cost check) failed in this many runs in a row is given up (6 = one hour). */
const GAP_MAX_CAMPFAIL_RUNS = 6;
export type GapPair = {
  cursor: string | null; chunk: number; fails: number; done: boolean;
  /** Rule 1: the pair never held a campaign row — TikTok's cost over the gap is checked once before it is walked. */
  check?: boolean;
  /** Rule 2: runs in a row whose campaign step (or cost check) failed. */
  campfails?: number;
  /** Why the pair ended other than by reaching `from`, or what its check found. */
  note?: string;
  /** Seconds per day of the pair's last good chunk: a chunk is sized to the run's time left (never persisted smaller). */
  spd?: number;
};
export type GapState = {
  from: string; pairs: Record<string, GapPair>; partial: string[]; chunks: number;
  started_at: string; finished_at: string | null; last: string | null;
  /** Rules 1 and 3: pairs ended without reading their gap ("<pair> <why>"). */
  skipped?: string[];
  /** Rule 4: the whole brand was passed over (it never blocks the brands after it). */
  skipped_reason?: string | null;
};
const GAP_HOURS_KEY = "gap_repull_hours";
/** Hours (MYT, inclusive) the gap re-pull may run in: settings gap_repull_hours, default "0-6". */
async function gapHours(): Promise<[number, number]> {
  const v = ((await getSetting(GAP_HOURS_KEY).catch(() => null)) ?? "").trim().toLowerCase();
  if (v === "all") return [0, 23];
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(v);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a <= 23 && b <= 23 && a <= b) return [a, b];
  }
  return [0, 6];
}
/** May a gap chunk start now? Inside the hours, and outside 00:00–06:59 never within ±5 min of :00 / :30 MYT. */
function gapOpen(h: [number, number]): boolean {
  const t = new Date(Date.now() + 8 * 3_600_000);
  const hour = t.getUTCHours(), min = t.getUTCMinutes();
  if (hour < h[0] || hour > h[1]) return false;
  const nearSlot = min >= 55 || min <= 5 || (min >= 25 && min <= 35);
  return hour < 7 || !nearSlot;
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

async function readGap(bid: number): Promise<GapState | null> {
  try {
    const raw = await getSetting(gapKey(bid));
    return raw ? (JSON.parse(raw) as GapState) : null;
  } catch {
    return null;
  }
}
const saveGap = (bid: number, s: GapState) => setSetting(gapKey(bid), JSON.stringify(s));

/** Rule 4: why a queued brand cannot be read again (no connection, no token, nothing ticked, no data), or null. */
async function gapUnusable(bid: number): Promise<string | null> {
  const r = await db
    .prepare(
      `SELECT c.access_token_enc IS NOT NULL AS token, c.history_from IS NOT NULL AS hf,
              (SELECT COUNT(*)::int FROM tiktok_ads_links l WHERE l.brand_user_id = c.brand_user_id AND l.selected AND l.store_id <> '') AS links,
              EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d WHERE d.brand_user_id = c.brand_user_id AND NOT d.demo) AS held
         FROM tiktok_ads_connections c WHERE c.brand_user_id = ? AND NOT c.demo`
    )
    .get<{ token: boolean; hf: boolean; links: number; held: boolean }>(bid);
  if (!r) return "tiada sambungan GMV Max";
  if (!r.token) return "sambungan terputus (perlu sambung semula)";
  if (!r.hf) return "tiada tarikh mula sejarah";
  if (!Number(r.links)) return "tiada akaun iklan & kedai ditanda";
  if (!r.held) return "tiada data kempen disimpan";
  return null;
}

/** Rule 4: mark the brand finished as skipped, with its own Kesihatan Sync line, so the queue moves on. */
async function gapSkip(bid: number, s: GapState | null, why: string) {
  const now = new Date().toISOString();
  await saveGap(bid, {
    from: s?.from ?? "", pairs: s?.pairs ?? {}, partial: s?.partial ?? [], chunks: s?.chunks ?? 0,
    started_at: s?.started_at ?? now, finished_at: now, last: s?.last ?? null, skipped: s?.skipped ?? [], skipped_reason: why,
  });
  await recordSync(bid, "gmvmax", "gap", { ok: false, error: `Tarik semula jurang dilangkau: ${why}` });
}

/** The brand whose gap is read now: the first in the queue that has not finished (an unusable one is skipped). */
export async function gapActiveBrand(): Promise<number | null> {
  const q = ((await getSetting(GAP_QUEUE_KEY).catch(() => null)) ?? "")
    .split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
  for (const bid of q) {
    const s = await readGap(bid);
    if (s?.finished_at) continue;
    const why = await gapUnusable(bid).catch(() => null);
    if (!why) return bid;
    await gapSkip(bid, s, why).catch(() => null);
  }
  return null;
}

/** First run of a brand: each ticked pair starts at its oldest held campaign day. A pair that never held one starts
 *  at the brand's oldest day and is checked first (rule 1). Gap mode only: the 90-day history walk is not touched. */
async function initGap(bid: number, links: Link[]): Promise<GapState | null> {
  const conn = await db
    .prepare("SELECT to_char(history_from, 'YYYY-MM-DD') AS f FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ f: string | null }>(bid);
  const first = await db
    .prepare(
      `SELECT advertiser_id, store_id, to_char(MIN(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND NOT demo GROUP BY advertiser_id, store_id`
    )
    .all<{ advertiser_id: string; store_id: string; d: string }>(bid);
  const brandFirst = first.map((r) => r.d).sort()[0] ?? null;
  if (!conn?.f || !brandFirst) return null;
  const pairs: Record<string, GapPair> = {};
  for (const l of links) {
    const own = first.find((r) => r.advertiser_id === l.advertiser_id && r.store_id === l.store_id)?.d ?? null;
    const cursor = own ?? brandFirst;
    pairs[`${l.advertiser_id}:${l.store_id}`] = { cursor, chunk: GAP_CHUNK, fails: 0, done: cursor <= conn.f, ...(own ? {} : { check: true }) };
  }
  return { from: conn.f, pairs, partial: [], chunks: 0, started_at: new Date().toISOString(), finished_at: null, last: null, skipped: [] };
}

/** Rule 1: TikTok's GMV Max cost (LIVE + PRODUCT, advertiser × day, ≤30-day windows) for a pair over [from, to].
 *  Reads only. A rate refusal stops the run (retried later); any other error counts as a failed campaign step. */
async function gapCostCheck(c: SyncCtx, l: Link, from: string, to: string): Promise<{ r: "zero" | "cost" | "limited" | "fail"; cost: number; calls: number; error?: string }> {
  let cost = 0, calls = 0;
  const perMyr = c.fx.get(l.advertiser_id)?.per_myr ?? 1;
  try {
    for (const type of ["LIVE", "PRODUCT"] as const)
      for (const [s, e] of windows(from, to, 30)) {
        calls++;
        const list = await reportAll(c.token, {
          advertiser_id: l.advertiser_id, store_ids: [l.store_id], start_date: s, end_date: e,
          dimensions: ["advertiser_id", "stat_time_day"], metrics: ["cost"],
          filtering: { gmv_max_promotion_types: [type] },
        });
        for (const r of list) cost += num(r.metrics?.cost) / perMyr;
      }
  } catch (e: any) {
    if (isRateErr(e)) {
      c.limited = true;
      if (e?.code === DAILY_PAUSE_CODE) c.paused = true;
      return { r: "limited", cost, calls };
    }
    if (typeof e?.code === "number" && e.code) c.codes.push(e.code);
    return { r: "fail", cost, calls, error: `semakan kos: ${String(e?.message || e).slice(0, 140)}` };
  }
  cost = Math.round(cost * 100) / 100;
  return { r: cost > 0 ? "cost" : "zero", cost, calls };
}

type GapStep = "done" | "ok" | "limited" | "campfail" | "time" | "nofit";
/** Time a chunk must leave over its measured need (the pull's own steps stop at 4–6 s left). */
const GAP_FIT_MARGIN_MS = 8000;
/**
 * One chunk of one pair, ending the day before its cursor (never a day already held). The caller saves.
 * Size: the pair's persisted size (p.chunk), cut for this run only to what fits the time left at the pair's last
 * measured seconds per day (p.spd); "nofit" = not even 1 day fits, the run stops with nothing changed. A good chunk
 * grows the persisted size x2 (max GAP_CHUNK); a time-out halves it for good only when the chunk had the run's full
 * budget (`first`), otherwise it changes nothing.
 */
async function gapChunk(c: SyncCtx, l: Link, p: GapPair, from: string, today: string, first = true): Promise<{ r: GapStep; start?: string; end?: string; days?: number; secs?: number }> {
  if (!p.cursor) { p.done = true; return { r: "done" }; }
  const end = addDays(p.cursor, -1);
  if (end < from) { p.done = true; return { r: "done" }; }
  const size = Math.min(GAP_CHUNK, Math.max(1, Number(p.chunk) || GAP_CHUNK));
  let chunk = size;
  const spd = Number(p.spd);
  if (spd > 0) {
    const fit = Math.floor((left(c) - GAP_FIT_MARGIN_MS) / (spd * 1000));
    if (fit < 1) return { r: "nofit" };
    chunk = Math.min(size, fit);
  }
  const start = addDays(end, -(chunk - 1)) < from ? from : addDays(end, -(chunk - 1));
  const days = daysBetween(start, end) + 1;
  const t0 = Date.now();
  const hourFloor = addDays(today, -HOURLY_HISTORY_DAYS);
  const hourly: string[] = [];
  for (let d = end; d >= start; d = addDays(d, -1)) if (d >= hourFloor) hourly.push(d);
  c.campFail = false;
  const ok = await pullWindow(c, [l], start, end, { rooms: true, hourlyDays: hourly, deep: true, backfill: true, prodMulti: true, noCreatives: true });
  if (c.limited) return { r: "limited", start, end };
  if (c.campFail) return { r: "campfail", start, end };
  const secs = Math.round((Date.now() - t0) / 100) / 10;
  if (ok) {
    p.cursor = start; p.fails = 0;
    p.spd = Math.round((secs / days) * 10) / 10;
    p.chunk = Math.min(GAP_CHUNK, size * 2);
    if (start <= from) p.done = true;
    return { r: "ok", start, end, days, secs };
  }
  if (first) {
    if (chunk > 1) p.chunk = Math.floor(chunk / 2);
    else p.fails++;
  }
  return { r: "time", start, end, days, secs };
}

/** Rule 2: one more run with the pair's campaign step (or cost check) failed; at GAP_MAX_CAMPFAIL_RUNS it is given up
 *  (its remaining days listed in `partial` with the last error). Every case is a Kesihatan Sync event. */
function gapCampFail(s: GapState, k: string, p: GapPair, label: string, err: string, events: string[]) {
  p.campfails = (p.campfails ?? 0) + 1;
  if (p.campfails < GAP_MAX_CAMPFAIL_RUNS) {
    events.push(`Tarik semula jurang ${label}: kempen tidak dibaca (${p.campfails}/${GAP_MAX_CAMPFAIL_RUNS}), cuba semula — ${err}`);
    return;
  }
  const upto = p.cursor ? addDays(p.cursor, -1) : s.from;
  s.partial.push(`${k} ${s.from}..${upto} dihentikan selepas ${p.campfails} larian gagal: ${err}`);
  p.done = true; p.check = false; p.note = `dihentikan: ${err}`;
  events.push(`Tarik semula jurang ${label}: dihentikan selepas ${p.campfails} larian gagal (${s.from}..${upto}) — ${err}`);
}

/** The gap re-pull's share of a history run (see above). Returns true when it read anything. */
async function pullGap(c: SyncCtx, links: Link[], today: string): Promise<boolean> {
  const hours = await gapHours();
  if (!gapOpen(hours)) return false;
  if ((await gapActiveBrand()) !== c.bid) return false;
  if (atLeast(await currentLevel(), "amber")) return false;
  let s = await readGap(c.bid);
  if (!s?.pairs) {
    s = await initGap(c.bid, links);
    if (!s) return false;
    await saveGap(c.bid, s);
  }
  // Its own Kesihatan Sync row (job "gap"): what went wrong in this run, and how the brand ended.
  const events: string[] = [];
  try {
    return await gapRun(c, s, links, today, events, hours);
  } finally {
    if (events.length) await recordSync(c.bid, "gmvmax", "gap", { ok: false, error: [...new Set(events)].join(" · ").slice(0, 300) });
  }
}

async function gapRun(c: SyncCtx, s: GapState, links: Link[], today: string, events: string[], hours: [number, number]): Promise<boolean> {
  s.skipped ??= [];
  // Rule 3: a pair no longer ticked ends here; its days stay as they are (recorded, not an error).
  const ticked = new Set(links.map((l) => `${l.advertiser_id}:${l.store_id}`));
  let unticked = false;
  for (const [k, p] of Object.entries(s.pairs))
    if (!p.done && !ticked.has(k)) {
      p.done = true; p.check = false; p.note = "tidak ditanda lagi";
      s.skipped.push(`${k} tidak ditanda lagi (kursor ${p.cursor ?? "-"})`);
      unticked = true;
    }
  if (unticked) await saveGap(c.bid, s);
  let ran = false;
  let chunked = false;
  const campFailed = new Set<string>();
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (const l of links) {
      const k = `${l.advertiser_id}:${l.store_id}`;
      const p = s.pairs[k];
      if (!p || p.done || campFailed.has(k)) continue; // a pair ticked after the start is the normal history's job
      if (c.limited || left(c) < 12000 || !gapOpen(hours)) break;
      if (atLeast(await currentLevel(), "amber")) { await saveGap(c.bid, s); return ran; }
      const label = l.advertiser_name ?? l.advertiser_id;
      if (p.check) {
        // Rule 1: a pair that never held a campaign row is read only if TikTok shows spend in its gap.
        const x = await gapCostCheck(c, l, s.from, p.cursor ? addDays(p.cursor, -1) : s.from);
        ran = true;
        if (x.r === "limited") { await saveGap(c.bid, s); return ran; }
        if (x.r === "fail") { campFailed.add(k); gapCampFail(s, k, p, label, x.error ?? "semakan kos gagal", events); }
        else {
          p.check = false; p.campfails = 0; moved = true;
          if (x.r === "zero") { p.done = true; p.note = "tiada kempen"; s.skipped.push(`${k} tiada kempen`); }
          else p.note = `ada spend ${x.cost} dalam jurang — dibaca`;
        }
        await saveGap(c.bid, s);
        continue;
      }
      const errs0 = c.errors.length;
      const x = await gapChunk(c, l, p, s.from, today, !chunked);
      if (x.r !== "done") chunked = true;
      ran = true;
      if (x.r === "nofit") { await saveGap(c.bid, s); return ran; }
      if (x.r === "limited") { await saveGap(c.bid, s); return ran; }
      if (x.r === "campfail") {
        campFailed.add(k);
        const last = c.errors.slice(errs0).reverse().find((e) => e.startsWith("Kempen")) ?? "kempen tidak dibaca";
        gapCampFail(s, k, p, label, `${x.start}..${x.end}: ${last}`, events);
      }
      if (x.r === "time" && p.chunk <= 1 && p.fails >= GAP_MAX_FAILS && p.cursor) {
        // One day that never fits the run's time: say so, and go on (campaign rows are read first, so they are in).
        const day = addDays(p.cursor, -1);
        s.partial.push(`${k} ${day}`);
        events.push(`Tarik semula jurang ${label} ${day}: sebahagian sahaja (masa tamat)`);
        p.cursor = day; p.fails = 0;
        if (day <= s.from) p.done = true;
      }
      if (x.r === "ok") { s.chunks++; s.last = `${k} ${x.start}..${x.end} (${x.days}h, ${x.secs}s)`; p.campfails = 0; moved = true; }
      await saveGap(c.bid, s);
    }
    if (!moved || c.limited || left(c) < 12000) break;
  }
  if (!s.finished_at && Object.values(s.pairs).every((p) => p.done)) {
    s.finished_at = new Date().toISOString();
    await saveGap(c.bid, s);
    // The end stays on the brand's "gap" row: red with what is missing, or green.
    if (s.partial.length) events.push(`Tarik semula jurang siap, ${s.partial.length} bahagian tidak lengkap: ${s.partial.slice(0, 3).join("; ")}`);
    else await recordSync(c.bid, "gmvmax", "gap", { ok: true });
    // Its creatives for the re-read days now have their campaign and product ids: seed the creative backlog.
    await seedCreBacklog(c.bid).catch(() => null);
    // The re-read days changed after their spend check: re-check them (lib/reconRedo.ts).
    await queueRedo(c.bid, s.from, today);
  }
  return ran;
}

/**
 * Admin probe: what the gap would do for a brand, with NOTHING written. Every pair with its action; every
 * never-held pair's cost check (TikTok reads); the chunks left. Unless chunk=false, also one gap chunk of the
 * first open pair (rows counted per table), then the same chunk with the campaign step made to fail.
 * The state is read (or built) but never saved.
 */
export async function gapDryRun(bid: number, token: string, budgetMs = 45_000, o: { chunk?: boolean } = {}) {
  const links = await db
    .prepare(
      `SELECT advertiser_id, advertiser_name, store_id, currency, timezone FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> '' ORDER BY gmv_max_available DESC, advertiser_name`
    )
    .all<Link>(bid);
  const rates = await rateMap(bid);
  const ctx = (): SyncCtx => {
    const c: SyncCtx = { bid, token, deadline: Date.now() + budgetMs / 2, errors: [], codes: [], rooms: 0, limited: false, fx: new Map(), tz: new Map(), dry: {} };
    for (const l of links) {
      c.tz.set(l.advertiser_id, tzOffsetHours(l.timezone));
      if (l.currency && l.currency !== HOME_CURRENCY && rates.has(l.currency)) c.fx.set(l.advertiser_id, { currency: l.currency, per_myr: rates.get(l.currency)! });
    }
    return c;
  };
  const unusable = await gapUnusable(bid).catch(() => null);
  const saved = await readGap(bid);
  const s = saved?.pairs ? saved : await initGap(bid, links);
  if (!s) return { error: "Tiada data kempen disimpan untuk brand ini.", unusable };
  const today = ymd(nowMYT());
  const cc = ctx();
  let checkCalls = 0, chunksLeft = 0;
  const pairs: Record<string, unknown>[] = [];
  for (const l of links) {
    const k = `${l.advertiser_id}:${l.store_id}`;
    const p = s.pairs[k];
    if (!p) { pairs.push({ pair: k, name: l.advertiser_name, action: "ditanda selepas mula — sejarah biasa" }); continue; }
    const row: Record<string, unknown> = { pair: k, name: l.advertiser_name, cursor: p.cursor, done: p.done, note: p.note ?? null };
    let walk = !p.done;
    if (p.check && !p.done) {
      row.never_held = true;
      if (cc.limited) { row.check = "not run (rate)"; walk = false; }
      else {
        const x = await gapCostCheck(cc, l, s.from, p.cursor ? addDays(p.cursor, -1) : s.from);
        checkCalls += x.calls;
        Object.assign(row, { check: x.r, cost: x.cost, check_calls: x.calls, check_error: x.error ?? null });
        walk = x.r === "cost";
      }
    }
    const days = walk && p.cursor ? Math.max(0, daysBetween(s.from, addDays(p.cursor, -1)) + 1) : 0;
    row.chunks_left = Math.ceil(days / GAP_CHUNK);
    row.action = p.done ? "done" : !p.check ? "walk" : walk ? "check: ada spend → dibaca" : row.check === "zero" ? "check: tiada kempen → done" : "check: cuba semula";
    chunksLeft += Number(row.chunks_left);
    pairs.push(row);
  }
  const summary = {
    from: s.from, state_saved: !!saved?.pairs, finished_at: s.finished_at ?? null, skipped_reason: s.skipped_reason ?? null, unusable,
    pairs_total: pairs.length, pairs_walked: pairs.filter((r) => Number(r.chunks_left) > 0).length,
    pairs_ended: pairs.filter((r) => Number(r.chunks_left) === 0).length, check_calls: checkCalls, chunks_left: chunksLeft, pairs,
  };
  if (o.chunk === false || s.finished_at) return summary;
  const l = links.find((x) => { const p = s.pairs[`${x.advertiser_id}:${x.store_id}`]; return p && !p.done && !p.check; });
  if (!l) return summary;
  const k = `${l.advertiser_id}:${l.store_id}`;
  const held = await db
    .prepare("SELECT to_char(MIN(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo")
    .get<{ d: string | null }>(bid, l.advertiser_id, l.store_id);
  const p1 = { ...s.pairs[k] }, c1 = ctx();
  const r1 = await gapChunk(c1, l, p1, s.from, today);
  const p2 = { ...s.pairs[k] }, c2 = { ...ctx(), failCamp: true };
  const r2 = await gapChunk(c2, l, p2, s.from, today);
  return {
    ...summary, pair: k, first_held_day: held?.d ?? null,
    cursor_before: s.pairs[k].cursor, window: { start: r1.start ?? null, end: r1.end ?? null },
    run: { result: r1.r, cursor_after: p1.cursor, rows_would_write: c1.dry, limited: c1.limited, errors: c1.errors },
    forced_campaign_failure: { result: r2.r, cursor_after: p2.cursor, rows_would_write: c2.dry, errors: c2.errors },
  };
}

/**
 * Creative backlog (item B, 23-12-2026). A creative read that did not finish is never counted as read.
 *
 * Before: pullCreatives is the last step of a window and stops with "masa tamat" when the run's time is nearly
 * gone; step() caught it and pullWindow still answered "done", so the 7-day re-pull and the 90-day history moved
 * past days whose creatives were missing or partial, silently. Now pullWindow's answer is unchanged (campaigns,
 * rooms, products stay done exactly as before) but the pair-days whose creative read failed (other than for rate,
 * which already leaves the window not done) go into tiktok_cre_backlog. Today and yesterday are left out: every
 * regular pass reads them again.
 *
 * Drain (B2, 23-12-2026): its own pass in a history slot where no gap re-pull ran, after every brand's own history
 * work (app/api/cron/tiktok-sync workHistory), least-recently drained brand first, at most CRE_DRAIN_BRAND_MS per brand
 * and CRE_DRAIN_SLOT_MS per slot. Creative-only: the campaign and product ids come from our own tables for that day,
 * so only the creative report is called. A day whose campaign or product rows are not held yet waits.
 * A pair-day is read in chunks of gid_step SPUs (all its campaigns, every page, both sort passes). After each chunk its
 * rows are written (upsert, unchanged rows skipped) and last_gid saved, so a later slot continues after it. Never
 * resumed mid-pagination: a sorted read can order equal values differently from one request to the next.
 * gid_step starts at CRE_STEP0, halves after a chunk estimated over CRE_DRAIN_BRAND_MS, doubles under a third of it
 * (max CRE_STEP_MAX). A chunk never starts with less than its estimate left (measured seconds per SPU × its size).
 * tries = attempts in a row without progress (counted before the call, so a run stopped mid-chunk counts too); each
 * halves the next attempt's chunk, and CRE_MAX_TRIES of them at a 1-SPU chunk → "tidak_muat". The brand whose gap
 * re-pull is running is skipped. Database amber or worse, or a rate refusal, stops it.
 * A pair-day leaves the queue when its last chunk is read, whatever the shortfall after it: still short by > 2% and
 * > RM1 → status "short" ("dibaca, masih kurang", listed with the amount, never retried). Rows are never deleted.
 * Seed (once per brand on deploy, and when a brand's gap re-pull finishes): pair-days from CRE_SEED_FROM to the day
 * before yesterday where product spend is held and creative spend (every creative row, product card included) is
 * missing or short by > 2% and > RM1. A pair-day that already has a row is never seeded again.
 * Own Kesihatan Sync row per brand: job "cre_backlog" ("Kreatif tertunggak").
 */
export const CRE_DRAIN_BRAND_MS = 25_000;
/** Most drain time in one history slot, over all brands (the slot's budget is 50 s of the route's 60 s maxDuration;
 *  the drain runs after every brand's own pass and leaves the agg catch-up its time, see workHistory). */
export const CRE_DRAIN_SLOT_MS = 40_000;
const CRE_SEED_FROM = "2026-11-23";
/** Attempts without progress at a 1-SPU chunk before a pair-day is "tidak_muat". */
const CRE_MAX_TRIES = 3;
/** SPUs per drain chunk: first size, and the largest (the normal window's chunk). */
const CRE_STEP0 = 25;
const CRE_STEP_MAX = 100;
/** Seconds a CRE_STEP0 chunk is assumed to need before the brand has a measured one. */
const CRE_DEFAULT_SECS = 6;
const creShort = (product: number, cre: number) => product - cre > Math.max(1, 0.02 * product);

/** pullWindow: the creative read of [from, to] for this pair did not finish — its days wait in the backlog. */
async function creBacklogMiss(c: SyncCtx, l: Link, from: string, to: string, why: string) {
  if (c.dry) return;
  const last = addDays(ymd(nowMYT()), -2);
  const end = to < last ? to : last;
  if (end < from) return;
  await db
    .prepare(
      `INSERT INTO tiktok_cre_backlog AS b (brand_user_id, advertiser_id, store_id, stat_date, source, last_error)
       SELECT ?, ?, ?, d::date, 'miss', ? FROM generate_series(?::date, ?::date, interval '1 day') d
       ON CONFLICT (brand_user_id, advertiser_id, store_id, stat_date) DO UPDATE
         SET status = 'waiting', source = 'miss', tries = 0, last_error = EXCLUDED.last_error,
             last_gid = NULL, spu_done = NULL, spu_total = NULL, err_real = false
       WHERE b.status <> 'waiting'`
    )
    .run(c.bid, l.advertiser_id, l.store_id, why.slice(0, 200), from, end);
}

/** Seed one brand's backlog (see above). Returns the pair-days added. */
export async function seedCreBacklog(bid: number): Promise<number> {
  const last = addDays(ymd(nowMYT()), -2);
  const rows = await db
    .prepare(
      `WITH p AS (
         SELECT advertiser_id, store_id, stat_date, SUM(cost)::float8 AS cost FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND NOT demo AND stat_date BETWEEN ?::date AND ?::date
          GROUP BY 1, 2, 3 HAVING SUM(cost) > 0),
       c AS (
         SELECT advertiser_id, store_id, stat_date, SUM(cost)::float8 AS cost FROM tiktok_gmv_creative_daily
          WHERE brand_user_id = ? AND NOT demo AND stat_date BETWEEN ?::date AND ?::date
          GROUP BY 1, 2, 3)
       INSERT INTO tiktok_cre_backlog (brand_user_id, advertiser_id, store_id, stat_date, source, product_cost, cre_cost_before)
       SELECT ?, p.advertiser_id, p.store_id, p.stat_date, 'seed', p.cost, COALESCE(c.cost, 0)
         FROM p LEFT JOIN c USING (advertiser_id, store_id, stat_date)
        WHERE p.cost - COALESCE(c.cost, 0) > GREATEST(1, 0.02 * p.cost)
          AND EXISTS (SELECT 1 FROM tiktok_ads_links k WHERE k.brand_user_id = ? AND k.selected
                        AND k.advertiser_id = p.advertiser_id AND k.store_id = p.store_id)
       ON CONFLICT (brand_user_id, advertiser_id, store_id, stat_date) DO NOTHING
       RETURNING 1 AS x`
    )
    .all<{ x: number }>(bid, CRE_SEED_FROM, last, bid, CRE_SEED_FROM, last, bid, bid);
  await creBacklogHealth(bid, true).catch(() => null);
  return rows.length;
}

/**
 * The brand's "Kreatif tertunggak" line: waiting days (with the SPUs read so far of a day in progress), read-but-short
 * days (with the amount), days that never fit. Waiting, a time-out, a rate refusal, short and tidak_muat are all
 * Amaran (ok with a note): never a consecutive fail, never an alert. Gagal only when a pair-day's last attempt hit a
 * real error (a TikTok error other than rate / time, or a write error).
 */
async function creBacklogHealth(bid: number, dbOnly = false) {
  const rows = await db
    .prepare(
      `SELECT status, to_char(stat_date, 'YYYY-MM-DD') AS d,
              (COALESCE(product_cost, 0) - COALESCE(cre_cost_after, 0))::float8 AS short,
              spu_done, spu_total, err_real, last_error
         FROM tiktok_cre_backlog WHERE brand_user_id = ? AND status IN ('waiting', 'short', 'tidak_muat')
        ORDER BY stat_date`
    )
    .all<{ status: string; d: string; short: number; spu_done: number | null; spu_total: number | null; err_real: boolean; last_error: string | null }>(bid);
  const total = await db.prepare("SELECT COUNT(*)::int AS n FROM tiktok_cre_backlog WHERE brand_user_id = ?").get<{ n: number }>(bid);
  if (!Number(total?.n)) return;
  const waiting = rows.filter((r) => r.status === "waiting");
  const reading = waiting.filter((r) => Number(r.spu_done) > 0 && Number(r.spu_total) > 0);
  const short = rows.filter((r) => r.status === "short");
  const nofit = rows.filter((r) => r.status === "tidak_muat");
  const real = rows.find((r) => r.err_real && r.status !== "short");
  const list = (xs: string[], n = 5) => (xs.length > n ? `${xs.slice(0, n).join(", ")} +${xs.length - n} lagi` : xs.join(", "));
  const parts: string[] = [];
  if (waiting.length) parts.push(`Kreatif tertunggak: ${waiting.length} hari menunggu (tertua ${waiting[0].d})`);
  if (reading.length) parts.push(list(reading.map((r) => `${r.d} dibaca ${r.spu_done} dari ${r.spu_total} SPU`), 3));
  if (short.length) parts.push(`dibaca, masih kurang: ${list(short.map((r) => `${r.d} RM${r.short.toFixed(2)}`))}`);
  if (nofit.length) parts.push(`tidak muat (3 cubaan): ${list(nofit.map((r) => r.d))}`);
  if (real) parts.push(`ralat ${real.d}: ${real.last_error ?? "?"}`);
  // dbOnly (the seed): no TikTok call was made, so the row must not resolve a token alert (noResolve).
  await recordSync(bid, "gmvmax", "cre_backlog", { ok: !real, error: parts.length ? parts.join(" · ").slice(0, 300) : null, noResolve: dbOnly });
}

/** Brands with a waiting pair-day, least-recently drained first (the history slot's drain order). */
export async function creDrainOrder(): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT brand_user_id FROM tiktok_cre_backlog GROUP BY brand_user_id HAVING bool_or(status = 'waiting')
        ORDER BY MAX(tried_at) NULLS FIRST, brand_user_id`
    )
    .all<{ brand_user_id: number }>();
  return rows.map((r) => Number(r.brand_user_id));
}

/** A drain chunk that stopped for time (ours or the network's), not for a TikTok or write error. */
const RE_CRE_TIME = /masa tamat|time ?out|timed out|abort/i;
/** The chunk an attempt uses: the pair-day's chunk size halved once per attempt in a row without progress, ≥ 1 SPU. */
const creStep = (base: number, tries: number) => Math.max(1, Math.floor(base / 2 ** Math.min(tries, 10)));
/** Attempts without progress already made at a 1-SPU chunk. */
const creMinStalls = (base: number, tries: number) => tries - Math.floor(Math.log2(Math.max(1, base)));

/**
 * History slot's drain pass for one brand (see "Creative backlog" above): waiting pair-days oldest first, each read in
 * chunks of SPUs and continued after last_gid, within capMs. Returns the time it took.
 */
async function drainCreBacklog(c: SyncCtx, links: Link[], capMs: number): Promise<number> {
  if (c.dry || capMs < 3000) return 0;
  const t0 = Date.now();
  const end = Math.min(c.deadline - 3000, t0 + capMs);
  const waiting = await db
    .prepare(
      `SELECT advertiser_id, store_id, to_char(stat_date, 'YYYY-MM-DD') AS d, tries, last_gid, gid_step
         FROM tiktok_cre_backlog WHERE brand_user_id = ? AND status = 'waiting'
        ORDER BY stat_date, advertiser_id, store_id LIMIT 30`
    )
    .all<{ advertiser_id: string; store_id: string; d: string; tries: number; last_gid: string | null; gid_step: number | null }>(c.bid);
  if (!waiting.length) return 0;
  // Its gap re-pull reads these days' campaigns and products first; the drain waits until that finishes.
  if ((await gapActiveBrand().catch(() => null)) === c.bid) return 0;
  if (atLeast(await currentLevel(), "amber")) return 0;
  // Seconds per SPU, measured on this brand's last chunks (each row keeps its last chunk's time and size).
  const m = await db
    .prepare(
      `SELECT AVG(chunk_secs / chunk_spus)::float8 AS s FROM (SELECT chunk_secs, chunk_spus FROM tiktok_cre_backlog
          WHERE brand_user_id = ? AND chunk_secs IS NOT NULL AND chunk_spus > 0 ORDER BY tried_at DESC NULLS LAST LIMIT 10) x`
    )
    .get<{ s: number | null }>(c.bid);
  let perSpu = Number(m?.s) > 0 ? Number(m?.s) : CRE_DEFAULT_SECS / CRE_STEP0;
  const byPair = new Map(links.map((l) => [`${l.advertiser_id}:${l.store_id}`, l]));
  const save = (r: { advertiser_id: string; store_id: string; d: string }, set: string, ...args: unknown[]) =>
    db.prepare(`UPDATE tiktok_cre_backlog SET ${set} WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND stat_date = ?::date`)
      .run(...args, c.bid, r.advertiser_id, r.store_id, r.d);
  let changed = false;
  let started = false;
  rows: for (const r of waiting) {
    if (c.limited || c.paused || end - Date.now() < 3000) break;
    const l = byPair.get(`${r.advertiser_id}:${r.store_id}`);
    if (!l) { await save(r, "status = 'unticked', done_at = now()"); changed = true; continue; }
    const ids = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*)::int FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?
               AND stat_date = ?::date AND NOT demo AND promotion_type = 'PRODUCT') AS camp_rows,
           (SELECT COALESCE(json_agg(DISTINCT campaign_id), '[]'::json) FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ?
               AND store_id = ? AND stat_date = ?::date AND NOT demo AND promotion_type = 'PRODUCT' AND (cost > 0 OR gross_revenue > 0)) AS cids,
           (SELECT COALESCE(json_agg(DISTINCT item_group_id), '[]'::json) FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND advertiser_id = ?
               AND store_id = ? AND stat_date = ?::date AND NOT demo AND (cost > 0 OR gross_revenue > 0)) AS gids,
           (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND advertiser_id = ?
               AND store_id = ? AND stat_date = ?::date AND NOT demo) AS pcost`
      )
      .get<{ camp_rows: number; cids: unknown; gids: unknown; pcost: number }>(
        c.bid, r.advertiser_id, r.store_id, r.d, c.bid, r.advertiser_id, r.store_id, r.d,
        c.bid, r.advertiser_id, r.store_id, r.d, c.bid, r.advertiser_id, r.store_id, r.d,
      );
    const arr = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? JSON.parse(v) : []).map(String) as string[];
    const cids = arr(ids?.cids);
    // One fixed order (JS string order), so "after last_gid" means the same SPUs in every slot.
    const gids = [...new Set(arr(ids?.gids))].sort();
    if (!Number(ids?.camp_rows)) continue; // campaign rows not held yet: waits
    if (cids.length && !gids.length) continue; // products not held yet: waits
    if (!cids.length) { await save(r, "status = 'empty', done_at = now(), product_cost = ?", Number(ids?.pcost) || 0); changed = true; continue; }
    let base = Math.min(CRE_STEP_MAX, Math.max(1, Number(r.gid_step) || CRE_STEP0));
    let tries = Number(r.tries) || 0;
    let step = creStep(base, tries);
    let last = r.last_gid;
    let fresh = !last;
    for (;;) {
      const rest = last ? gids.filter((g) => g > last!) : gids;
      if (!rest.length) {
        // Every SPU read: the pair-day leaves the queue.
        const after = await db
          .prepare(
            `SELECT COALESCE(SUM(cost), 0)::float8 AS cost FROM tiktok_gmv_creative_daily
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND stat_date = ?::date AND NOT demo`
          )
          .get<{ cost: number }>(c.bid, r.advertiser_id, r.store_id, r.d);
        const pcost = Number(ids?.pcost) || 0, ccost = Number(after?.cost) || 0;
        await save(r, `status = ?, tries = 0, product_cost = ?, cre_cost_after = ?, spu_done = ?, spu_total = ?, done_at = now(),
                       last_error = NULL, err_real = false`,
          creShort(pcost, ccost) ? "short" : "done", pcost, ccost, gids.length, gids.length);
        // The day's creatives changed after its spend check: re-check it (lib/reconRedo.ts; recent days: the daily check).
        await queueRedo(c.bid, r.d, r.d);
        changed = true;
        break;
      }
      if (c.limited || c.paused) break rows;
      let part = rest.slice(0, step);
      const leftMs = end - Date.now();
      if (leftMs < Math.max(3000, perSpu * part.length * 1000)) {
        const fit = Math.floor(leftMs / 1000 / perSpu);
        if (fit >= 1 && leftMs >= 3000) part = rest.slice(0, fit); // a smaller chunk now; the pair-day's chunk size stays
        else if (started) break rows; // this brand's drain time is used up
        else part = rest.slice(0, 1); // nothing read yet in this pass: one SPU (it also measures the brand)
      }
      started = true;
      // Counted before the call: a run stopped mid-chunk still counts as an attempt without progress.
      await save(r, "tries = tries + 1, tried_at = now()");
      tries += 1;
      changed = true;
      const s0 = Date.now();
      let err: any = null;
      try {
        await pullCreatives(c, l, cids, part, r.d, r.d);
      } catch (e) {
        err = e;
      }
      const secs = Math.round((Date.now() - s0) / 100) / 10;
      if (err && isRateErr(err)) {
        // Refused (TikTok's rate or the daily guard): not an attempt.
        if (err?.code === DAILY_PAUSE_CODE) c.paused = true; else c.limited = true;
        await save(r, "tries = GREATEST(tries - 1, 0)");
        break rows;
      }
      if (err) {
        const msg = String(err?.message || err).slice(0, 200);
        const stuck = creMinStalls(base, tries) >= CRE_MAX_TRIES;
        await save(r, "last_error = ?, err_real = ?, status = ?", `${msg} (${secs}s, ${part.length} SPU)`.slice(0, 200), !RE_CRE_TIME.test(msg),
          stuck ? "tidak_muat" : "waiting");
        continue rows; // its next attempt uses a halved chunk
      }
      // Chunk read and written: continue after its last SPU.
      perSpu = Math.max(0.01, secs / part.length);
      const est = perSpu * step * 1000;
      const next = est > CRE_DRAIN_BRAND_MS ? Math.max(1, Math.floor(step / 2)) : est < CRE_DRAIN_BRAND_MS / 3 ? Math.min(CRE_STEP_MAX, step * 2) : step;
      last = part[part.length - 1];
      const done = gids.length - gids.filter((g) => g > last!).length;
      await save(r, `tries = 0, last_gid = ?, gid_step = ?, spu_done = ?, spu_total = ?, chunk_secs = ?, chunk_spus = ?,
                     secs = CASE WHEN ?::boolean THEN ? ELSE COALESCE(secs, 0) + ? END, last_error = NULL, err_real = false`,
        last, next, done, gids.length, secs, part.length, fresh, secs, secs);
      fresh = false;
      tries = 0;
      base = next;
      step = next;
    }
  }
  const ms = Date.now() - t0;
  c.creDrainMs = (c.creDrainMs ?? 0) + ms;
  if (changed) await creBacklogHealth(c.bid).catch(() => null);
  return ms;
}

/**
 * Repair (own nightly slot, 01:00–07:00 MYT): re-pull one past week of LIVE campaigns with every
 * room page, for a brand whose history came back incomplete (tiktok_repair_jobs). One week per
 * night, at the lowest priority of the shared budget (≤ 60 calls/min). Each ad account's part of
 * the week is kept once done, so a run cut short by time or rate goes on where it stopped. A week
 * is read as 8 days (start..start+7) so a LIVE that crosses into the next Monday is read whole.
 */
async function runRepair(c: SyncCtx, links: Link[], today: string) {
  const job = await db
    .prepare(
      `SELECT id, to_char(from_date, 'YYYY-MM-DD') AS f, to_char(to_date, 'YYYY-MM-DD') AS t,
              to_char(cursor, 'YYYY-MM-DD') AS cur, week_done
         FROM tiktok_repair_jobs
        WHERE brand_user_id = ? AND status <> 'done' AND (last_week_on IS NULL OR last_week_on < ?::date)
        ORDER BY id LIMIT 1`
    )
    .get<{ id: number; f: string; t: string; cur: string | null; week_done: string[] | null }>(c.bid, today);
  if (!job) return;
  const note = (status: string, text: string) =>
    db.prepare("UPDATE tiktok_repair_jobs SET status = ?, last_run_at = now(), last_note = ? WHERE id = ?").run(status, text.slice(0, 300), job.id);
  const start = job.cur ?? job.f;
  if (start > job.t) {
    await note("done", "selesai");
    return;
  }
  const end = addDays(start, 7) > addDays(job.t, 1) ? addDays(job.t, 1) : addDays(start, 7);
  const done = new Set(job.week_done ?? []);
  for (const l of links) {
    const key = `${l.advertiser_id}|${l.store_id}`;
    if (done.has(key)) continue;
    if (left(c) < 8000) break;
    const ok = await pullWindow(c, [l], start, end, { rooms: true, hourlyDays: [], deep: false, backfill: true, liveOnly: true });
    if (!ok) break;
    done.add(key);
    await db.prepare("UPDATE tiktok_repair_jobs SET week_done = array_append(week_done, ?) WHERE id = ?").run(key, job.id);
  }
  if (!links.every((l) => done.has(`${l.advertiser_id}|${l.store_id}`))) {
    await note("running", `${start}..${end}: ${done.size}/${links.length} akaun${c.limited ? " · had API, sambung kemudian" : ""}`);
    return;
  }
  const next = addDays(start, 7);
  await db
    .prepare(
      `UPDATE tiktok_repair_jobs
          SET cursor = ?::date, week_done = '{}', weeks_done = weeks_done + 1, last_week_on = ?::date,
              status = ?, last_run_at = now(), last_note = ?
        WHERE id = ?`
    )
    .run(next, today, next > job.t ? "done" : "running", `minggu ${start}..${end} siap`, job.id);
}

/** Brands with a repair week still to do tonight (one week per brand per night). */
export async function repairDue(): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT brand_user_id FROM tiktok_repair_jobs
        WHERE status <> 'done'
          AND (last_week_on IS NULL OR last_week_on < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)`
    )
    .all<{ brand_user_id: number }>();
  return rows.map((r) => Number(r.brand_user_id));
}

/**
 * Sync one brand. Guarded by a short DB lock so the cron and a manual
 * "Segerak sekarang" never run the same brand at once.
 */
const LANE: Record<SyncMode, TtLane> = { live: "live", full: "sync", history: "history", repair: "repair" };

export async function syncBrand(
  brandUserId: number, budgetMs = 45_000, mode: SyncMode = "full", opts: SyncOpts = {}
): Promise<{ ok: boolean; rooms: number; error?: string; skipped?: boolean; paused?: boolean; drained_ms?: number; gap_ran?: boolean; limited?: boolean }> {
  const st = await db
    .prepare(
      `UPDATE tiktok_ads_connections SET sync_lock_until = now() + interval '2 minutes'
        WHERE brand_user_id = ? AND (sync_lock_until IS NULL OR sync_lock_until < now())
        RETURNING demo, access_token_enc, history_status,
          to_char(history_cursor, 'YYYY-MM-DD') AS history_cursor,
          to_char(history_from, 'YYYY-MM-DD') AS history_from,
          -- Products + creatives ("deep pass"): every ~2.5 h from 08:00 to 24:00 MYT (it was the largest
          -- DB writer at LIVE time), every 3 h at night (GMV Max report quota; it was hourly). Auto Rules
          -- freshen their own data (lib/adsRuleData).
          (last_deep_sync_at IS NULL OR last_deep_sync_at < now() - CASE
             WHEN EXTRACT(HOUR FROM now() AT TIME ZONE 'Asia/Kuala_Lumpur') >= 8 THEN interval '150 minutes'
             ELSE interval '180 minutes' END)
            -- Back-off after a pass that did not finish: 30 min, 3 h after 3 in a row (Kesihatan Sync alerts).
            AND NOT EXISTS (SELECT 1 FROM sync_health h WHERE h.brand_user_id = tiktok_ads_connections.brand_user_id AND h.source = 'gmvmax' AND h.job = 'deep'
              AND h.consec_fails > 0 AND h.last_run_at > now() - CASE WHEN h.consec_fails >= 3 THEN interval '3 hours' ELSE interval '30 minutes' END) AS deep_due,
          -- Day-7..day-1 re-pull: once a night, 00:00–07:00 MYT, so it never lands on the morning LIVE
          -- start / WhatsApp slots (it used to run every 20 h and drift into 08:00). A brand that missed
          -- the night (or a new one) still gets it after 30 h.
          (last_week_sync_at IS NULL
            OR ((last_week_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                AND (EXTRACT(HOUR FROM now() AT TIME ZONE 'Asia/Kuala_Lumpur') < 7 OR last_week_sync_at < now() - interval '30 hours')))
            AND NOT EXISTS (SELECT 1 FROM sync_health h WHERE h.brand_user_id = tiktok_ads_connections.brand_user_id AND h.source = 'gmvmax' AND h.job = 'week'
              AND h.consec_fails > 0 AND h.last_run_at > now() - CASE WHEN h.consec_fails >= 3 THEN interval '3 hours' ELSE interval '30 minutes' END) AS week_due,
          (NOT demo AND (accounts_checked_at IS NULL OR accounts_checked_at < now() - interval '1 hour')) AS accounts_due,
          to_char(week_cursor, 'YYYY-MM-DD') AS week_cursor, to_char(week_anchor, 'YYYY-MM-DD') AS week_anchor,
          COALESCE((SELECT h.consec_fails FROM sync_health h WHERE h.brand_user_id = tiktok_ads_connections.brand_user_id
                      AND h.source = 'gmvmax' AND h.job = 'week'), 0) AS week_fails`
    )
    .get<SyncState>(brandUserId);
  if (!st) return { ok: true, rooms: 0, skipped: true };
  if (opts.drainOnly && st.demo) {
    await db.prepare("UPDATE tiktok_ads_connections SET sync_lock_until = NULL WHERE brand_user_id = ?").run(brandUserId);
    return { ok: true, rooms: 0, skipped: true };
  }
  // Admission control: at most N back-fills at once, paused around WhatsApp slots / near the daily cap.
  st.history_now = !st.demo && st.history_status !== "done" && !opts.light && !opts.drainOnly
    && (await backfillGate("ads", brandUserId).catch(() => ({ run: false }))).run;
  if (opts.light) {
    st.deep_due = false;
    st.week_due = false;
    st.accounts_due = false;
  }

  let rooms = 0;
  let error: string | undefined;
  let codes: number[] = [];
  let paused = false;
  let drained = 0;
  let gapRan = false;
  let limited = false;
  try {
    if (st.demo) {
      rooms = await seedDemo(brandUserId, st.week_due || st.history_status !== "done" ? "full" : "light");
    } else {
      if (!tiktokConfigured()) throw new Error("TIKTOK_ADS_APP_ID / TIKTOK_ADS_SECRET belum ditetapkan.");
      if (!st.access_token_enc) throw new Error("Tiada token — sila sambung semula.");
      const token = decryptToken(st.access_token_enc);
      // Every TikTok call below is counted for this brand + lane and queued in the shared budget.
      const c = await withTtContext(brandUserId, LANE[mode], budgetMs, async () => {
        if (st.accounts_due && mode === "full") await relinkAdAccounts(brandUserId, token).catch(() => null);
        return syncReal(brandUserId, token, st, budgetMs, mode, opts);
      });
      rooms = c.rooms;
      drained = c.creDrainMs ?? 0;
      gapRan = !!c.gapRan;
      limited = !!c.limited;
      codes = c.codes.filter((x) => x !== DAILY_PAUSE_CODE);
      // A pause caught outside step() still lands in errors: it is not an error.
      const errs = c.errors.filter((x) => !x.includes(DAILY_PAUSE_MESSAGE));
      paused = !!c.paused || errs.length < c.errors.length;
      if (errs.length) error = [...new Set(errs)].join(" · ").slice(0, 300);
    }
  } catch (e: any) {
    if (e?.code === DAILY_PAUSE_CODE) paused = true;
    else {
      error = String(e?.message || e).slice(0, 300);
      if (typeof e?.code === "number" && e.code) codes.push(e.code);
    }
  }
  // Paused by the daily guard with nothing else wrong: release the lock only. last_sync_at stays, so the brand
  // is first in line after the UTC reset (08:00 MYT); not recorded as a failure.
  if (paused && !error) {
    await db.prepare("UPDATE tiktok_ads_connections SET sync_lock_until = NULL WHERE brand_user_id = ?").run(brandUserId);
    return { ok: true, rooms, paused: true, drained_ms: drained, gap_ran: gapRan, limited };
  }
  // A LIVE pull (every 2 min while on air) only releases the lock: last_sync_at stays the FULL
  // sync's stamp, or the 10-min cron would never see the brand as due (no relink / history / deep).
  // (Same for a history-only run.)
  if (mode !== "full") await db.prepare("UPDATE tiktok_ads_connections SET sync_lock_until = NULL WHERE brand_user_id = ?").run(brandUserId);
  else
    await db
      .prepare(
        `UPDATE tiktok_ads_connections
            SET last_sync_at = now(), last_sync_ok = ?, last_error = ?, sync_lock_until = NULL
          WHERE brand_user_id = ?`
      )
      .run(!error, error ?? null, brandUserId);
  // The drain pass keeps its own Kesihatan row (job cre_backlog), not the history run's.
  if (!st.demo && !opts.drainOnly) await recordSync(brandUserId, "gmvmax", mode, { ok: !error, error, codes });
  return { ok: !error, rooms, error, drained_ms: drained, gap_ran: gapRan, limited };
}

const DATA_TABLES = [
  "tiktok_live_rooms", "tiktok_gmv_campaign_daily", "tiktok_gmv_product_daily", "tiktok_gmv_creative_daily",
  "tiktok_gmv_creative_monthly", "tiktok_gmv_creative_monthly_state",
  "tiktok_gmv_creatives", "tiktok_live_hourly", "tiktok_ttam_daily", "tiktok_gmv_creative_status_daily",
  "tiktok_gmv_posts", "tiktok_gmv_post_daily", "tiktok_gmv_hourly", "tiktok_live_room_snaps", "tiktok_live_boost_snaps",
];

/** Delete every synced row (keeps the connection + picker). */
export async function purgeBrandData(brandUserId: number) {
  for (const t of DATA_TABLES) await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ?`).run(brandUserId);
  await db.prepare("DELETE FROM tiktok_rule_fresh WHERE brand_user_id = ?").run(brandUserId);
}

/** Rows that came from one (ad account, store) pair — when it is unticked. */
export async function purgePair(brandUserId: number, advertiserId: string, storeId: string) {
  for (const t of ["tiktok_live_rooms", "tiktok_gmv_campaign_daily", "tiktok_gmv_product_daily", "tiktok_gmv_creative_daily",
    "tiktok_gmv_posts", "tiktok_gmv_post_daily"]) {
    await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?`).run(brandUserId, advertiserId, storeId);
  }
  // Daily creative rows of closed months went: every monthly roll-up of the brand is redone from what is left.
  await markBrandMonthsDirty(brandUserId);
  // Advertiser-level tables: only when no other ticked store uses that ad account.
  const other = await db
    .prepare(`SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND (selected OR ttam_linked) LIMIT 1`)
    .get(brandUserId, advertiserId);
  if (!other) {
    for (const t of ["tiktok_gmv_creatives", "tiktok_live_hourly", "tiktok_ttam_daily", "tiktok_gmv_creative_status_daily",
      "tiktok_gmv_hourly", "tiktok_live_room_snaps", "tiktok_live_boost_snaps", "tiktok_rule_fresh"]) {
      await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ? AND advertiser_id = ?`).run(brandUserId, advertiserId);
    }
  }
}

/** Disconnect: everything for this brand, connection included. */
export async function purgeBrandTikTok(brandUserId: number) {
  await purgeBrandData(brandUserId);
  await db.prepare("UPDATE auto_ads_settings SET enabled = false WHERE brand_user_id = ?").run(brandUserId);
  for (const t of ["auto_ads_state", "auto_ads_log"]) await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ?`).run(brandUserId);
  await db.prepare("DELETE FROM tiktok_ads_links WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM tiktok_account_map WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM ads_report_subs WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM tiktok_ads_connections WHERE brand_user_id = ?").run(brandUserId);
}

/** A new pair was ticked: walk the 90-day history again (upserts are idempotent). */
/**
 * Re-list ad accounts and auto-link them to the Seller Center shop, then
 * apply the change: unlinked pairs lose their synced rows, newly linked ones
 * get the 90-day history pulled.
 */
export async function relinkAdAccounts(bid: number, token: string, fallbackIds: string[] = []): Promise<AccountsResult> {
  const r = await refreshAdAccounts(bid, token, fallbackIds);
  for (const u of r.unlinked) await purgePair(bid, u.advertiser_id, u.store_id);
  if (r.newlyLinked.length) await restartHistory(bid, r.newlyLinked);
  return r;
}

/**
 * TikTok Shop just connected / reconnected / changed shop: ad accounts are matched by that shop's id,
 * so match them NOW. Before this the match waited for the brand's next ads sync (up to ~40 min) and
 * an account connected before its shop read "no_shop" — its LIVE spend RM0 — meanwhile (BABANYONYA /
 * MEDIPEEL, 28-12-2026). Best effort with its own time limit: the next ads sync still re-checks
 * (accounts_checked_at stays NULL if this did not finish).
 */
export async function relinkAfterShop(bid: number, budgetMs = 15_000): Promise<void> {
  if (!tiktokConfigured()) return;
  const c = await db
    .prepare(
      `SELECT access_token_enc FROM tiktok_ads_connections
        WHERE brand_user_id = ? AND NOT demo AND disconnected_at IS NULL AND access_token_enc IS NOT NULL`
    )
    .get<{ access_token_enc: string }>(bid)
    .catch(() => null);
  if (!c) return;
  const run = relinkAdAccounts(bid, decryptToken(c.access_token_enc)).catch(() => null);
  await Promise.race([run, new Promise((r) => setTimeout(r, budgetMs))]);
}

/**
 * A brand saved (perMyr > 0) or deleted (null) its fixed rate for one
 * currency: RM figures are re-derived from the stored raw values at once, and
 * that currency's ad accounts are linked / unlinked to match.
 */
export async function applyRate(bid: number, currency: string, perMyr: number | null) {
  if (perMyr) {
    await recomputeCurrency(bid, currency, perMyr);
    const woke = await db
      .prepare(
        `UPDATE tiktok_ads_links SET selected = true, link_status = 'linked'
          WHERE brand_user_id = ? AND currency = ? AND link_status = 'no_rate' AND store_id <> ''
          RETURNING advertiser_id, store_id`
      )
      .all<{ advertiser_id: string; store_id: string }>(bid, currency);
    if (woke.length) await restartHistory(bid, woke);
  } else {
    const off = await db
      .prepare(
        `UPDATE tiktok_ads_links SET selected = false, link_status = 'no_rate'
          WHERE brand_user_id = ? AND currency = ? AND link_status = 'linked' RETURNING advertiser_id, store_id`
      )
      .all<{ advertiser_id: string; store_id: string }>(bid, currency);
    for (const o of off) await purgePair(bid, o.advertiser_id, o.store_id);
  }
}

/** Pull the 90-day history again — for the given (newly linked) pairs only, or every pair. */
export async function restartHistory(
  brandUserId: number, pairs?: { advertiser_id: string; store_id: string }[], fromDate?: string
) {
  // fromDate (YYYY-MM-DD): walk back only to that day (never past the 90-day window) — the gap
  // left by a "Putuskan" that kept the data; without it, the full 90 days again.
  const floor = `((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - ${HISTORY_DAYS})`;
  await db
    .prepare(
      `UPDATE tiktok_ads_connections
          SET history_status = 'pending', history_cursor = NULL, history_requested_at = now(),
              history_from = ${fromDate ? `GREATEST(?::date, ${floor})` : floor},
              last_deep_sync_at = NULL, last_week_sync_at = NULL
        WHERE brand_user_id = ? AND NOT demo`
    )
    .run(...(fromDate ? [fromDate, brandUserId] : [brandUserId]));
  const reset = `UPDATE tiktok_ads_links SET history_cursor = NULL, history_done = false, history_chunk = ${CHUNK_DAYS}, history_fails = 0
                   WHERE brand_user_id = ?`;
  if (!pairs) await db.prepare(reset).run(brandUserId);
  else for (const p of pairs) await db.prepare(`${reset} AND advertiser_id = ? AND store_id = ?`).run(brandUserId, p.advertiser_id, p.store_id);
}

/* ── DEMO MODE ─────────────────────────────────────────────────────── */

/** Deterministic PRNG so demo history is stable between re-seeds. */
function rng(seedStr: string) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Demo creative rates (percent), better videos convert and hold viewers longer. */
function demoRates(r: () => number, quality: number): Row {
  const q = Math.max(0.3, Math.min(2, quality));
  const v2 = 18 + q * 12 + r() * 10;
  const v6 = v2 * (0.45 + r() * 0.15);
  const p25 = v6 * (0.7 + r() * 0.1);
  const p50 = p25 * (0.55 + r() * 0.1);
  const p75 = p50 * (0.6 + r() * 0.1);
  const p100 = p75 * (0.55 + r() * 0.15);
  return {
    ad_conversion_rate: r2(0.8 + q * 1.6 + r()), ad_video_view_rate_2s: r2(v2), ad_video_view_rate_6s: r2(v6),
    ad_video_view_rate_p25: r2(p25), ad_video_view_rate_p50: r2(p50), ad_video_view_rate_p75: r2(p75), ad_video_view_rate_p100: r2(p100),
  };
}

/** Demo campaigns: start time = the first day of each campaign's history, 01:00 UTC (TikTok gives it on every row). */
function withStart(rows: Row[]): Row[] {
  const first = new Map<string, string>();
  for (const x of rows) {
    const k = String(x.campaign_id), d = String(x.stat_date);
    if (!first.has(k) || d < first.get(k)!) first.set(k, d);
  }
  return rows.map((x) => ({ ...x, schedule_start_time: `${first.get(String(x.campaign_id))} 01:00:00` }));
}

const DEMO_DAYS = 62;
const DEMO_SAMPLE_DAY = "2026-12-12";
/** The owner's real "REPORT TAMAT LIVE 5 PETANG (12/12)" figures. */
const OWNER_SAMPLE: { acc: string; start: string; dur: string; views: number; cost: number; gmv: number; roi: number; orders: number }[] = [
  { acc: "cikgu_alim",       start: "14:03:00", dur: "2h 58m 10s", views: 573, cost: 48.08,  gmv: 162, roi: 3.36, orders: 2 },
  { acc: "khairulwellness",  start: "15:01:00", dur: "1h 57m 20s", views: 509, cost: 0.2,    gmv: 0,   roi: 0,    orders: 0 },
  { acc: "hajarr495",        start: "14:00:00", dur: "3h 2m 5s",   views: 359, cost: 61.64,  gmv: 0,   roi: 0,    orders: 0 },
  { acc: "yayasoulmatee_",   start: "14:31:00", dur: "2h 29m 40s", views: 479, cost: 56.24,  gmv: 469, roi: 6.44, orders: 5 },
  { acc: "ummisoulmatee",    start: "14:05:00", dur: "2h 54m 30s", views: 635, cost: 77.38,  gmv: 343, roi: 5.07, orders: 4 },
  { acc: "sharingbyheza",    start: "14:00:00", dur: "3h 4m 15s",  views: 814, cost: 248.22, gmv: 785, roi: 3.73, orders: 9 },
];
/** History pool: the owner's accounts plus KIYORA affiliates' handles. */
const DEMO_ACCOUNTS = [
  "cikgu_alim", "khairulwellness", "hajarr495", "yayasoulmatee_", "ummisoulmatee", "sharingbyheza",
  "lovelyn.shop1", "zacyani", "acuuushopp_", "unclepit.my", "smiledanger77", "mieza777",
];
/** Target ROI + daily budget per LIVE campaign (a few tuned so every alert rule fires). */
const LIVE_CFG: Record<string, { roas_bid: number; budget: number }> = {
  hajarr495: { roas_bid: 4, budget: 250 },
  sharingbyheza: { roas_bid: 4.5, budget: 600 },
  yayasoulmatee_: { roas_bid: 4, budget: 70 },
  ummisoulmatee: { roas_bid: 3.5, budget: 400 },
};
const DEMO_SLOTS = [
  { start: 10, hours: 2 },
  { start: 14, hours: 3 },
  { start: 20, hours: 3 },
];
const STATUS_CYCLE = [
  "DELIVERING", "DELIVERING", "LEARNING", "DELIVERING", "IN_QUEUE", "NOT_DELIVERYING", "AUTHORIZATION_NEEDED",
  "DELIVERING", "REJECTED", "EXCLUDED", "NOT_ACTIVE", "UNAVAILABLE", "LEARNING", "DELIVERING",
];
const VIDEO_TITLES = [
  "Review jujur lepas 7 hari", "Unboxing + cara guna", "Before & after", "Promo 12.12 jangan lepas",
  "Testimoni pelanggan", "Tips harian", "Highlight LIVE semalam", "Perbandingan harga",
];

function fmtDur(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return `${h}h ${m}m ${s}s`;
}

type DemoSet = Record<TKey, Row[]> & { start: string };

/** Build every demo table for the last 62 days, consistent across levels. */
function buildDemo(bid: number, T: DemoText, now: Date): DemoSet {
  const ADV = [
    { id: "DEMO-7401000000001", name: T.advName(1) },
    { id: "DEMO-7401000000002", name: T.advName(2) },
  ];
  const STORE = "DEMO-STORE-001";
  const today = ymd(now);
  const start = addDays(today, -(DEMO_DAYS - 1));
  const accIdx = (acc: string) => Math.max(0, DEMO_ACCOUNTS.indexOf(acc));
  const advOf = (acc: string) => ADV[accIdx(acc) % 2];
  const cfg = (acc: string) =>
    LIVE_CFG[acc] ?? { roas_bid: 3 + (accIdx(acc) % 4) * 0.5, budget: 200 + (accIdx(acc) % 5) * 80 };
  const campId = (acc: string) => `DEMO-CMP-${String(accIdx(acc) + 1).padStart(3, "0")}`;
  const campName = T.campName;

  /* LIVE rooms */
  const rooms: Row[] = [];
  const room = (p: { acc: string; id: string; status: "ONGOING" | "END"; launched: Date; secs: number; views: number; cost: number; gmv: number; roi: number; orders: number }) =>
    rooms.push({
      advertiser_id: advOf(p.acc).id, advertiser_name: advOf(p.acc).name, store_id: STORE,
      campaign_id: campId(p.acc), campaign_name: campName(p.acc), room_id: p.id, tt_account_name: p.acc,
      live_name: T.liveName(p.acc), live_status: p.status, launched_at: ts(p.launched),
      ended_at: p.status === "END" ? ts(new Date(p.launched.getTime() + p.secs * 1000)) : null,
      duration: fmtDur(p.secs), live_views: Math.round(p.views), cost: r2(p.cost), gross_revenue: r2(p.gmv),
      roi: r2(p.roi), orders: p.orders,
    });

  for (let back = DEMO_DAYS - 1; back >= 0; back--) {
    const d = addDays(today, -back);
    if (d === DEMO_SAMPLE_DAY) continue; // the owner's real sample covers this day
    const day = new Date(`${d}T00:00:00Z`);
    DEMO_SLOTS.forEach((slot, si) => {
      const r = rng(`${bid}:${d}:${si}`);
      const count = 1 + Math.floor(r() * 3);
      const used = new Set<number>();
      for (let k = 0; k < count; k++) {
        let ai = Math.floor(r() * DEMO_ACCOUNTS.length);
        while (used.has(ai)) ai = (ai + 1) % DEMO_ACCOUNTS.length;
        used.add(ai);
        const acc = DEMO_ACCOUNTS[ai];
        const launched = new Date(day.getTime() + slot.start * 3600_000 + Math.floor(r() * 20) * 60_000);
        const secs = slot.hours * 3600 + Math.floor((r() - 0.5) * 900);
        if (launched.getTime() + secs * 1000 > now.getTime()) continue; // not finished yet
        const views = 150 + Math.floor(r() * 1050);
        const cost = Math.min(r() < 0.12 ? r() : 20 + r() * 230, cfg(acc).budget * 1.05);
        const roi = cost < 1 ? 0 : r() < 0.2 ? 0 : 1 + r() * 6;
        const gmv = Math.round(cost * roi);
        room({
          acc, id: `DEMO-${d.replace(/-/g, "")}-${si}${k}`, status: "END", launched, secs, views, cost, gmv,
          roi: cost > 0 ? gmv / cost : 0, orders: gmv > 0 ? Math.max(1, Math.round(gmv / 85)) : 0,
        });
      }
    });
  }
  if (DEMO_SAMPLE_DAY >= start && DEMO_SAMPLE_DAY <= today) {
    OWNER_SAMPLE.forEach((s, i) => {
      const launched = parseWall(`${DEMO_SAMPLE_DAY} ${s.start}`)!;
      const secs = durationToSeconds(s.dur);
      if (launched.getTime() + secs * 1000 > now.getTime()) return;
      room({ acc: s.acc, id: `DEMO-20261212-5PM-${i + 1}`, status: "END", launched, secs, views: s.views, cost: s.cost, gmv: s.gmv, roi: s.roi, orders: s.orders });
    });
  }
  // On air now. The last three: LIVE Sekarang card limiter QA (lib/demoPersona.ts DEMO_ONAIR_CARD), each past
  // its first hour with a set spend and ROI ("Bajet" / "Tidak dihantar" / "Sasaran ROI"; zacyani shows "Bilik").
  [
    { acc: "lovelyn.shop1", mins: 47, roi: 4.12 }, { acc: "zacyani", mins: 92, roi: 2.86 }, { acc: "sharingbyheza", mins: 18, roi: 0 },
    { acc: "acuuushopp_", mins: 75, roi: 4.2, cost: 120 }, { acc: "mieza777", mins: 110, roi: 4.6, cost: 95 },
    { acc: "smiledanger77", mins: 130, roi: 4.4, cost: 60 },
  ].forEach((l: { acc: string; mins: number; roi: number; cost?: number }, i) => {
    const f = l.mins / 60;
    const cost = l.cost ?? 22 * f + i * 3.4;
    const roi = l.roi;
    room({
      acc: l.acc, id: `DEMO-LIVE-${i + 1}`, status: "ONGOING", launched: new Date(now.getTime() - l.mins * 60_000),
      secs: l.mins * 60, views: 180 * f + 40 * i, cost, gmv: Math.round(cost * roi), roi, orders: Math.round((cost * roi) / 80),
    });
  });

  /* LIVE per hour + per day (both derived from the rooms, so totals tie) */
  const hourly = new Map<string, Row>();
  const liveDay = new Map<string, Row>();
  for (const rm of rooms) {
    const st = parseWall(String(rm.launched_at))!.getTime();
    const en = rm.ended_at ? parseWall(String(rm.ended_at))!.getTime() : now.getTime();
    const total = Math.max(60_000, en - st);
    let t = st, cum = 0, given = 0;
    while (t < en) {
      const hs = Math.floor(t / 3600_000) * 3600_000;
      const seg = Math.min(hs + 3600_000, en);
      const f = (seg - t) / total;
      cum += f;
      const o = Math.round(Number(rm.orders) * cum) - given;
      given += o;
      const key = `${rm.advertiser_id}|${rm.campaign_id}|${hs}`;
      const h = hourly.get(key) ?? { advertiser_id: rm.advertiser_id, campaign_id: rm.campaign_id, stat_hour: ts(new Date(hs)), cost: 0, gross_revenue: 0, orders: 0, live_views: 0 };
      h.cost = r2(Number(h.cost) + Number(rm.cost) * f);
      h.gross_revenue = r2(Number(h.gross_revenue) + Number(rm.gross_revenue) * f);
      h.orders = Number(h.orders) + o;
      h.live_views = Math.round(Number(h.live_views) + Number(rm.live_views) * f);
      hourly.set(key, h);
      t = seg;
    }
    const date = String(rm.launched_at).slice(0, 10);
    const acc = String(rm.tt_account_name);
    const key = `${rm.campaign_id}|${date}`;
    const c = liveDay.get(key) ?? {
      advertiser_id: rm.advertiser_id, store_id: STORE, promotion_type: "LIVE", campaign_id: rm.campaign_id,
      stat_date: date, campaign_name: rm.campaign_name, operation_status: "ENABLE", tt_account_name: acc,
      bid_type: "CUSTOM", roas_bid: cfg(acc).roas_bid, target_roi_budget: cfg(acc).budget, max_delivery_budget: 0,
      cost: 0, net_cost: 0, orders: 0, gross_revenue: 0, roi: 0, live_views: 0,
    };
    c.cost = r2(Number(c.cost) + Number(rm.cost));
    c.gross_revenue = r2(Number(c.gross_revenue) + Number(rm.gross_revenue));
    c.orders = Number(c.orders) + Number(rm.orders);
    c.live_views = Number(c.live_views) + Number(rm.live_views);
    liveDay.set(key, c);
  }
  for (const c of liveDay.values()) {
    c.roi = Number(c.cost) > 0 ? r2(Number(c.gross_revenue) / Number(c.cost)) : 0;
    // net_cost can lag up to 11 h — today's stays empty, like the real API.
    c.net_cost = c.stat_date === today ? null : r2(Number(c.cost) * 0.97);
    // LIVE Sekarang card QA (lib/demoPersona.ts): today's budget of an on-air fixture, so a set share of it is spent.
    const fx = c.stat_date === today ? demoOnAirCard(String(c.tt_account_name ?? "")) : null;
    if (fx?.used && Number(c.cost) > 0) c.target_roi_budget = Math.max(1, Math.round(Number(c.cost) / fx.used));
  }

  /* PRODUCT side: campaigns → products → creatives (creatives roll up) */
  const PRODUCTS = [
    { id: "DEMO-SPU-1001", name: T.products[0], short: T.shorts[0], price: 39 },
    { id: "DEMO-SPU-1002", name: T.products[1], short: T.shorts[1], price: 99 },
    { id: "DEMO-SPU-1003", name: T.products[2], short: T.shorts[2], price: 19 },
    { id: "DEMO-SPU-1004", name: T.products[3], short: T.shorts[3], price: 149 },
  ];
  const PCAMPS = [
    { id: "DEMO-PCMP-101", name: T.pcampName("Hero"), adv: 0, roas_bid: 4, budget: 400, products: [0, 1] },
    { id: "DEMO-PCMP-102", name: T.pcampName("Bundle"), adv: 0, roas_bid: 3.5, budget: 300, products: [1, 3] },
    { id: "DEMO-PCMP-103", name: T.pcampName("Produk Baru"), adv: 1, roas_bid: 3, budget: 150, products: [2] },
  ];
  const official = T.official;
  const CREATORS: [string, string][] = [
    [official, "TTS_TT"], ["lovelyn.shop1", "AFFILIATE"], ["zacyani", "AFFILIATE"], ["acuuushopp_", "AFFILIATE"],
    ["unclepit.my", "TT_USER"], ["smiledanger77", "AFFILIATE"], ["mieza777", "BC_AUTH_TT"], ["cikgu_alim", "AUTH_CODE"],
    ["ummisoulmatee", "AFFILIATE"],
  ];
  type Cr = { camp: (typeof PCAMPS)[number]; pi: number; item: string; title: string; acc: string; auth: string; card: boolean; status: string; quality: number; from: number; to: number; weight: number };
  const creatives: Cr[] = [];
  let g = 0;
  for (const camp of PCAMPS) {
    for (const pi of camp.products) {
      const short = PRODUCTS[pi].short;
      creatives.push({ camp, pi, item: "-1", title: PRODUCTS[pi].name, acc: official, auth: "TTS_TT", card: true, status: "DELIVERING", quality: 0.8, from: DEMO_DAYS - 1, to: 0, weight: 0.5 });
      for (let v = 0; v < 5; v++, g++) {
        const r = rng(`${bid}:cr:${camp.id}:${pi}:${v}`);
        const status = STATUS_CYCLE[g % STATUS_CYCLE.length];
        const [acc, auth] = CREATORS[(g * 3 + v) % CREATORS.length];
        // Active window in "days back" + spend weight, by what the status implies.
        let from = 20 + Math.floor(r() * (DEMO_DAYS - 21)), to = 0, weight = 1;
        if (status === "LEARNING") { from = 4; weight = 0.6; }
        else if (status === "NOT_DELIVERYING") weight = 0.12;
        else if (status === "UNAVAILABLE") { from = 50; to = 10; weight = 0.1; }
        else if (status === "EXCLUDED") { from = DEMO_DAYS - 1; to = 20; }
        else if (status === "NOT_ACTIVE") { from = DEMO_DAYS - 1; to = 32; }
        else if (["IN_QUEUE", "AUTHORIZATION_NEEDED", "REJECTED"].includes(status)) { from = -1; weight = 0; }
        creatives.push({
          camp, pi, item: `DEMO-VID-7${String(4100000 + g * 37)}`, title: `${short} — ${VIDEO_TITLES[g % VIDEO_TITLES.length]}`,
          acc, auth, card: false, status, quality: g % 7 === 3 ? 0.22 : 0.55 + r() * 0.75, from, to, weight,
        });
      }
    }
  }

  const cre: Row[] = [];
  const lastSeen = new Map<string, string>();
  for (let back = DEMO_DAYS - 1; back >= 0; back--) {
    const d = addDays(today, -back);
    for (const camp of PCAMPS) {
      const rc = rng(`${bid}:pc:${camp.id}:${d}`);
      const weekend = [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) ? 1.25 : 1;
      // Today is only partly spent.
      const dayShare = back === 0 ? Math.min(1, (now.getUTCHours() + now.getUTCMinutes() / 60) / 24) : 1;
      const spend = camp.budget * (0.5 + rc() * 0.5) * weekend * dayShare;
      const live = creatives.filter((c) => c.camp === camp && c.weight > 0 && back <= c.from && back >= c.to);
      const wsum = live.reduce((a, c) => a + c.weight, 0) || 1;
      for (const c of live) {
        const r = rng(`${bid}:cd:${camp.id}:${c.item}:${c.pi}:${d}`);
        const cost = r2((spend * c.weight / wsum) * (0.7 + r() * 0.6));
        if (cost <= 0) continue;
        const roi = camp.roas_bid * c.quality * (0.6 + r() * 0.8);
        const gmv = r2(cost * roi);
        const impressions = Math.round(cost * (80 + r() * 60));
        cre.push({
          advertiser_id: ADV[camp.adv].id, store_id: STORE, campaign_id: camp.id, item_group_id: PRODUCTS[c.pi].id,
          item_id: c.item, stat_date: d, cost, orders: Math.round(gmv / PRODUCTS[c.pi].price), gross_revenue: gmv,
          roi: r2(gmv / cost), product_impressions: impressions, product_clicks: Math.round(impressions * (0.01 + r() * 0.03)),
          ...(c.item === "-1" ? Object.fromEntries(CRE_RATES.map((k) => [k, null])) : demoRates(r, c.quality)),
        });
        lastSeen.set(`${camp.id}|${PRODUCTS[c.pi].id}|${c.item}`, d);
      }
    }
  }

  const prodMap = new Map<string, Row>();
  for (const x of cre) {
    const key = `${x.campaign_id}|${x.item_group_id}|${x.stat_date}`;
    const pi = PRODUCTS.findIndex((p) => p.id === x.item_group_id);
    const p = prodMap.get(key) ?? {
      advertiser_id: x.advertiser_id, store_id: STORE, campaign_id: x.campaign_id, item_group_id: x.item_group_id,
      stat_date: x.stat_date, product_name: PRODUCTS[pi].name, product_image_url: null, product_status: "available",
      cost: 0, orders: 0, gross_revenue: 0, roi: 0,
    };
    p.cost = r2(Number(p.cost) + Number(x.cost));
    p.orders = Number(p.orders) + Number(x.orders);
    p.gross_revenue = r2(Number(p.gross_revenue) + Number(x.gross_revenue));
    prodMap.set(key, p);
  }
  const prod: Row[] = [...prodMap.values()].map((p) => ({ ...p, roi: Number(p.cost) > 0 ? r2(Number(p.gross_revenue) / Number(p.cost)) : 0 }));

  const pcMap = new Map<string, Row>();
  for (const p of prod) {
    const camp = PCAMPS.find((c) => c.id === p.campaign_id)!;
    const key = `${p.campaign_id}|${p.stat_date}`;
    const c = pcMap.get(key) ?? {
      advertiser_id: p.advertiser_id, store_id: STORE, promotion_type: "PRODUCT", campaign_id: camp.id,
      stat_date: p.stat_date, campaign_name: camp.name, operation_status: "ENABLE", tt_account_name: null,
      bid_type: "CUSTOM", roas_bid: camp.roas_bid, target_roi_budget: camp.budget, max_delivery_budget: 0,
      cost: 0, net_cost: 0, orders: 0, gross_revenue: 0, roi: 0, live_views: null,
    };
    c.cost = r2(Number(c.cost) + Number(p.cost));
    c.orders = Number(c.orders) + Number(p.orders);
    c.gross_revenue = r2(Number(c.gross_revenue) + Number(p.gross_revenue));
    pcMap.set(key, c);
  }
  const prodCamp: Row[] = [...pcMap.values()].map((c) => ({
    ...c, roi: Number(c.cost) > 0 ? r2(Number(c.gross_revenue) / Number(c.cost)) : 0,
    net_cost: c.stat_date === today ? null : r2(Number(c.cost) * 0.97),
  }));

  // Product GMV Max per hour (Auto Rules "last N hours"): yesterday's and today's demo products spread
  // over the hours by a fixed day shape (today up to the current hour); campaign rows = their sum.
  const ghour: Row[] = [];
  const nowHour = now.getUTCHours();
  const campHour = new Map<string, Row>();
  for (const p of prod) {
    const day = String(p.stat_date);
    if (day !== today && day !== addDays(today, -1)) continue;
    const upto = day === today ? nowHour : 23;
    const w = HOUR_SHAPE.slice(0, upto + 1);
    const sum = w.reduce((a, b) => a + b, 0);
    let cum = 0, given = 0;
    for (let h = 0; h <= upto; h++) {
      const f = w[h] / sum;
      cum += f;
      const o = Math.round(Number(p.orders) * cum) - given;
      given += o;
      const stat_hour = `${day} ${String(h).padStart(2, "0")}:00:00`;
      const row = {
        advertiser_id: p.advertiser_id, campaign_id: p.campaign_id, item_group_id: p.item_group_id, stat_hour,
        cost: r2(Number(p.cost) * f), orders: o, gross_revenue: r2(Number(p.gross_revenue) * f),
      };
      ghour.push(row);
      const key = `${p.campaign_id}|${stat_hour}`;
      const c = campHour.get(key) ?? { advertiser_id: p.advertiser_id, campaign_id: p.campaign_id, item_group_id: "", stat_hour, cost: 0, orders: 0, gross_revenue: 0 };
      c.cost = r2(Number(c.cost) + row.cost);
      c.orders = Number(c.orders) + o;
      c.gross_revenue = r2(Number(c.gross_revenue) + row.gross_revenue);
      campHour.set(key, c);
    }
  }
  ghour.push(...campHour.values());

  const attr: Row[] = creatives.map((c) => ({
    advertiser_id: ADV[c.camp.adv].id, campaign_id: c.camp.id, item_group_id: PRODUCTS[c.pi].id, item_id: c.item,
    title: c.title, tt_account_name: c.acc, authorization_type: c.auth, shop_content_type: c.card ? "PRODUCT_CARD" : "VIDEO",
    delivery_status: c.status, last_seen_date: lastSeen.get(`${c.camp.id}|${PRODUCTS[c.pi].id}|${c.item}`) ?? today,
  }));

  // Daily status snapshot, last 30 days: learning after launch, delivering while active, then the
  // creative's current status once its active window ends — today always equals delivery_status.
  const stat: Row[] = [];
  for (let back = 29; back >= 0; back--) {
    const d = addDays(today, -back);
    for (const c of creatives) {
      let st: string | null;
      if (c.from === -1) st = back <= 5 ? c.status : null;
      else if (back > c.from) st = null;
      else if (c.status === "LEARNING" || back > c.from - 3) st = "LEARNING";
      else if (back < c.to) st = c.status;
      else if (["UNAVAILABLE", "EXCLUDED", "NOT_ACTIVE"].includes(c.status)) st = "DELIVERING";
      else if (c.status === "NOT_DELIVERYING") st = back < c.from * 0.4 ? "NOT_DELIVERYING" : "DELIVERING";
      else st = c.status;
      if (back === 0) st = c.status;
      if (st) stat.push({ advertiser_id: ADV[c.camp.adv].id, campaign_id: c.camp.id, item_group_id: PRODUCTS[c.pi].id, item_id: c.item, snap_date: d, delivery_status: st });
    }
  }

  // "Beg Kuning": every video creative is an authorized post, plus organic posts GMV Max may
  // use but has not spent on; daily counts for the last 30 days per ad account.
  const idType = (auth: string) => (auth === "AFFILIATE" ? "AUTH_CODE" : auth);
  type DP = { adv: string; item: string; acc: string; auth: string; links: number; text: string; first: string };
  const dposts: DP[] = [];
  const seenItem = new Set<string>();
  for (const c of creatives) {
    if (c.card || seenItem.has(c.item)) continue;
    seenItem.add(c.item);
    dposts.push({ adv: ADV[c.camp.adv].id, item: c.item, acc: c.acc, auth: c.auth, links: 1, text: c.title,
      first: addDays(today, -Math.min(29, c.from >= 0 ? c.from + 2 : 3)) });
  }
  for (let k = 0; k < 18; k++) {
    const r = rng(`${bid}:post:${k}`);
    const [acc, auth] = CREATORS[(k * 5 + 2) % CREATORS.length];
    dposts.push({ adv: ADV[0].id, item: `DEMO-POST-7${String(5200000 + k * 41)}`, acc, auth, links: r() < 0.7 ? 1 : 0,
      text: `${VIDEO_TITLES[(k + 3) % VIDEO_TITLES.length]} #${T.hashtag}`,
      first: addDays(today, -Math.floor(r() * 30)) });
  }
  const posts: Row[] = dposts.map((p) => ({
    advertiser_id: p.adv, store_id: STORE, item_id: p.item, identity_id: `DEMO-ID-${p.acc}`, identity_type: idType(p.auth),
    user_name: p.acc, display_name: p.acc, spu_count: p.links, text: p.text, first_seen: p.first, last_seen: today,
  }));
  const pday: Row[] = [];
  for (let back = 29; back >= 0; back--) {
    const d = addDays(today, -back);
    for (const a of ADV) {
      const live = dposts.filter((p) => p.adv === a.id && p.first <= d);
      if (!live.length) continue;
      const accs = new Set(live.map((p) => p.acc));
      pday.push({
        advertiser_id: a.id, store_id: STORE, snap_date: d, status: "done", error: null, posts: live.length,
        posts_with_links: live.filter((p) => p.links > 0).length, creators: accs.size,
        mass_auth_creators: new Set(live.filter((p) => p.auth === "AFFILIATE").map((p) => p.acc)).size,
        identities: accs.size + 1, product_identities: accs.size,
      });
    }
  }

  /* TTAM (non-GMV-Max auction ads) */
  const ttam: Row[] = [];
  for (let back = DEMO_DAYS - 1; back >= 0; back--) {
    const d = addDays(today, -back);
    ADV.forEach((a, i) => {
      const r = rng(`${bid}:tt:${a.id}:${d}`);
      if (i === 1 && r() < 0.4) return;
      const spend = r2((i === 0 ? 30 + r() * 150 : 10 + r() * 50) * (back === 0 ? 0.6 : 1));
      const gmv = r2(spend * (0.3 + r() * 2.2));
      ttam.push({ advertiser_id: a.id, stat_date: d, spend, shop_gross_revenue: gmv, shop_purchases: Math.round(gmv / 70) });
    });
  }

  return {
    start, rooms, camp: withStart([...liveDay.values(), ...prodCamp]), prod, cre, attr, stat, posts, pday,
    hour: [...hourly.values()], ttam, ghour,
  };
}

/** Share of a day's Product spend per hour (night low, evening peak) — demo only. */
const HOUR_SHAPE = [0.3, 0.2, 0.15, 0.1, 0.1, 0.15, 0.3, 0.5, 0.7, 0.9, 1, 1.1, 1.2, 1.1, 1, 1, 1, 1.1, 1.3, 1.6, 1.9, 2, 1.6, 0.9];

/** Demo room snapshots every 10 min across each room of the last 2 days (its total accrues evenly). */
function demoSnaps(rooms: Row[], now: Date): Row[] {
  const out: Row[] = [];
  const from = now.getTime() - 2 * 86_400_000;
  for (const rm of rooms) {
    const st = parseWall(String(rm.launched_at ?? ""))?.getTime();
    if (!st || st < from) continue;
    const en = rm.ended_at ? parseWall(String(rm.ended_at))!.getTime() : now.getTime();
    const span = Math.max(60_000, en - st);
    for (let t = Math.ceil(st / 600_000) * 600_000; t <= Math.min(en, now.getTime()); t += 600_000) {
      const f = Math.min(1, (t - st) / span);
      out.push({
        advertiser_id: rm.advertiser_id, campaign_id: rm.campaign_id, room_id: rm.room_id, captured_at: ts(new Date(t)),
        cost: r2(Number(rm.cost) * f), orders: Math.floor(Number(rm.orders) * f), gross_revenue: r2(Number(rm.gross_revenue) * f),
        live_views: Math.round(Number(rm.live_views) * f),
      });
    }
  }
  return out;
}

async function putSnaps(bid: number, demo: boolean, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 500)
    await db
      .prepare(
        `INSERT INTO tiktok_live_room_snaps (brand_user_id, demo, advertiser_id, campaign_id, room_id, captured_at, cost, orders, gross_revenue, live_views)
         SELECT ?, ?, x.advertiser_id, x.campaign_id, x.room_id, x.captured_at, x.cost, x.orders, x.gross_revenue, x.live_views
           FROM jsonb_to_recordset((?::text)::jsonb) AS x(advertiser_id text, campaign_id text, room_id text, captured_at timestamp,
                cost numeric, orders int, gross_revenue numeric, live_views numeric)
         ON CONFLICT (brand_user_id, advertiser_id, campaign_id, room_id, captured_at) DO NOTHING`
      )
      .run(bid, demo, dbJson(rows.slice(i, i + 500)));
}

/**
 * (Re)build a demo brand's rows. "full" rewrites all 62 days (daily, or the
 * first time); "light" only rewrites yesterday..today so LIVE Sekarang and
 * today's numbers stay alive. Every row is demo = true and labelled DEMO.
 */
export async function seedDemo(brandUserId: number, mode: "full" | "light" = "full"): Promise<number> {
  // Real brands must never receive fake numbers — only flagged demo logins.
  if (!(await demoAllowed(brandUserId))) throw new Error("Brand ini bukan akaun DEMO.");
  const cat = await db
    .prepare(
      `SELECT b.name, (SELECT p.name FROM products p WHERE p.brand_id = b.id ORDER BY p.id LIMIT 1) AS product
         FROM brand_user_brands ub JOIN brands b ON b.id = ub.brand_id
        WHERE ub.brand_user_id = ? ORDER BY b.name LIMIT 1`
    )
    .get<{ name: string; product: string | null }>(brandUserId);
  const brand = (cat?.name || "BRAND").toUpperCase();
  const baseProduct = (cat?.product || `${brand} Produk`).toUpperCase();
  const persona = await demoPersona(brandUserId);
  const T = demoText(persona, brand, baseProduct);

  const ADV = [
    { id: "DEMO-7401000000001", name: T.advName(1) },
    { id: "DEMO-7401000000002", name: T.advName(2) },
  ];
  for (const a of ADV) {
    await db
      .prepare(
        `INSERT INTO tiktok_ads_links (brand_user_id, advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected,
                                       timezone, currency, link_status)
         VALUES (?, ?, ?, 'DEMO-STORE-001', ?, true, true, 'Asia/Kuala_Lumpur', 'MYR', 'linked')
         ON CONFLICT (brand_user_id, advertiser_id, store_id) DO UPDATE SET advertiser_name = EXCLUDED.advertiser_name, store_name = EXCLUDED.store_name,
           timezone = EXCLUDED.timezone, currency = EXCLUDED.currency, link_status = EXCLUDED.link_status`
      )
      .run(brandUserId, a.id, a.name, T.storeName);
  }

  const now = nowMYT();
  const set = buildDemo(brandUserId, T, now);
  // Sample persona: every real handle / Malay title becomes a fictional / English one.
  for (const k of Object.keys(set) as (keyof DemoSet)[]) if (Array.isArray(set[k])) personaRows(persona, set[k] as Row[]);
  // Respect the picker: unticked demo ad accounts contribute nothing.
  const picked = new Set(
    (await db
      .prepare("SELECT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? AND selected")
      .all<{ advertiser_id: string }>(brandUserId)).map((r) => r.advertiser_id)
  );
  const keep = (rows: Row[]) => rows.filter((r) => picked.has(String(r.advertiser_id)));

  const since = mode === "full" ? set.start : addDays(ymd(now), -1);
  const recent = (rows: Row[], col: string) => (mode === "full" ? rows : rows.filter((r) => String(r[col] ?? "") >= since));

  if (mode === "full") {
    for (const t of DATA_TABLES) await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ? AND demo`).run(brandUserId);
  } else {
    await db.prepare(`DELETE FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo AND (launched_at >= ?::date OR live_status = 'ONGOING')`).run(brandUserId, since);
    for (const t of ["tiktok_gmv_campaign_daily", "tiktok_gmv_product_daily", "tiktok_gmv_creative_daily", "tiktok_ttam_daily"]) {
      await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ? AND demo AND stat_date >= ?::date`).run(brandUserId, since);
    }
    await markBrandMonthsDirty(brandUserId);
    await db.prepare(`DELETE FROM tiktok_live_hourly WHERE brand_user_id = ? AND demo AND stat_hour >= ?::date`).run(brandUserId, since);
    await db.prepare(`DELETE FROM tiktok_gmv_hourly WHERE brand_user_id = ? AND demo AND stat_hour >= ?::date`).run(brandUserId, since);
    await db.prepare(`DELETE FROM tiktok_live_room_snaps WHERE brand_user_id = ? AND demo AND captured_at >= ?::date - 2`).run(brandUserId, since);
    await db.prepare(`DELETE FROM tiktok_gmv_creatives WHERE brand_user_id = ? AND demo`).run(brandUserId);
    await db.prepare(`DELETE FROM tiktok_gmv_creative_status_daily WHERE brand_user_id = ? AND demo AND snap_date >= ?::date`).run(brandUserId, since);
    await db.prepare(`DELETE FROM tiktok_gmv_posts WHERE brand_user_id = ? AND demo`).run(brandUserId);
    await db.prepare(`DELETE FROM tiktok_gmv_post_daily WHERE brand_user_id = ? AND demo AND snap_date >= ?::date`).run(brandUserId, since);
  }

  const rooms = await put("rooms", brandUserId, true, keep(recent(set.rooms, "launched_at")));
  // LIVE Sekarang card QA (lib/demoPersona.ts stall_min): an on-air demo LIVE whose ad spend stopped moving a while
  // ago ("Tidak dihantar" / "Iklan berhenti"). The insert above stamped cost_changed_at = now() (room trigger);
  // this sets only cost_changed_at, which the trigger (BEFORE INSERT OR UPDATE OF cost) does not touch. Demo rows only.
  for (const rm of set.rooms) {
    const fx = rm.live_status === "ONGOING" ? demoOnAirCard(String(rm.tt_account_name ?? "")) : null;
    if (!fx?.stall_min) continue;
    await db
      .prepare("UPDATE tiktok_live_rooms SET cost_changed_at = now() - make_interval(mins => ?) WHERE brand_user_id = ? AND demo AND room_id = ?")
      .run(fx.stall_min, brandUserId, String(rm.room_id))
      .catch(() => null);
  }
  await put("camp", brandUserId, true, keep(recent(set.camp, "stat_date")));
  await put("prod", brandUserId, true, keep(recent(set.prod, "stat_date")));
  await put("cre", brandUserId, true, keep(recent(set.cre, "stat_date")));
  await put("attr", brandUserId, true, keep(set.attr));
  await put("stat", brandUserId, true, keep(recent(set.stat, "snap_date")));
  await put("posts", brandUserId, true, keep(set.posts));
  await put("pday", brandUserId, true, keep(recent(set.pday, "snap_date")));
  await put("hour", brandUserId, true, keep(recent(set.hour, "stat_hour")));
  await put("ghour", brandUserId, true, keep(set.ghour));
  await putSnaps(brandUserId, true, keep(demoSnaps(set.rooms, now)));
  await put("ttam", brandUserId, true, keep(recent(set.ttam, "stat_date")));

  if (mode === "full") {
    await db
      .prepare(
        `UPDATE tiktok_ads_connections
            SET history_status = 'done', history_cursor = ?::date, history_from = ?::date,
                last_deep_sync_at = now(), last_week_sync_at = now()
          WHERE brand_user_id = ?`
      )
      .run(set.start, set.start, brandUserId);
  }
  return rooms;
}

/**
 * Whether this brand login may ever hold DEMO data (users.brand_demo — only
 * the showcase BRD-001). Every other brand stays empty until a real TikTok
 * connection exists.
 */
export async function demoAllowed(brandUserId: number): Promise<boolean> {
  const r = await db
    .prepare("SELECT brand_demo FROM users WHERE id = ? AND role = 'brand'")
    .get<{ brand_demo: boolean }>(brandUserId);
  return !!r?.brand_demo;
}

/** Start (or restart) a demo connection for a demo-flagged brand. */
export async function connectDemo(brandUserId: number): Promise<void> {
  if (!(await demoAllowed(brandUserId))) throw new Error("Brand ini bukan akaun DEMO.");
  await db
    .prepare(
      `INSERT INTO tiktok_ads_connections (brand_user_id, demo, scope, connected_at)
       VALUES (?, true, 'DEMO', now())
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = true, access_token_enc = NULL, scope = 'DEMO',
         connected_at = now(), last_error = NULL, sync_lock_until = NULL, history_status = 'pending'`
    )
    .run(brandUserId);
  await syncBrand(brandUserId);
}

/* ── Fresh numbers for Auto Rules (WP-11) ─────────────────────────── */

/** One GMV Max LIVE campaign to re-read (names are stored on the room rows, so they must be the real ones). */
export type RoomTarget = { advertiser_id: string; store_id: string; campaign_id: string; campaign_name: string | null; tt_account_name: string | null };

/**
 * WA Report LIVE: right before a report time is built, re-read today's rooms of the report's on-air
 * accounts only (their LIVE campaigns), so Spend / gross are fresh at send. Live lane (first in the
 * shared TikTok budget), hard budget, no brand sync lock (rooms are upserts that only move forward;
 * the regular pass may run alongside). Never a full sync. Returns what it managed in the budget.
 */
export async function freshenLiveRooms(bid: number, targets: RoomTarget[], budgetMs: number): Promise<{ pulled: number; errors: string[] }> {
  if (!targets.length) return { pulled: 0, errors: [] };
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc || !tiktokConfigured()) return { pulled: 0, errors: [] };
  const token = decryptToken(conn.access_token_enc);
  const links = await db
    .prepare(
      `SELECT advertiser_id, advertiser_name, store_id, currency, timezone,
              (rooms_at IS NOT NULL AND rooms_at > now() - interval '2 minutes') AS fresh
         FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> ''`
    )
    .all<Link & { fresh: boolean }>(bid);
  const rates = await rateMap(bid);
  const c: SyncCtx = { bid, token, deadline: Date.now() + budgetMs, errors: [], codes: [], rooms: 0, limited: false, fx: new Map(), tz: new Map() };
  const byPair = new Map<string, Link & { fresh: boolean }>();
  for (const l of links) {
    c.tz.set(l.advertiser_id, tzOffsetHours(l.timezone));
    if (l.currency && l.currency !== HOME_CURRENCY && rates.has(l.currency))
      c.fx.set(l.advertiser_id, { currency: l.currency, per_myr: rates.get(l.currency)! });
    // Same currency rule as the sync: no rate → never stored as RM.
    if (!l.currency || l.currency === HOME_CURRENCY || c.fx.has(l.advertiser_id)) byPair.set(`${l.advertiser_id}|${l.store_id}`, l);
  }
  const today = ymd(nowMYT());
  let pulled = 0;
  // One room report per ad account (pullRoomsMulti); an account the 2-minute pass read under 2 min
  // ago is used as stored.
  const byLink = new Map<string, [string, CampInfo][]>();
  for (const t of targets) {
    const k = `${t.advertiser_id}|${t.store_id}`;
    if (!byPair.has(k)) continue;
    byLink.set(k, [...(byLink.get(k) ?? []), [t.campaign_id, { name: t.campaign_name, acc: t.tt_account_name }]]);
  }
  await withTtContext(bid, "live", budgetMs, async () => {
    for (const [k, camps] of byLink) {
      const l = byPair.get(k)!;
      if (l.fresh) { pulled += camps.length; continue; }
      if (c.limited || left(c) < 2500) break;
      const ok = await step(c, "Room LIVE", () => pullRoomsMulti(c, l, camps, today, today));
      if (ok) pulled += camps.length;
    }
  });
  return { pulled, errors: c.errors };
}

export type FreshNeed = {
  /** Today's product/day for these campaigns (Produk rules). */
  products: boolean;
  /** Today's creative/day (Kreatif rules). */
  creatives: boolean;
  /** Product GMV Max by the hour for these account days: campaign totals or per product. */
  hours: { level: "campaign" | "product"; days: string[] } | null;
};
export type FreshResult = { stale: boolean; at: string | null };

/** Today's numbers count as fresh for 8 min, a past day's hours for 3 h; a failed read pauses 3 min. */
const FRESH_TODAY_MIN = 8, FRESH_PAST_MIN = 180, FAIL_PAUSE_MIN = 3, CLAIM_SEC = 90, WAIT_MS = 6000;
type FreshTask = { cid: string; kind: string };

/**
 * Before an Auto Rule check (cron or "Uji syarat") on a real brand: re-read today's product / creative
 * numbers and the Product hours of the rule's campaigns when older than 8 min. Single flight per
 * (campaign, kind) through tiktok_rule_fresh: the caller that claims a stale row reads TikTok; the others
 * wait up to 6 s for it, then use what is stored. Read only (GMV Max report); a refusal or no time left
 * leaves the stored numbers and returns stale = true. `at` = the oldest refresh time of what was asked.
 */
export async function freshenForRule(bid: number, adv: string, store: string, cids: string[], need: FreshNeed, budgetMs: number): Promise<FreshResult> {
  const today = ymd(nowMYT());
  const uniq = new Map<string, FreshTask>();
  const add = (cid: string, kind: string) => uniq.set(`${cid}|${kind}`, { cid, kind });
  for (const cid of cids) {
    if (need.products) add(cid, "prod");
    if (need.creatives) add(cid, "cre");
    if (need.hours) for (const d of need.hours.days) add(cid, `${need.hours.level === "campaign" ? "hc" : "hp"}:${d}`);
  }
  const tasks = [...uniq.values()];
  if (!tasks.length) return { stale: false, at: null };
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo) return { stale: false, at: null };
  const l = await db
    .prepare("SELECT advertiser_id, advertiser_name, store_id, currency, timezone FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND selected")
    .get<Link>(bid, adv, store);
  if (!l) return { stale: false, at: null };

  const ttlOf = (kind: string) => (kind === "prod" || kind === "cre" || kind.endsWith(`:${today}`) ? FRESH_TODAY_MIN : FRESH_PAST_MIN);
  const status = async () => {
    const rows = await db
      .prepare(
        `SELECT campaign_id, kind, EXTRACT(EPOCH FROM now() - fetched_at)::float8 AS age, fetched_at::text AS fetched_at,
                (claim_until IS NOT NULL AND claim_until > now()) AS busy
           FROM tiktok_rule_fresh WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ANY(?::text[]) AND kind = ANY(?::text[])`
      )
      .all<{ campaign_id: string; kind: string; age: number | null; fetched_at: string | null; busy: boolean }>(
        bid, adv, [...new Set(tasks.map((t) => t.cid))], [...new Set(tasks.map((t) => t.kind))]);
    const m = new Map(rows.map((r) => [`${r.campaign_id}|${r.kind}`, r]));
    return tasks.map((t) => {
      const r = m.get(`${t.cid}|${t.kind}`);
      return { t, fresh: !!r && r.age != null && r.age < ttlOf(t.kind) * 60, busy: !!r?.busy, at: r?.fetched_at ?? null };
    });
  };
  const result = async (): Promise<FreshResult> => {
    const st = await status();
    const ats = st.map((x) => x.at);
    const at = ats.some((x) => !x) ? null : ats.sort()[0] ?? null;
    return { stale: st.some((x) => !x.fresh), at };
  };

  if (!conn.access_token_enc || !tiktokConfigured()) return { ...(await result()), stale: true };
  const rates = await rateMap(bid);
  const fx = new Map<string, { currency: string; per_myr: number }>();
  if (l.currency && l.currency !== HOME_CURRENCY) {
    if (!rates.has(l.currency)) return { ...(await result()), stale: true };
    fx.set(adv, { currency: l.currency, per_myr: rates.get(l.currency)! });
  }

  const claim = async (list: FreshTask[], mins: number): Promise<FreshTask[]> => {
    if (!list.length) return [];
    const rows = await db
      .prepare(
        `INSERT INTO tiktok_rule_fresh AS f (brand_user_id, advertiser_id, campaign_id, kind, claim_until)
         SELECT ?, ?, x.cid, x.kind, now() + make_interval(secs => ?::int) FROM jsonb_to_recordset((?::text)::jsonb) AS x(cid text, kind text)
         ON CONFLICT (brand_user_id, advertiser_id, campaign_id, kind) DO UPDATE SET claim_until = EXCLUDED.claim_until
          WHERE (f.fetched_at IS NULL OR f.fetched_at < now() - make_interval(mins => ?::int))
            AND (f.claim_until IS NULL OR f.claim_until < now())
            AND (f.failed_at IS NULL OR f.failed_at < now() - make_interval(mins => ?::int))
         RETURNING campaign_id, kind`
      )
      .all<{ campaign_id: string; kind: string }>(bid, adv, CLAIM_SEC, JSON.stringify(list), mins, FAIL_PAUSE_MIN);
    return rows.map((r) => ({ cid: r.campaign_id, kind: r.kind }));
  };
  const settle = async (list: FreshTask[], how: "ok" | "failed" | "release") => {
    for (const kind of [...new Set(list.map((t) => t.kind))]) {
      const set = how === "ok" ? "fetched_at = now(), failed_at = NULL," : how === "failed" ? "failed_at = now()," : "";
      await db
        .prepare(`UPDATE tiktok_rule_fresh SET ${set} claim_until = NULL WHERE brand_user_id = ? AND advertiser_id = ? AND kind = ? AND campaign_id = ANY(?::text[])`)
        .run(bid, adv, kind, list.filter((t) => t.kind === kind).map((t) => t.cid));
    }
  };

  let token: string;
  try {
    token = decryptToken(conn.access_token_enc);
  } catch {
    return { ...(await result()), stale: true };
  }
  const mine = [
    ...(await claim(tasks.filter((t) => ttlOf(t.kind) === FRESH_TODAY_MIN), FRESH_TODAY_MIN)),
    ...(await claim(tasks.filter((t) => ttlOf(t.kind) === FRESH_PAST_MIN), FRESH_PAST_MIN)),
  ];
  if (mine.length) {
    const c: SyncCtx = {
      bid, token, deadline: Date.now() + budgetMs, errors: [], codes: [], rooms: 0, limited: false,
      fx, tz: new Map([[adv, tzOffsetHours(l.timezone)]]),
    };
    const done: FreshTask[] = [], failed: FreshTask[] = [];
    const of = (pred: (k: string) => boolean) => mine.filter((t) => pred(t.kind));
    await withTtContext(bid, "sync", budgetMs, async () => {
      for (const t of of((k) => k === "prod")) {
        if (c.limited || left(c) < 3000) break;
        ((await step(c, "Produk", () => pullProducts(c, l, t.cid, today, today))) === null ? failed : done).push(t);
      }
      const cre = of((k) => k === "cre");
      if (cre.length && !c.limited && left(c) >= 4000) {
        const gids = await ruleGids(bid, adv, cre.map((t) => t.cid), today);
        if (!gids.length) done.push(...cre);
        else {
          const ok = await step(c, "Kreatif", async () => { await pullCreatives(c, l, cre.map((t) => t.cid), gids, today, today); return true; });
          (ok ? done : failed).push(...cre);
        }
      }
      for (const kind of [...new Set(of((k) => k.startsWith("hc:")).map((t) => t.kind))]) {
        if (c.limited || left(c) < 3000) break;
        const list = mine.filter((t) => t.kind === kind);
        const ok = await step(c, "Kempen ikut jam", async () => { await pullGmvHourly(c, l, "campaign", list.map((t) => t.cid), kind.slice(3)); return true; });
        (ok ? done : failed).push(...list);
      }
      for (const t of of((k) => k.startsWith("hp:"))) {
        if (c.limited || left(c) < 3000) break;
        const ok = await step(c, "Produk ikut jam", async () => { await pullGmvHourly(c, l, "product", [t.cid], t.kind.slice(3)); return true; });
        (ok ? done : failed).push(t);
      }
    }).catch(() => null);
    await settle(done, "ok");
    await settle(failed, "failed");
    await settle(mine.filter((t) => !done.includes(t) && !failed.includes(t)), "release");
  }
  // Someone else (the cron, another "Uji syarat") is reading the same campaign: wait briefly for it.
  for (const until = Date.now() + WAIT_MS; Date.now() < until;) {
    const st = await status();
    if (!st.some((x) => !x.fresh && x.busy)) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return result();
}

/** Products a Kreatif rule's campaigns sell (last 7 days with activity, or with a known video). */
async function ruleGids(bid: number, adv: string, cids: string[], today: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT item_group_id FROM (
         SELECT item_group_id FROM tiktok_gmv_product_daily
          WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND campaign_id = ANY(?::text[]) AND stat_date >= ?::date - 7
            AND (cost > 0 OR gross_revenue > 0)
         UNION SELECT item_group_id FROM tiktok_gmv_creatives
          WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND campaign_id = ANY(?::text[])
       ) x WHERE item_group_id IS NOT NULL AND item_group_id NOT IN ('', '-1')`
    )
    .all<{ item_group_id: string }>(bid, adv, cids, today, bid, adv, cids);
  return rows.map((r) => r.item_group_id);
}
