import db from "@/lib/db";
import { HOME_CURRENCY, rateMap, tzOffsetHours } from "@/lib/fx";
import { addDays, decryptToken, nowMYT, num, reportAll, windows, ymd } from "@/lib/tiktokAds";
import { affiliateReport } from "@/lib/affReport";
import { flushApiCalls, withTtContext } from "@/lib/ttLimit";

/**
 * Daily spend check (admin "Semakan Data"): our stored GMV Max spend against TikTok's own
 * campaign-level cost, read fresh (one report per ad account × campaign type × 30 days).
 *
 *   live_day    Σ tiktok_live_rooms.cost by launch day        vs TikTok LIVE cost that day
 *   live_7d     the same over the 7 days ending that day (a LIVE that crosses midnight evens out)
 *   product_day Σ tiktok_gmv_creative_daily.cost (cards + videos) vs TikTok PRODUCT cost that day;
 *               before the creative floor Σ tiktok_gmv_product_daily.cost (detail src "produk")
 *   total_day   brand: Affiliate tab TOTAL SPEND                vs all GMV Max cost (TikTok)
 *
 * Days are the ad account's own days, as TikTok's stat_time_day (launched_at is Malaysia time, moved by
 * the account's UTC offset; Asia/Jakarta = one hour earlier).
 *
 * Floors. A pair is checked from the first day it holds in the campaign table (a day with cost; a pair that
 * holds none: the brand's first). Days before it get no row; any hole after it stays red. Creative floor: the
 * earlier of the brand's first creative day and CRE_FLOOR (where the creative backlog starts). Before it,
 * product_day reads the product table and total_day is at most warn (detail no_creatives): the Affiliate tab
 * cannot hold video spend for a day without creatives.
 *
 * Day edge (a LIVE that crosses midnight). Ours counts a room's whole cost on its launch day; TikTok splits it
 * by day. edge_out(d) = cost after midnight of rooms launched on d; edge_in(d) = cost on d of rooms launched
 * before d. Exact from tiktok_live_hourly where it holds the room's hours, else the room's cost (a bound).
 * live_day uses edge_out(d) and edge_in(d); live_7d edge_out(last day) and edge_in(first day). Ours − TikTok
 * should be + edge_out − edge_in: exact where hours are held (expected), anywhere up to a room's cost where not.
 * An off row inside that range (± the usual tolerance) is warn, "LIVE melintasi tengah malam", with the numbers
 * in detail (edge 1, diff, expected, lo, hi, tol, edge_out, edge_in, src hourly | bound | mixed). Never ok.
 * Outside it the usual rule applies and the numbers stay on the row (edge 0).
 *
 * Off = |ours − TikTok| > 2 % of TikTok AND > RM20. Status:
 *   ok   — not off;
 *   warn — off, but explained: a LIVE day whose 7-day window is fine; a LIVE row within the day-edge
 *          allowance; a brand total whose gap is the spend the Affiliate tab leaves out on purpose
 *          (product cards, spend not matched to an account) plus day-edge LIVE differences, while every
 *          per-account check of that day passes; a brand total before the creative floor;
 *   bad  — off and not explained (a brand total: some per-account check of that day is red).
 * Rows are kept 30 days after they were checked. Brands never see this.
 * Re-checks of older days (a gap re-pull, a creative backlog day read): lib/reconRedo.ts.
 */
type Kind = "live_day" | "live_7d" | "product_day" | "total_day";
type Detail = Record<string, number | string>;
type Out = {
  advertiser_id: string; store_id: string; stat_date: string; kind: Kind;
  ours: number; tiktok: number; status: "ok" | "warn" | "bad"; detail?: Detail;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const off = (ours: number, tiktok: number) => Math.abs(ours - tiktok) > 20 && Math.abs(ours - tiktok) > 0.02 * Math.abs(tiktok);
/** The usual tolerance (what off() lets through): RM20 or 2 % of TikTok, the larger. */
const tol = (tiktok: number) => Math.max(20, 0.02 * Math.abs(tiktok));
/** = lib/tiktokSync CRE_SEED_FROM: from this day a missing creative day is a hole (the creative backlog re-reads it). */
const CRE_FLOOR = "2026-11-23";

const H = 3_600_000, DAY = 86_400_000;
/** "YYYY-MM-DDTHH:MI:SS" wall time → ms on a UTC clock (no zone maths). */
const wall = (s: string) => Date.parse(`${s}Z`);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type Room = { l: string; e: string | null; cid: string; c: number; st: string | null };
type Edge = { exact: number; bound: number };
function edgeAdd(m: Map<string, Edge>, d: string, v: number, exact: boolean) {
  const e = m.get(d) ?? { exact: 0, bound: 0 };
  if (exact) e.exact += v; else e.bound += v;
  m.set(d, e);
}

/**
 * Rooms by the ad account's day, and the day-edge amounts (see the header). shiftH = 8 − the account's UTC
 * offset. hourly: campaign_id → [Malaysia-time hour start (wall ms), cost][] from tiktok_live_hourly.
 */
function roomDays(rooms: Room[], hourly: Map<string, [number, number][]>, shiftH: number) {
  const byDay = new Map<string, number>();
  const out = new Map<string, Edge>(), inn = new Map<string, Edge>();
  const nowLocal = Date.now() + 8 * H - shiftH * H;
  for (const r of rooms) {
    const cost = Number(r.c) || 0;
    const L = wall(r.l) - shiftH * H;
    const ld = dayOf(L);
    byDay.set(ld, (byDay.get(ld) ?? 0) + cost);
    if (cost <= 0) continue;
    // End: ended_at; a room still on air runs to now; no end and not on air = unknown → no allowance.
    const E = r.e ? wall(r.e) - shiftH * H : r.st === "ONGOING" ? nowLocal : null;
    if (E == null) continue;
    const m1 = Date.parse(`${ld}T00:00:00Z`) + DAY;
    if (E <= m1) continue;
    const hrs = (hourly.get(r.cid) ?? []).map(([h, c]) => [h - shiftH * H, c] as [number, number])
      .filter(([h]) => h >= L - H && h < E);
    if (hrs.length) {
      // The room's hours are held: what it spent after midnight, on the day it was spent.
      let after = 0;
      for (const [h, c] of hrs) {
        if (h < m1) continue;
        after += c;
        edgeAdd(inn, dayOf(h), c, true);
      }
      edgeAdd(out, ld, after, true);
    } else {
      // No hours held: the room's whole cost bounds what fell after midnight, on each day it ran into.
      edgeAdd(out, ld, cost, false);
      for (let d = addDays(ld, 1); d <= dayOf(E - 1); d = addDays(d, 1)) edgeAdd(inn, d, cost, false);
    }
  }
  return { byDay, out, inn };
}

/**
 * The day-edge check of an off LIVE row (null: no room crossed that midnight, the rule does not apply).
 * Ours − TikTok should be what midnight moved: + edge_out − edge_in. Held hours give it exactly (expected);
 * a room without hours could have moved anything up to its cost, out (+) or in (−). Within [lo, hi] (+ the
 * usual tolerance either side) the row is explained (edge 1, warn); outside it stays as the usual rule says,
 * with the numbers kept (edge 0).
 */
function edgeCheck(ours: number, tiktok: number, eo: Edge | undefined, ei: Edge | undefined): { within: boolean; detail: Detail } | null {
  const oE = eo?.exact ?? 0, oB = eo?.bound ?? 0, iE = ei?.exact ?? 0, iB = ei?.bound ?? 0;
  if (!(oE + oB + iE + iB > 0)) return null;
  const diff = ours - tiktok, t = tol(tiktok);
  const expected = oE - iE;
  const lo = expected - iB - t, hi = expected + oB + t;
  const within = diff >= lo && diff <= hi;
  const bound = oB + iB, exact = oE + iE;
  return {
    within,
    detail: {
      edge: within ? 1 : 0, diff: r2(diff), expected: r2(expected), lo: r2(lo), hi: r2(hi), tol: r2(t),
      edge_out: r2(oE + oB), edge_in: r2(iE + iB), src: bound > 0 ? (exact > 0 ? "mixed" : "bound") : "hourly",
    },
  };
}

/** TikTok's GMV Max cost per day for one ad account and campaign type (RM). */
async function tiktokCost(
  token: string, adv: string, store: string, type: "LIVE" | "PRODUCT", from: string, to: string, perMyr: number
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [s, e] of windows(from, to, 30)) {
    const list = await reportAll(token, {
      advertiser_id: adv, store_ids: [store], start_date: s, end_date: e,
      dimensions: ["advertiser_id", "stat_time_day"], metrics: ["cost"],
      filtering: { gmv_max_promotion_types: [type] },
    });
    for (const r of list) {
      const d = String(r.dimensions?.stat_time_day ?? "").slice(0, 10);
      if (d) out.set(d, (out.get(d) ?? 0) + num(r.metrics?.cost) / perMyr);
    }
  }
  return out;
}

const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

/**
 * Check one brand for [from, to] (the accounts' days). Returns the rows written; throws only when the brand
 * cannot be read at all (no token). A rate refusal part-way leaves the days already checked.
 * markRun false (a re-check of older days, a repair week): tiktok_recon_runs is left alone, so the day's
 * own daily check still runs.
 */
export async function runSpendRecon(
  bid: number, from: string, to: string, budgetMs = 40_000, opts: { markRun?: boolean } = {}
): Promise<{ rows: number; error?: string }> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return { rows: 0, error: "Tiada sambungan GMV Max" };
  const token = decryptToken(conn.access_token_enc);
  const links = await db
    .prepare(
      `SELECT advertiser_id, store_id, currency, timezone FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> '' ORDER BY advertiser_id`
    )
    .all<{ advertiser_id: string; store_id: string; currency: string | null; timezone: string | null }>(bid);
  const rates = await rateMap(bid);
  // Floors: each pair's first held campaign day (a day with cost; the index on store spend), the brand's first
  // creative day (the index on (brand, stat_date)).
  const firsts = await db
    .prepare(
      `SELECT l.advertiser_id, l.store_id,
              (SELECT to_char(MIN(d.stat_date), 'YYYY-MM-DD') FROM tiktok_gmv_campaign_daily d
                WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id AND d.store_id = l.store_id
                  AND NOT d.demo AND d.cost > 0) AS camp
         FROM tiktok_ads_links l WHERE l.brand_user_id = ? AND l.selected AND l.store_id <> ''`
    )
    .all<{ advertiser_id: string; store_id: string; camp: string | null }>(bid);
  const campFrom = new Map(firsts.map((r) => [`${r.advertiser_id}|${r.store_id}`, r.camp]));
  const brandFirst = firsts.map((r) => r.camp).filter((x): x is string => !!x).sort()[0] ?? null;
  const creFirst = await db
    .prepare("SELECT to_char(MIN(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_gmv_creative_daily WHERE brand_user_id = ? AND NOT demo")
    .get<{ d: string | null }>(bid);
  const creFloor = creFirst?.d && creFirst.d < CRE_FLOOR ? creFirst.d : CRE_FLOOR;
  // TikTok reads first (up to ~60 % of the budget), then the brand totals from our own tables.
  const hardEnd = Date.now() + budgetMs;
  const tkEnd = hardEnd - Math.min(20_000, Math.round(budgetMs * 0.4));
  const out: Out[] = [];
  let error: string | undefined;
  // From 6 days earlier so the first days' 7-day windows are whole.
  const from7 = addDays(from, -6);
  const span = days(from, to);
  const tkTotal = new Map<string, number>();

  await withTtContext(bid, "sync", tkEnd - Date.now(), async () => {
    for (const l of links) {
      if (Date.now() > tkEnd - 6_000) { error = "masa tamat"; break; }
      const per = !l.currency || l.currency === HOME_CURRENCY ? 1 : rates.get(l.currency);
      if (!per) continue; // no rate for its currency: the sync skips it too
      let tLive: Map<string, number>, tProd: Map<string, number>;
      try {
        tLive = await tiktokCost(token, l.advertiser_id, l.store_id, "LIVE", from7, to, per);
        tProd = await tiktokCost(token, l.advertiser_id, l.store_id, "PRODUCT", from, to, per);
      } catch (e: any) {
        error = String(e?.message || e).slice(0, 200);
        break;
      }
      for (const d of span) tkTotal.set(d, (tkTotal.get(d) ?? 0) + (tLive.get(d) ?? 0) + (tProd.get(d) ?? 0));
      // Nothing held for this pair (nor the brand) yet: nothing to check against.
      const floor = campFrom.get(`${l.advertiser_id}|${l.store_id}`) ?? brandFirst;
      if (!floor) continue;
      const shiftH = 8 - tzOffsetHours(l.timezone);
      // Two days either side: rooms that ran into the first day, and the timezone move.
      const rooms = await db
        .prepare(
          `SELECT to_char(launched_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS l, to_char(ended_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS e,
                  campaign_id AS cid, cost::float8 AS c, live_status AS st
             FROM tiktok_live_rooms
            WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo AND launched_at IS NOT NULL
              AND launched_at >= ?::date - 2 AND launched_at < ?::date + 2`
        )
        .all<Room>(bid, l.advertiser_id, l.store_id, from7, to);
      const hourly = new Map<string, [number, number][]>();
      const hrs = await db
        .prepare(
          `SELECT campaign_id AS cid, to_char(stat_hour, 'YYYY-MM-DD"T"HH24:MI:SS') AS h, cost::float8 AS c
             FROM tiktok_live_hourly
            WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo
              AND stat_hour >= ?::date - 2 AND stat_hour < ?::date + 3`
        )
        .all<{ cid: string; h: string; c: number }>(bid, l.advertiser_id, from7, to);
      for (const h of hrs) {
        const a = hourly.get(String(h.cid)) ?? [];
        a.push([wall(h.h), Number(h.c) || 0]);
        hourly.set(String(h.cid), a);
      }
      const rd = roomDays(rooms.map((r) => ({ ...r, cid: String(r.cid) })), hourly, shiftH);
      // Product side: creatives from the creative floor, the product table before it.
      const creFrom = from > creFloor ? from : creFloor;
      const creDay = creFrom > to ? new Map<string, number>() : new Map(
        (await db
          .prepare(
            `SELECT to_char(stat_date, 'YYYY-MM-DD') AS d, SUM(cost)::float8 AS c FROM tiktok_gmv_creative_daily
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo
                AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1`
          )
          .all<{ d: string; c: number }>(bid, l.advertiser_id, l.store_id, creFrom, to)).map((r) => [r.d, Number(r.c) || 0])
      );
      const prodTo = to < creFloor ? to : addDays(creFloor, -1);
      const prodDay = from > prodTo ? new Map<string, number>() : new Map(
        (await db
          .prepare(
            `SELECT to_char(stat_date, 'YYYY-MM-DD') AS d, SUM(cost)::float8 AS c FROM tiktok_gmv_product_daily
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo
                AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1`
          )
          .all<{ d: string; c: number }>(bid, l.advertiser_id, l.store_id, from, prodTo)).map((r) => [r.d, Number(r.c) || 0])
      );
      const base = { advertiser_id: l.advertiser_id, store_id: l.store_id };
      for (const d of span) {
        if (d < floor) continue; // before the pair's first held day: no row
        const liveOurs = rd.byDay.get(d) ?? 0, liveTk = tLive.get(d) ?? 0;
        let w7o = 0, w7t = 0, first = d;
        for (let k = 0; k < 7; k++) {
          const x = addDays(d, -k);
          if (x < floor) break;
          w7o += rd.byDay.get(x) ?? 0; w7t += tLive.get(x) ?? 0; first = x;
        }
        const weekOff = off(w7o, w7t);
        // An idle account (nothing on either side) adds no row.
        if (liveOurs || liveTk) {
          let status: Out["status"] = "ok";
          let detail: Detail | null = null;
          if (off(liveOurs, liveTk)) {
            if (!weekOff) status = "warn";
            else {
              const e = edgeCheck(liveOurs, liveTk, rd.out.get(d), rd.inn.get(d));
              detail = e?.detail ?? null;
              status = e?.within ? "warn" : "bad";
            }
          }
          out.push({ ...base, stat_date: d, kind: "live_day", ours: liveOurs, tiktok: liveTk, status, ...(detail ? { detail } : {}) });
        }
        if (w7o || w7t) {
          // The window's own edges: rooms launched on its last day that ran past midnight, and rooms launched
          // before its first day that ran into it.
          const e = weekOff ? edgeCheck(w7o, w7t, rd.out.get(d), rd.inn.get(first)) : null;
          out.push({ ...base, stat_date: d, kind: "live_7d", ours: w7o, tiktok: w7t,
            status: !weekOff ? "ok" : e?.within ? "warn" : "bad", ...(e ? { detail: e.detail } : {}) });
        }
        const useProd = d < creFloor;
        const prodOurs = (useProd ? prodDay : creDay).get(d) ?? 0, prodTk = tProd.get(d) ?? 0;
        if (prodOurs || prodTk)
          out.push({ ...base, stat_date: d, kind: "product_day", ours: prodOurs, tiktok: prodTk,
            status: off(prodOurs, prodTk) ? "bad" : "ok", ...(useProd ? { detail: { src: "produk" } } : {}) });
      }
    }
  });

  // Brand total vs the Affiliate tab (only when every account was read).
  const shop = await db
    .prepare("SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ shop_id: string }>(bid);
  if (!error && shop && brandFirst) {
    const dayBad = new Set(out.filter((o) => o.status === "bad" && o.kind !== "live_day").map((o) => o.stat_date));
    for (const d of span) {
      if (d < brandFirst) continue; // before the brand's first held day: no row
      if (Date.now() > hardEnd - 3_000) { error = "masa tamat (jumlah brand)"; break; }
      const tk = tkTotal.get(d) ?? 0;
      const rep = await affiliateReport(bid, shop.shop_id, d, d, true, false).catch(() => null);
      if (!rep) continue;
      const ours = rep.rows.reduce((a, r) => a + (Number(r.spend) || 0), 0);
      if (!ours && !tk) continue;
      // What the tab leaves out on purpose: product-card spend, video spend with no account,
      // and GMV Max rooms not matched to a Seller Center LIVE.
      const parts = await db
        .prepare(
          `SELECT
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_gmv_creative_daily
               WHERE brand_user_id = ? AND NOT demo AND stat_date = ?::date AND item_id = '-1') AS card,
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_gmv_creative_daily
               WHERE brand_user_id = ? AND NOT demo AND stat_date = ?::date AND item_id <> '-1') AS videos,
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_live_rooms
               WHERE brand_user_id = ? AND NOT demo AND launched_at >= ?::date AND launched_at < ?::date + 1) AS rooms`
        )
        .get<{ card: number; videos: number; rooms: number }>(bid, d, bid, d, bid, d, d);
      const card = Number(parts?.card) || 0, videos = Number(parts?.videos) || 0, roomsAll = Number(parts?.rooms) || 0;
      const videoUnmatched = rep.spend_unmatched || 0;
      const liveMatched = Math.max(0, ours - (videos - videoUnmatched));
      const liveUnmatched = Math.max(0, roomsAll - liveMatched);
      // tk − (rooms + creatives): what the per-account LIVE / product rows of the day already show.
      const dataDiff = tk - roomsAll - (card + videos);
      // Before the creative floor the tab has no video spend to show: at most warn (the product rows check the day).
      const noCre = d < creFloor;
      out.push({
        advertiser_id: "", store_id: "", stat_date: d, kind: "total_day", ours, tiktok: tk,
        status: !off(ours, tk) ? "ok" : noCre || !dayBad.has(d) ? "warn" : "bad",
        detail: {
          product_card: r2(card), video_unmatched: r2(videoUnmatched), live_unmatched: r2(liveUnmatched), data_diff: r2(dataDiff),
          ...(noCre ? { no_creatives: 1 } : {}),
        },
      });
    }
  }

  if (out.length) {
    const rows = out.map((o) => ({
      ...o, ours: r2(o.ours), tiktok: r2(o.tiktok), diff: r2(o.ours - o.tiktok),
      pct: o.tiktok ? r2(((o.ours - o.tiktok) / o.tiktok) * 100) : null, detail: o.detail ?? null,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await db
        .prepare(
          `INSERT INTO tiktok_spend_recon
             (brand_user_id, advertiser_id, store_id, stat_date, kind, ours, tiktok, diff, pct, ok, status, detail, checked_at)
           SELECT ?, x.advertiser_id, x.store_id, x.stat_date, x.kind, x.ours, x.tiktok, x.diff, x.pct,
                  x.status <> 'bad', x.status, x.detail, now()
             FROM jsonb_to_recordset((?::text)::jsonb) AS x(advertiser_id text, store_id text, stat_date date, kind text,
                  ours numeric, tiktok numeric, diff numeric, pct numeric, status text, detail jsonb)
           ON CONFLICT (brand_user_id, advertiser_id, store_id, stat_date, kind) DO UPDATE
             SET ours = EXCLUDED.ours, tiktok = EXCLUDED.tiktok, diff = EXCLUDED.diff, pct = EXCLUDED.pct,
                 ok = EXCLUDED.ok, status = EXCLUDED.status, detail = EXCLUDED.detail, checked_at = now()`
        )
        .run(bid, JSON.stringify(rows.slice(i, i + 500)));
    }
  }
  if (opts.markRun !== false)
    await db
      .prepare(
        `INSERT INTO tiktok_recon_runs (brand_user_id, last_run_on, last_run_at, error) VALUES (?, ?::date, now(), ?)
         ON CONFLICT (brand_user_id) DO UPDATE SET last_run_on = EXCLUDED.last_run_on, last_run_at = now(), error = EXCLUDED.error`
      )
      .run(bid, ymd(nowMYT()), error ?? null);
  await db.prepare("DELETE FROM tiktok_spend_recon WHERE checked_at < now() - interval '30 days'").run().catch(() => null);
  await flushApiCalls();
  return { rows: out.length, error };
}

/**
 * Brands due their daily check: from 07:00 MYT, once the day's re-pull has run (last_week_sync_at
 * today — it runs 00:00–07:00), or from 10:00 whatever it did. One run a day per brand. (Was 08:30:
 * moved before the 08:00 LIVE start so it stays off the morning WhatsApp report slots.)
 */
export async function reconDue(): Promise<number[]> {
  const now = nowMYT();
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (mins < 7 * 60) return [];
  const rows = await db
    .prepare(
      `SELECT c.brand_user_id FROM tiktok_ads_connections c
         LEFT JOIN tiktok_recon_runs r USING (brand_user_id)
        WHERE NOT c.demo AND c.access_token_enc IS NOT NULL
          AND (r.last_run_on IS NULL OR r.last_run_on < ?::date)
          AND (? OR (c.last_week_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = ?::date)
        ORDER BY c.brand_user_id`
    )
    .all<{ brand_user_id: number }>(ymd(now), mins >= 600, ymd(now));
  return rows.map((r) => Number(r.brand_user_id));
}

/** Yesterday plus the 7 days before it, MYT. */
export const reconWindow = () => {
  const today = ymd(nowMYT());
  return { from: addDays(today, -8), to: addDays(today, -1) };
};
