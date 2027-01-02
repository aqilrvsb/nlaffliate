import db from "@/lib/db";
import { dbJson } from "@/lib/dbJson";
import { withTtContext } from "@/lib/ttLimit";
import { recordSync } from "@/lib/syncHealth";
import { backfillGate } from "@/lib/backfill";
import { recordSyncSample } from "@/lib/syncProgress";
import { shopHealth } from "@/lib/shopHealth";
import { creatorProductsDue, pullCreatorProducts } from "@/lib/shopCreatorProducts";
import { DEMO_ONAIR_ELSEWHERE, DEMO_ONAIR_NO_IDENTITY, SAMPLE_SHOP, demoPersona, personaRows } from "@/lib/demoPersona";
import { addDays, decryptToken, encryptToken, nowMYT, ts, ymd } from "@/lib/tiktokAds";
import {
  amt, getLiveMinutes, getShopHourly, getShopLiveToday, getShopLives, getShopPerformance, getShopProducts,
  getShopVideos, int, refreshShopToken, shopAppKey, shopConfigured, ShopError, type LiveAccountType,
} from "@/lib/tiktokShop";

/** Shown on Sambungan when a connection's tokens belong to another (older) TikTok Shop app. */
export const SHOP_APP_CHANGED =
  "Aplikasi TikTok Shop NL Affiliate Army telah dikemas kini — sila sambung semula TikTok Shop supaya kemas kini diteruskan.";

/**
 * Phase 2 sync: TikTok Shop analytics → tiktok_shop_* tables.
 *
 * Cadence (driven by /api/cron/tiktok-sync):
 *  - every run: today's real-time LIVE total (overview `today=true`) and
 *    today's whole-shop GMV per hour (+ yesterday's until 04:00 MYT);
 *  - every ~3 h: last 3 days (shop daily, LIVE sessions ×3 account types,
 *    products + videos + shop-per-hour per day) — analytics are T+1, so this settles them;
 *  - every run, time left: per-minute curves of up to 6 ended official/marketing LIVEs;
 *  - first connect: 90 days back in 7-day chunks, one chunk per run.
 * Access tokens (7 days) are refreshed when < 2 days remain.
 */

type Row = Record<string, unknown>;
type Col = [string, string];

async function upsert(
  table: string, key: string[], cols: Col[], bid: number, demo: boolean, rows: Row[], guard?: string
): Promise<number> {
  if (!rows.length) return 0;
  const uniq = new Map<string, Row>();
  for (const r of rows) uniq.set(key.map((k) => String(r[k] ?? "")).join("\u0001"), r);
  const list = [...uniq.values()];
  const names = cols.map((c) => c[0]);
  const upd = names.filter((n) => !key.includes(n)).map((n) => `${n} = EXCLUDED.${n}`);
  const sql = `INSERT INTO ${table} (brand_user_id, demo, synced_at, ${names.join(", ")})
    SELECT ?, ?, now(), ${names.map((n) => `x.${n}`).join(", ")}
      FROM jsonb_to_recordset((?::text)::jsonb) AS x(${cols.map(([n, t]) => `${n} ${t}`).join(", ")})
    ON CONFLICT (brand_user_id, ${key.join(", ")})
    DO UPDATE SET ${[...upd, "demo = EXCLUDED.demo", "synced_at = now()"].join(", ")}${guard ? ` WHERE ${guard}` : ""}`;
  for (let i = 0; i < list.length; i += 500) {
    await db.prepare(sql).run(bid, demo, dbJson(list.slice(i, i + 500)));
  }
  return list.length;
}

const N = "numeric", I = "integer", B = "bigint", TX = "text", D = "date", TS = "timestamp";
const DAILY: Col[] = [
  ["shop_id", TX], ["stat_date", D], ["currency", TX], ["gmv", N], ["orders", I], ["sku_orders", I], ["items_sold", I],
  ["customers", I], ["refunds", N], ["cancellations_returns", I], ["live_gmv", N], ["video_gmv", N], ["card_gmv", N],
  ["creator_live_gmv", N], ["seller_live_gmv", N], ["creator_video_gmv", N], ["seller_video_gmv", N],
  ["affiliate_card_gmv", N], ["seller_card_gmv", N], ["shop_tab_gmv", N], ["search_gmv", N], ["other_source_gmv", N],
  ["visitors", I], ["page_views", I], ["conversion_rate", N], ["product_impressions", B], ["product_clicks", B],
];
const LIVES: Col[] = [
  ["shop_id", TX], ["live_id", TX], ["stat_date", D], ["account_type", TX], ["title", TX], ["started_at", TS],
  ["ended_at", TS], ["creator_username", TX], ["creator_nickname", TX], ["author_type", TX], ["gmv", N],
  ["direct_gmv", N], ["orders", I], ["sku_orders", I], ["items_sold", I], ["customers", I], ["products_sold", I],
  ["views", B], ["viewers", B], ["pcu", I], ["avg_view_secs", I], ["impressions", B], ["product_impressions", B],
  ["product_clicks", B], ["likes", B], ["comments", B], ["shares", B], ["new_followers", B],
];
const PRODUCTS: Col[] = [
  ["shop_id", TX], ["product_id", TX], ["stat_date", D], ["title", TX], ["image_url", TX], ["listing_status", TX],
  ["gmv", N], ["orders", I], ["sku_orders", I], ["items_sold", I], ["impressions", B], ["clicks", B], ["customers", I],
];
const VIDEOS: Col[] = [
  ["shop_id", TX], ["video_id", TX], ["stat_date", D], ["title", TX], ["creator_username", TX], ["author_type", TX],
  ["posted_at", TS], ["duration_secs", I], ["product_name", TX], ["gmv", N], ["direct_gmv", N], ["sku_orders", I],
  ["items_sold", I], ["views", B], ["product_impressions", B], ["product_clicks", B], ["likes", B], ["comments", B],
  ["shares", B], ["new_followers", B],
];

/** hour 0–23 = that hour; hour -1 = the whole day (overall, incl. ready_at). */
const HOURLY: Col[] = [
  ["shop_id", TX], ["stat_date", D], ["hour", I], ["gmv", N], ["items_sold", I], ["customers", I], ["visitors", I],
  ["ready_at", TS],
];
const MINUTES: Col[] = [
  ["shop_id", TX], ["live_id", TX], ["minute_at", TS], ["viewers", I], ["views", I], ["gmv", N], ["sku_orders", I],
  ["items_sold", I], ["impressions", I], ["product_clicks", I], ["likes", I], ["comments", I], ["shares", I],
  ["new_followers", I],
];
const putHourly = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_hourly", ["shop_id", "stat_date", "hour"], HOURLY, bid, demo, rows);
const putMinutes = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_live_minutes", ["shop_id", "live_id", "minute_at"], MINUTES, bid, demo, rows);

const putDaily = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_daily", ["shop_id", "stat_date"], DAILY, bid, demo, rows);
// A LIVE crossing a window edge is seen twice; keep the fuller reading.
const putLives = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_lives", ["shop_id", "live_id"], LIVES, bid, demo, rows,
    "tiktok_shop_lives.views <= EXCLUDED.views");
const putProducts = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_product_daily", ["shop_id", "product_id", "stat_date"], PRODUCTS, bid, demo, rows);
const putVideos = (bid: number, demo: boolean, rows: Row[]) =>
  upsert("tiktok_shop_video_daily", ["shop_id", "video_id", "stat_date"], VIDEOS, bid, demo, rows);

/* ── API → row mapping ──────────────────────────────────────────── */

/**
 * TikTok time → Malaysia wall-clock "YYYY-MM-DD HH:MM:SS". Older endpoint versions
 * send unix seconds (UTC); shop_lives/performance 202609 sends the shop-local
 * datetime string itself ("2026-12-12 09:18:56" = unix 1797038336 + 8 h), which is
 * kept as is. Reading only the unix form made every 202609 LIVE map to null.
 */
const wall = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(s);
  if (m) return `${m[1]} ${m[2]}`;
  const n = Number(s);
  return s && Number.isFinite(n) && n > 0 ? ts(new Date(n * 1000 + 8 * 3600_000)) : null;
};

function mapHourly(h: Awaited<ReturnType<typeof getShopHourly>>, shopId: string, date: string): Row[] {
  const rows: Row[] = h.intervals
    .filter((iv) => Number.isInteger(Number(iv.index)) && Number(iv.index) >= 0 && Number(iv.index) <= 23)
    .map((iv) => ({
      shop_id: shopId, stat_date: date, hour: Number(iv.index), gmv: amt(iv.gmv), items_sold: int(iv.items_sold),
      customers: int(iv.customers), visitors: int(iv.visitors), ready_at: null,
    }));
  if (h.overall)
    rows.push({
      shop_id: shopId, stat_date: date, hour: -1, gmv: amt(h.overall.gmv), items_sold: int(h.overall.items_sold),
      customers: int(h.overall.customers), visitors: int(h.overall.visitors), ready_at: wall(h.readyTs),
    });
  return rows;
}

function mapMinutes(ivs: any[], shopId: string, liveId: string): Row[] {
  return ivs
    .map((iv) => {
      const s = iv.sales ?? {}, t = iv.traffic ?? {}, x = iv.interactions ?? {}, c = iv.conversion ?? {};
      const at = wall(iv.start_time);
      if (!at) return null;
      return {
        shop_id: shopId, live_id: liveId, minute_at: at, viewers: int(t.viewers), views: int(t.views), gmv: amt(s.gmv),
        sku_orders: int(s.sku_orders ?? c.created_sku_orders), items_sold: int(s.items_sold), impressions: int(t.impressions),
        product_clicks: int(t.product_clicks), likes: int(x.likes), comments: int(x.comments), shares: int(x.shares),
        new_followers: int(x.new_followers),
      };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
}

function mapDaily(iv: any, shopId: string): Row {
  const s = iv.sales ?? {}, b = iv.breakdowns ?? {}, t = iv.traffic ?? {}, sts = b.shop_tab_and_search ?? {};
  return {
    shop_id: shopId, stat_date: String(iv.start_date).slice(0, 10), currency: s.gmv?.currency ?? null,
    gmv: amt(s.gmv), orders: int(s.orders_count), sku_orders: int(s.sku_orders_count), items_sold: int(s.items_sold),
    customers: int(s.customers_count), refunds: amt(s.refunds), cancellations_returns: int(s.cancellations_and_returns),
    live_gmv: amt(s.live_attributed_gmv), video_gmv: amt(s.video_attributed_gmv), card_gmv: amt(s.product_card_attributed_gmv),
    creator_live_gmv: amt(s.creator_live_attributed_gmv), seller_live_gmv: amt(s.seller_live_attributed_gmv),
    creator_video_gmv: amt(s.creator_video_attributed_gmv), seller_video_gmv: amt(s.seller_video_attributed_gmv),
    affiliate_card_gmv: amt(b.affiliate_product_card_attributed_gmv), seller_card_gmv: amt(b.seller_product_card_gmv),
    shop_tab_gmv: amt(sts.shop_tab_attributed), search_gmv: amt(sts.search_attributed), other_source_gmv: amt(sts.others),
    visitors: int(t.avg_visitors), page_views: int(t.avg_page_views),
    conversion_rate: Number(t.avg_conversation_rate) || 0,
    product_impressions: int(t.product_impressions), product_clicks: int(t.product_clicks),
  };
}

function mapLive(s: any, shopId: string, accountType: string): Row | null {
  const started = wall(s.start_time);
  if (!s?.id || !started) return null;
  const sales = s.sales_performance ?? {}, tr = s.traffic ?? {}, ip = s.interaction_performance;
  return {
    shop_id: shopId, live_id: String(s.id), stat_date: started.slice(0, 10), account_type: accountType,
    title: s.title ?? null, started_at: started, ended_at: wall(s.end_time),
    creator_username: s.creator?.user_name ?? null, creator_nickname: s.creator?.nick_name ?? null,
    author_type: s.creator?.author_type ?? null,
    // 202609 has no separate order count for a LIVE: SKU orders is TikTok's order figure there.
    gmv: amt(sales.live_attributed_gmv), direct_gmv: amt(sales.live_gmv),
    orders: int(sales.live_attributed_orders ?? sales.live_attributed_sku_orders),
    sku_orders: int(sales.live_attributed_sku_orders), items_sold: int(sales.live_attributed_items_sold),
    customers: int(sales.attributed_customers), products_sold: int(sales.products_sold),
    views: int(tr.views), viewers: int(tr.viewers), pcu: int(tr.pcu),
    avg_view_secs: int(tr.avg_viewing_duration_per_viewer ?? tr.avg_viewing_duration),
    impressions: int(tr.impressions), product_impressions: int(tr.product_impressions), product_clicks: int(tr.product_clicks),
    // Engagement is only returned for official / marketing accounts.
    likes: ip ? int(ip.likes) : null, comments: ip ? int(ip.comments) : null,
    shares: ip ? int(ip.shares) : null, new_followers: ip ? int(ip.new_followers) : null,
  };
}

function mapProduct(p: any, shopId: string, day: string): Row | null {
  const t = p.total_performance ?? {}, info = p.product_info ?? {};
  const r: Row = {
    shop_id: shopId, product_id: String(p.id), stat_date: day, title: info.title ?? null,
    image_url: info.image_url ?? null, listing_status: info.listing_status ?? null,
    gmv: amt(t.gmv), orders: int(t.orders), sku_orders: int(t.sku_orders), items_sold: int(t.items_sold),
    impressions: int(t.product_impressions), clicks: int(t.product_clicks), customers: int(t.estimated_customers),
  };
  return p.id && (Number(r.gmv) > 0 || Number(r.impressions) > 0) ? r : null;
}

function mapVideo(v: any, shopId: string, day: string): Row | null {
  const r: Row = {
    shop_id: shopId, video_id: String(v.id), stat_date: day, title: v.title ?? null,
    creator_username: v.creator?.user_name ?? v.username ?? null, author_type: v.creator?.author_type ?? null,
    posted_at: /^\d{4}-\d{2}-\d{2}/.test(String(v.video_post_time ?? "")) ? String(v.video_post_time).slice(0, 19) : null,
    duration_secs: v.duration == null ? null : int(v.duration), product_name: v.products?.[0]?.name ?? null,
    gmv: amt(v.attributed_gmv ?? v.gmv), direct_gmv: amt(v.gmv), sku_orders: int(v.sku_orders), items_sold: int(v.items_sold),
    views: int(v.views), product_impressions: int(v.product_impressions), product_clicks: int(v.product_clicks),
    likes: int(v.likes), comments: int(v.comments), shares: int(v.shares), new_followers: int(v.new_followers),
  };
  return v.id && (Number(r.gmv) > 0 || Number(r.views) > 0) ? r : null;
}

/* ── Real sync ──────────────────────────────────────────────────── */

const ACCOUNT_TYPES: LiveAccountType[] = ["OFFICIAL_ACCOUNTS", "MARKETING_ACCOUNTS", "AFFILIATE_ACCOUNTS"];
const HISTORY_DAYS = 90;
const CHUNK_DAYS = 7;
const RECENT_DAYS = 3;
/**
 * Per-hour shop performance and per-minute LIVE data: TikTok refuses any date
 * earlier than 7 days before its latest available date ("date cannot be earlier
 * than 7 days before the latest available date"), whatever the docs say about 30.
 * Anchored on today, so the window is always inside TikTok's (latest ≤ today);
 * rows are kept, so the per-hour history still grows day by day from the connect date.
 */
const FINE_DAYS = 7;

/** errors: per-endpoint failures (non-fatal); ok: calls that succeeded this run. */
type Ctx = { bid: number; token: string; cipher: string; shopId: string; deadline: number; errors: string[]; ok: number; codes: number[] };
const left = (c: Ctx) => c.deadline - Date.now();

async function step<X>(c: Ctx, label: string, fn: () => Promise<X>): Promise<X | null> {
  if (left(c) < 4000) throw new Error("__budget__");
  try {
    const r = await fn();
    c.ok++;
    return r;
  } catch (e: any) {
    if (e?.message === "__budget__") throw e;
    if (typeof e?.code === "number" && e.code) c.codes.push(e.code);
    c.errors.push(`${label}: ${String(e?.message || e).slice(0, 120)}`);
    return null;
  }
}

/**
 * Pull one inclusive [from, to] window. Each endpoint is independent: one
 * failing never stops the others. Returns true only when the window finished
 * inside the time budget AND the core daily shop call succeeded, so a window is
 * never marked done (nor the history cursor moved past it) on a failed pull —
 * it is simply retried next run.
 */
async function pullShopWindow(c: Ctx, from: string, to: string, pages: number): Promise<boolean> {
  try {
    const perf = await step(c, "shop", () => getShopPerformance(c.token, c.cipher, from, addDays(to, 1)));
    if (perf) {
      await putDaily(c.bid, false, perf.intervals.map((iv) => mapDaily(iv, c.shopId)));
      if (perf.latest) // never move backwards (history chunks can report an older date)
        await db
          .prepare(
            `UPDATE tiktok_shop_connections
                SET latest_available_date = GREATEST(COALESCE(latest_available_date, ?::date), ?::date)
              WHERE brand_user_id = ?`
          )
          .run(perf.latest, perf.latest, c.bid);
    }
    // One extra day so a LIVE that crosses midnight at the window edge is read in full.
    for (const t of ACCOUNT_TYPES) {
      const r = await step(c, `live ${t}`, () => getShopLives(c.token, c.cipher, from, addDays(to, 2), t));
      if (r) await putLives(c.bid, false, r.sessions.map((s) => mapLive(s, c.shopId, t)).filter((x): x is Row => !!x));
    }
    const today = ymd(nowMYT());
    for (let d = to; d >= from; d = addDays(d, -1)) {
      const day = d;
      // Per-hour shop GMV (Masa Terbaik): TikTok serves only the last 7 days; today is pulled every run.
      if (day < today && day >= addDays(today, -(FINE_DAYS - 1))) {
        const h = await step(c, "hourly", () => getShopHourly(c.token, c.cipher, day));
        if (h) await putHourly(c.bid, false, mapHourly(h, c.shopId, day));
      }
      const prods = await step(c, "products", () => getShopProducts(c.token, c.cipher, day, addDays(day, 1), pages));
      if (prods) await putProducts(c.bid, false, prods.map((p) => mapProduct(p, c.shopId, day)).filter((x): x is Row => !!x));
      const vids = await step(c, "videos", () => getShopVideos(c.token, c.cipher, day, addDays(day, 1), pages));
      if (vids) await putVideos(c.bid, false, vids.map((v) => mapVideo(v, c.shopId, day)).filter((x): x is Row => !!x));
    }
    return !!perf;
  } catch (e: any) {
    if (e?.message === "__budget__") return false;
    throw e;
  }
}

type ShopState = {
  demo: boolean; access_token_enc: string | null; refresh_token_enc: string | null; app_key: string | null;
  access_soon: boolean; refresh_dead: boolean; recent_due: boolean; demo_due: boolean;
  /** Database back-pressure (syncShop opts.light): today only. */
  light?: boolean;
  history_status: string; history_cursor: string | null; history_from: string | null;
};

async function freshToken(bid: number, st: ShopState): Promise<string> {
  if (!st.access_token_enc) throw new Error("Tiada token TikTok Shop — sila sambung semula.");
  if (!st.access_soon) return decryptToken(st.access_token_enc);
  if (st.refresh_dead || !st.refresh_token_enc)
    throw new Error("Kebenaran TikTok Shop tamat — sila sambung semula di tab Sambungan.");
  let t;
  try {
    t = await refreshShopToken(decryptToken(st.refresh_token_enc));
  } catch (e: any) {
    // TikTok itself refused the refresh token (wrong app / key, expired or revoked):
    // only a new authorisation fixes that, so mark the connection for reconnect.
    // A network / HTTP failure is left as an ordinary error and retried next run.
    if (e instanceof ShopError && e.answered) {
      await db
        .prepare("UPDATE tiktok_shop_connections SET reauth_reason = ? WHERE brand_user_id = ?")
        .run(`Token TikTok Shop ditolak semasa dibaharu: ${e.message} (kod ${e.code})`.slice(0, 300), bid);
      throw new Error("Sila sambung semula TikTok Shop — TikTok menolak token semasa dibaharu.");
    }
    throw e;
  }
  // granted_scopes too (same space-separated format as at connect): if TikTok widens a token's
  // scopes without a new authorisation, the "Sambung semula" scope check sees it. An empty /
  // missing list keeps the stored one.
  await db
    .prepare(
      `UPDATE tiktok_shop_connections
          SET access_token_enc = ?, refresh_token_enc = ?, access_expires_at = ?, refresh_expires_at = ?,
              granted_scopes = COALESCE(?, granted_scopes), last_token_refresh_at = now()
        WHERE brand_user_id = ?`
    )
    .run(encryptToken(t.access_token), encryptToken(t.refresh_token), t.access_expires_at.toISOString(),
      t.refresh_expires_at.toISOString(), t.granted_scopes.length ? t.granted_scopes.join(" ") : null, bid);
  return t.access_token;
}

async function syncShopReal(
  bid: number, st: ShopState, budgetMs: number, mode: "full" | "live" = "full"
): Promise<{ errors: string[]; ok: number; codes: number[] }> {
  const token = await freshToken(bid, st);
  const shop = await db
    .prepare("SELECT shop_id, cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ shop_id: string; cipher: string }>(bid);
  if (!shop) return { errors: [], ok: 0, codes: [] }; // nothing picked yet
  const c: Ctx = { bid, token, cipher: shop.cipher, shopId: shop.shop_id, deadline: Date.now() + budgetMs, errors: [], ok: 0, codes: [] };
  const set = (sql: string, ...args: unknown[]) =>
    db.prepare(`UPDATE tiktok_shop_connections SET ${sql} WHERE brand_user_id = ?`).run(...args, bid);
  const today = ymd(nowMYT());

  // 1) Real-time LIVE total for today.
  const live = await step(c, "live today", () => getShopLiveToday(c.token, c.cipher, today, addDays(today, 1)))
    .catch(() => null);
  if (live) await set("today_live = (?::text)::jsonb", JSON.stringify({ ...live, date: today }));

  // 1b) Real-time whole-shop GMV per hour for today (+ yesterday until it settles after midnight).
  const hourlyDays = nowMYT().getUTCHours() < 4 ? [today, addDays(today, -1)] : [today];
  for (const day of hourlyDays) {
    const h = await step(c, "hourly", () => getShopHourly(c.token, c.cipher, day)).catch(() => null);
    if (h) await putHourly(c.bid, false, mapHourly(h, c.shopId, day));
  }

  // 1c) Today's LIVE list, every run: TikTok lists today's sessions intraday (numbers
  //     are provisional and settle T+1 through the recent window below).
  //     A LIVE that started yesterday and has no end yet is only in yesterday's list: read that too
  //     while one is open, or it stays "on air" (and the brand polled every 2 min) until the 3-hourly window.
  const openYest = await db
    .prepare(
      `SELECT 1 AS x FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND shop_id = ? AND NOT demo AND ended_at IS NULL AND stat_date = ?::date LIMIT 1`
    )
    .get(bid, c.shopId, addDays(today, -1))
    .catch(() => null);
  for (const t of ACCOUNT_TYPES) {
    const r = await step(c, `live ${t}`, () => getShopLives(c.token, c.cipher, today, addDays(today, 1), t, 2)).catch(() => null);
    if (r) await putLives(c.bid, false, r.sessions.map((s) => mapLive(s, c.shopId, t)).filter((x): x is Row => !!x));
    if (!openYest) continue;
    const y = await step(c, `live ${t} (semalam)`, () => getShopLives(c.token, c.cipher, addDays(today, -1), today, t, 2)).catch(() => null);
    if (y) await putLives(c.bid, false, y.sessions.map((s) => mapLive(s, c.shopId, t)).filter((x): x is Row => !!x));
  }

  // "live" (LIVE Sekarang refresh / 2-minute on-air pass): today's total + LIVE list only.
  if (mode === "live") return c;

  // 2) Last few days (T+1 settles), every ~3 h.
  if (st.recent_due && left(c) > 15000) {
    const ok = await pullShopWindow(c, addDays(today, -RECENT_DAYS), today, 2);
    if (ok) await set("last_recent_sync_at = now()");
    await recordSync(c.bid, "shop", "recent", { ok, error: ok ? null : "Hari-hari terkini tidak siap (masa tamat atau dihadkan TikTok)" });
    // 2b) Which product each account sells in its LIVEs (AI Report, T+1; lib/shopCreatorProducts) — brands with
    //     a WhatsApp LIVE report, on this ~3-hourly window only (never every run).
    if (left(c) > 12000 && (await creatorProductsDue(c.bid).catch(() => false)))
      await step(c, "creator products", () => pullCreatorProducts(c));
  }

  // 3) First connection: 90 days back, one 7-day chunk per run — when it is this shop's turn
  //    (lib/backfill: at most N at once, paused around WhatsApp slots).
  if (st.history_status !== "done" && !st.light && left(c) > 15000 && (await backfillGate("shop", c.bid).catch(() => ({ run: false }))).run) {
    const target = st.history_from ?? addDays(today, -HISTORY_DAYS);
    const end = st.history_cursor ? addDays(st.history_cursor, -1) : addDays(today, -(RECENT_DAYS + 1));
    if (end < target) {
      await set("history_status = 'done'");
    } else {
      const start = addDays(end, -(CHUNK_DAYS - 1)) < target ? target : addDays(end, -(CHUNK_DAYS - 1));
      await set("history_status = 'running'");
      if (await pullShopWindow(c, start, end, 1)) {
        await set("history_cursor = ?::date", start);
        if (start <= target) await set("history_status = 'done'");
      }
    }
  }
  // First-sync progress sample (Sambungan bar's measured ETA) — never fails the run.
  if (st.history_status !== "done") await recordSyncSample(c.bid, ["shop"]).catch(() => null);

  // 4) Reporting Sheet: per-minute breakdown of finished official / marketing
  //    LIVEs (TikTok only serves these after the LIVE ends), a few per run.
  if (left(c) > 8000 && !st.light) await pullLiveMinutes(c, today).catch(() => null);
  return { errors: c.errors, ok: c.ok, codes: c.codes };
}

async function pullLiveMinutes(c: Ctx, today: string) {
  const due = await db
    .prepare(
      `SELECT live_id FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND shop_id = ? AND NOT demo
          AND account_type IN ('OFFICIAL_ACCOUNTS', 'MARKETING_ACCOUNTS')
          AND ended_at IS NOT NULL AND stat_date >= ?::date
          AND (minutes_status IS NULL OR (minutes_status = 'error' AND minutes_synced_at < now() - interval '6 hours'))
        ORDER BY started_at DESC LIMIT 6`
    )
    .all<{ live_id: string }>(c.bid, c.shopId, addDays(today, -(FINE_DAYS - 1)));
  for (const { live_id } of due) {
    if (left(c) < 6000) break;
    const m = await step(c, "live minutes", () => getLiveMinutes(c.token, c.cipher, live_id));
    if (m) await putMinutes(c.bid, false, mapMinutes(m.intervals, c.shopId, live_id));
    const status = m ? (m.intervals.length ? "done" : "empty") : "error";
    await db
      .prepare(
        `UPDATE tiktok_shop_lives SET minutes_status = ?, minutes_synced_at = now()
          WHERE brand_user_id = ? AND shop_id = ? AND live_id = ?`
      )
      .run(status, c.bid, c.shopId, live_id);
  }
}

/** Sync one brand's TikTok Shop (or rebuild its DEMO rows). Locked so runs never overlap. */
/** light: database back-pressure at red (lib/dbHealth.ts) — today's numbers and LIVE list only. */
export async function syncShop(
  bid: number, budgetMs = 25_000, mode: "full" | "live" = "full", opts: { light?: boolean } = {}
): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  const st = await db
    .prepare(
      `UPDATE tiktok_shop_connections SET sync_lock_until = now() + interval '2 minutes'
        WHERE brand_user_id = ? AND (sync_lock_until IS NULL OR sync_lock_until < now())
        RETURNING demo, access_token_enc, refresh_token_enc, app_key, history_status,
          to_char(history_cursor, 'YYYY-MM-DD') AS history_cursor,
          to_char(history_from, 'YYYY-MM-DD') AS history_from,
          (access_expires_at IS NULL OR access_expires_at < now() + interval '2 days') AS access_soon,
          (refresh_expires_at IS NOT NULL AND refresh_expires_at < now()) AS refresh_dead,
          ((last_recent_sync_at IS NULL OR last_recent_sync_at < now() - interval '3 hours')
            AND NOT EXISTS (SELECT 1 FROM sync_health h WHERE h.brand_user_id = tiktok_shop_connections.brand_user_id AND h.source = 'shop' AND h.job = 'recent'
              AND h.consec_fails > 0 AND h.last_run_at > now() - CASE WHEN h.consec_fails >= 3 THEN interval '3 hours' ELSE interval '30 minutes' END)) AS recent_due,
          (last_recent_sync_at IS NULL OR last_recent_sync_at < now() - interval '30 minutes') AS demo_due`
    )
    .get<ShopState>(bid);
  if (!st) return { ok: true, skipped: true };
  if (opts.light) {
    st.recent_due = false;
    st.light = true;
  }

  // ok = false only when the run really failed (token/config error, or every
  // call failed). Some endpoints failing while others landed data is a partial
  // sync: ok stays true and last_error names what failed (amber in the UI).
  let error: string | undefined;
  let ok = true;
  let codes: number[] = [];
  try {
    if (st.demo) {
      if (st.demo_due) await seedShopDemo(bid);
    } else {
      if (!shopConfigured()) throw new Error("TIKTOK_SHOP_APP_SECRET belum ditetapkan.");
      if (st.app_key !== shopAppKey()) {
        // Tokens issued for another Partner Center app: never call TikTok with them.
        await db
          .prepare("UPDATE tiktok_shop_connections SET reauth_reason = COALESCE(reauth_reason, 'app_changed') WHERE brand_user_id = ?")
          .run(bid);
        throw new Error(SHOP_APP_CHANGED);
      }
      // Every Shop API call below is counted for this brand + lane and queued in the shared budget.
      const r = await withTtContext(bid, mode === "live" ? "live" : "sync", budgetMs, () => syncShopReal(bid, st, budgetMs, mode));
      codes = r.codes;
      // Health, stock: read at most every 3 h, and never a reason for the sync to fail.
      if (mode === "full" && !st.light) await shopHealth(bid).catch(() => null);
      if (r.errors.length) {
        error = [...new Set(r.errors)].join(" · ").slice(0, 300);
        ok = r.ok > 0;
      }
    }
  } catch (e: any) {
    error = String(e?.message || e).slice(0, 300);
    ok = false;
    if (typeof e?.code === "number" && e.code) codes.push(e.code);
  }
  // LIVE pulls only release the lock (see syncBrand): last_sync_at belongs to the full sync.
  if (mode === "live") await db.prepare("UPDATE tiktok_shop_connections SET sync_lock_until = NULL WHERE brand_user_id = ?").run(bid);
  else
    await db
      .prepare(
        `UPDATE tiktok_shop_connections
            SET last_sync_at = now(), last_sync_ok = ?, last_error = ?, sync_lock_until = NULL
          WHERE brand_user_id = ?`
      )
      .run(ok, error ?? null, bid);
  if (!st.demo) await recordSync(bid, "shop", mode, { ok, error, codes });
  return { ok, error };
}

/**
 * One day's shop totals (and products) read again now, for the WhatsApp brand summary: the full sync only
 * re-reads them every ~3 h. Leaves a token that is about to be renewed to the sync, so two runs never
 * refresh it at once. false = nothing read, the stored numbers stay.
 */
export async function refreshShopDay(bid: number, day: string, products: boolean, budgetMs = 10_000): Promise<boolean> {
  const c = await db
    .prepare(
      `SELECT c.access_token_enc, s.shop_id, s.cipher FROM tiktok_shop_connections c
         JOIN tiktok_shop_shops s ON s.brand_user_id = c.brand_user_id AND s.selected
        WHERE c.brand_user_id = ? AND NOT c.demo AND c.app_key = ? AND c.access_token_enc IS NOT NULL
          AND c.access_expires_at > now() + interval '10 minutes' LIMIT 1`
    )
    .get<{ access_token_enc: string; shop_id: string; cipher: string }>(bid, shopAppKey());
  if (!c) return false;
  return withTtContext(bid, "sync", budgetMs, async () => {
    const token = decryptToken(c.access_token_enc);
    const perf = await getShopPerformance(token, c.cipher, day, addDays(day, 1));
    await putDaily(bid, false, perf.intervals.map((iv) => mapDaily(iv, c.shop_id)));
    if (products) {
      const prods = await getShopProducts(token, c.cipher, day, addDays(day, 1));
      await putProducts(bid, false, prods.map((p) => mapProduct(p, c.shop_id, day)).filter((x): x is Row => !!x));
    }
    return true;
  });
}

/* ── Purge / restart ────────────────────────────────────────────── */

const SHOP_DATA = [
  "tiktok_shop_daily", "tiktok_shop_lives", "tiktok_shop_product_daily", "tiktok_shop_video_daily",
  "tiktok_shop_hourly", "tiktok_shop_live_minutes", "tiktok_shop_creator_products",
];

export async function purgeShopData(bid: number) {
  for (const t of SHOP_DATA) await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ?`).run(bid);
}

/** "Putuskan TikTok Shop": tokens, shop list and every synced row are deleted. */
export async function purgeShopAll(bid: number) {
  await purgeShopData(bid);
  await db.prepare("DELETE FROM tiktok_shop_shops WHERE brand_user_id = ?").run(bid);
  await db.prepare("DELETE FROM tiktok_shop_connections WHERE brand_user_id = ?").run(bid);
  // Ad accounts are linked by this shop's id: re-match them on the next sync run.
  await db.prepare("UPDATE tiktok_ads_connections SET accounts_checked_at = NULL WHERE brand_user_id = ? AND NOT demo").run(bid);
}

/** Another shop picked: start the 90-day history again for it. */
export async function restartShopHistory(bid: number) {
  await purgeShopData(bid);
  await db
    .prepare(
      `UPDATE tiktok_shop_connections
          SET history_status = 'pending', history_cursor = NULL, last_recent_sync_at = NULL,
              history_from = ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90), today_live = NULL,
              latest_available_date = NULL
        WHERE brand_user_id = ?`
    )
    .run(bid);
  // Ad accounts are linked by this shop's id: re-match them on the next sync run.
  await db.prepare("UPDATE tiktok_ads_connections SET accounts_checked_at = NULL WHERE brand_user_id = ? AND NOT demo").run(bid);
}

/* ── DEMO (BRD-001 only) ────────────────────────────────────────── */

export async function shopDemoAllowed(bid: number): Promise<boolean> {
  const r = await db.prepare("SELECT brand_demo FROM users WHERE id = ? AND role = 'brand'").get<{ brand_demo: boolean }>(bid);
  return !!r?.brand_demo;
}

export const DEMO_SHOP_ID = "DEMO-SHOP-7495000001";

export async function connectShopDemo(bid: number): Promise<void> {
  if (!(await shopDemoAllowed(bid))) throw new Error("Brand ini bukan akaun DEMO.");
  const cat = await db
    .prepare(
      `SELECT b.name FROM brand_user_brands ub JOIN brands b ON b.id = ub.brand_id
        WHERE ub.brand_user_id = ? ORDER BY b.name LIMIT 1`
    )
    .get<{ name: string }>(bid);
  const brand = (cat?.name || "BRAND").toUpperCase();
  const shopName = (await demoPersona(bid)) === "sample" ? SAMPLE_SHOP : `${brand} Official Store (DEMO)`;
  await db
    .prepare(
      `INSERT INTO tiktok_shop_connections (brand_user_id, demo, seller_name, seller_region, granted_scopes, connected_at)
       VALUES (?, true, ?, 'MY', 'DEMO', now())
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = true, access_token_enc = NULL, refresh_token_enc = NULL,
         seller_name = EXCLUDED.seller_name, granted_scopes = 'DEMO', connected_at = now(), last_error = NULL,
         sync_lock_until = NULL, last_recent_sync_at = NULL, history_status = 'pending'`
    )
    .run(bid, shopName);
  await db.prepare("DELETE FROM tiktok_shop_shops WHERE brand_user_id = ?").run(bid);
  await db
    .prepare(
      `INSERT INTO tiktok_shop_shops (brand_user_id, shop_id, shop_name, region, seller_type, shop_code, cipher, selected)
       VALUES (?, ?, ?, 'MY', 'LOCAL', 'MYDEMO001', 'DEMO', true)`
    )
    .run(bid, DEMO_SHOP_ID, shopName);
  await syncShop(bid);
}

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
const plusMin = (wallTs: string, min: number) => {
  const d = new Date(`${wallTs.replace(" ", "T")}Z`);
  return ts(new Date(d.getTime() + min * 60_000));
};

/** Typical Malaysian e-commerce hour-of-day shape (MYT), for the DEMO hourly split. */
const HOUR_PROFILE = [0.9, 0.5, 0.3, 0.2, 0.2, 0.3, 0.6, 1.0, 1.5, 2.0, 2.4, 2.8, 3.2, 3.4, 3.0, 2.8, 2.7, 2.9, 3.2, 3.8, 4.8, 5.6, 5.2, 3.0];

/** Organic-only affiliates (no GMV Max campaign) for the demo. */
const ORGANIC_AFFILIATES = ["mamareen.kiyora", "beautybyaina", "hanisglowup", "kakmahshop"];
const VIDEO_TITLES = ["Review jujur lepas 7 hari", "Unboxing + cara guna", "Before & after", "Tips harian", "Testimoni pelanggan"];

/**
 * Rebuild the DEMO shop rows from BRD-001's own DEMO ads rows, so Phase 1 and
 * Phase 2 tell one consistent story: shop LIVE GMV = GMV Max room GMV + an
 * organic uplift, plus organic-only affiliate LIVEs and official-account LIVEs.
 */
export async function seedShopDemo(bid: number): Promise<number> {
  if (!(await shopDemoAllowed(bid))) throw new Error("Brand ini bukan akaun DEMO.");
  const now = nowMYT();
  const today = ymd(now);
  const yest = addDays(today, -1);

  const rooms = await db
    .prepare(
      `SELECT room_id, tt_account_name AS acc, to_char(launched_at, 'YYYY-MM-DD HH24:MI:SS') AS started,
              to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended, gross_revenue::float8 AS gmv,
              live_views::float8 AS views, orders::int AS orders
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND demo AND live_status = 'END' AND ended_at IS NOT NULL
        ORDER BY launched_at`
    )
    .all<{ room_id: string; acc: string; started: string; ended: string; gmv: number; views: number; orders: number }>(bid);
  const creatives = await db
    .prepare(
      `SELECT cd.item_id, cd.item_group_id, to_char(cd.stat_date, 'YYYY-MM-DD') AS d,
              SUM(cd.gross_revenue)::float8 AS gmv, SUM(cd.product_impressions)::float8 AS imp,
              SUM(cd.product_clicks)::float8 AS clicks, MAX(a.title) AS title, MAX(a.tt_account_name) AS acc,
              MAX(a.authorization_type) AS auth
         FROM tiktok_gmv_creative_daily cd
         LEFT JOIN tiktok_gmv_creatives a ON a.brand_user_id = cd.brand_user_id AND a.campaign_id = cd.campaign_id
              AND a.item_group_id = cd.item_group_id AND a.item_id = cd.item_id
        WHERE cd.brand_user_id = ? AND cd.demo
        GROUP BY cd.item_id, cd.item_group_id, cd.stat_date`
    )
    .all<{ item_id: string; item_group_id: string; d: string; gmv: number; imp: number; clicks: number; title: string | null; acc: string | null; auth: string | null }>(bid);
  const products = await db
    .prepare(
      `SELECT item_group_id AS id, MAX(product_name) AS name, MAX(product_image_url) AS img
         FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND demo GROUP BY item_group_id ORDER BY item_group_id`
    )
    .all<{ id: string; name: string; img: string | null }>(bid);
  if (!rooms.length || !products.length) return 0; // ads demo not seeded yet

  const startDay = rooms[0].started.slice(0, 10);
  const days: string[] = [];
  for (let d = startDay; d <= yest; d = addDays(d, 1)) days.push(d); // analytics are T+1
  const PRICES = [39, 99, 59, 25];
  const WEIGHTS = [0.42, 0.28, 0.18, 0.12];
  const official = "kiyora.official", marketing = "kiyora.my";

  const lives: Row[] = [], vids: Row[] = [], prods: Row[] = [], daily: Row[] = [];
  const byDay = new Map<string, typeof rooms>();
  for (const r of rooms) {
    const d = r.started.slice(0, 10);
    if (d > yest) continue;
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(r);
  }

  for (const d of days) {
    const r = rng(`${bid}:shop:${d}`);
    let creatorLive = 0, sellerLive = 0, creatorVideo = 0, sellerVideo = 0;

    // Affiliate LIVEs that also ran GMV Max — same id as the ads room.
    for (const room of byDay.get(d) ?? []) {
      const rr = rng(`${bid}:sl:${room.room_id}`);
      const uplift = room.gmv > 0 ? 1.1 + rr() * 0.5 : 0;
      const organic = room.gmv > 0 ? 0 : rr() < 0.45 ? 40 + Math.floor(rr() * 160) : 0;
      // ~1 in 6 kept going after the ad stopped — the extra hour(s) are organic.
      const extra = rr() < 0.17 ? 50 + Math.floor(rr() * 70) : 0;
      const gmv = r2(room.gmv * uplift + organic + (extra ? 60 + rr() * 260 : 0));
      const orders = gmv > 0 ? Math.max(1, Math.round(gmv / 72)) : 0;
      creatorLive += gmv;
      lives.push(demoLive(room.room_id, d, "AFFILIATE_ACCOUNTS", room.acc, room.started,
        extra ? plusMin(room.ended, extra) : room.ended, gmv, orders, room.views * (1.4 + rr() * 0.8), rr, false));
    }
    // Organic-only affiliate LIVEs (no ads at all).
    const nOrg = 1 + Math.floor(r() * 2);
    for (let k = 0; k < nOrg; k++) {
      const acc = ORGANIC_AFFILIATES[Math.floor(r() * ORGANIC_AFFILIATES.length)];
      const start = `${d} ${String(11 + Math.floor(r() * 10)).padStart(2, "0")}:${String(Math.floor(r() * 50)).padStart(2, "0")}:00`;
      const gmv = r2(r() < 0.25 ? 0 : 60 + r() * 540);
      creatorLive += gmv;
      lives.push(demoLive(`DEMO-SL-${d.replace(/-/g, "")}-O${k}`, d, "AFFILIATE_ACCOUNTS", acc, start,
        plusMin(start, 90 + Math.floor(r() * 90)), gmv, gmv > 0 ? Math.max(1, Math.round(gmv / 70)) : 0, 300 + r() * 1500, r, false));
    }
    // Brand's own official LIVE every night; marketing account every other day.
    {
      const start = `${d} 20:${String(Math.floor(r() * 20)).padStart(2, "0")}:00`;
      const gmv = r2(350 + r() * 1250);
      sellerLive += gmv;
      lives.push(demoLive(`DEMO-SL-${d.replace(/-/g, "")}-OF`, d, "OFFICIAL_ACCOUNTS", official, start,
        plusMin(start, 150 + Math.floor(r() * 60)), gmv, Math.max(1, Math.round(gmv / 75)), 2500 + r() * 6000, r, true));
    }
    if (r() < 0.5) {
      const start = `${d} 13:${String(Math.floor(r() * 30)).padStart(2, "0")}:00`;
      const gmv = r2(120 + r() * 480);
      sellerLive += gmv;
      lives.push(demoLive(`DEMO-SL-${d.replace(/-/g, "")}-MK`, d, "MARKETING_ACCOUNTS", marketing, start,
        plusMin(start, 100 + Math.floor(r() * 50)), gmv, Math.max(1, Math.round(gmv / 75)), 900 + r() * 2500, r, true));
    }

    // Videos: GMV Max creatives (ads + organic uplift) plus organic-only clips.
    let cardGmv = 0;
    for (const cr of creatives.filter((x) => x.d === d)) {
      const rr = rng(`${bid}:sv:${cr.item_id}:${d}`);
      if (cr.item_id === "-1") { cardGmv += cr.gmv * (1.4 + rr() * 0.6); continue; }
      const gmv = r2(cr.gmv * (1.3 + rr() * 0.6));
      const seller = cr.auth === "TTS_TT";
      if (seller) sellerVideo += gmv; else creatorVideo += gmv;
      vids.push(demoVideo(cr.item_id, d, cr.title || "Video", cr.acc || "—", seller ? "OFFICIAL" : "AFFILIATE",
        products.find((p) => p.id === cr.item_group_id)?.name ?? null, gmv, cr.imp * (0.7 + rr() * 0.6), cr.clicks, rr));
    }
    for (let k = 0; k < 3; k++) {
      const acc = ORGANIC_AFFILIATES[(k + days.indexOf(d)) % ORGANIC_AFFILIATES.length];
      const gmv = r2(r() < 0.3 ? 0 : 20 + r() * 220);
      creatorVideo += gmv;
      vids.push(demoVideo(`DEMO-OV-${d.replace(/-/g, "")}-${k}`, d, `${VIDEO_TITLES[k % VIDEO_TITLES.length]} (organik)`, acc, "AFFILIATE",
        products[k % products.length].name, gmv, 800 + r() * 6000, 0, r));
    }

    // Shop day = LIVE + video + product card + shop tab / search.
    cardGmv = r2(cardGmv + 80 + r() * 300);
    const live = r2(creatorLive + sellerLive), video = r2(creatorVideo + sellerVideo);
    const other = r2((live + video + cardGmv) * (0.08 + r() * 0.1));
    const gmv = r2(live + video + cardGmv + other);

    // Products split the shop GMV exactly.
    let given = 0, ordersDay = 0;
    const jit = WEIGHTS.map((w) => w * (0.8 + r() * 0.4));
    const js = jit.reduce((a, b) => a + b, 0);
    products.slice(0, 4).forEach((p, i, arr) => {
      const pg = i === arr.length - 1 ? r2(gmv - given) : r2((gmv * jit[i]) / js);
      given = r2(given + pg);
      const orders = pg > 0 ? Math.max(1, Math.round(pg / PRICES[i])) : 0;
      ordersDay += orders;
      const imp = Math.round(4000 + r() * 20000);
      prods.push({
        shop_id: DEMO_SHOP_ID, product_id: p.id, stat_date: d, title: p.name, image_url: p.img, listing_status: "LIVE",
        gmv: pg, orders, sku_orders: orders, items_sold: Math.round(orders * 1.2), impressions: imp,
        clicks: Math.round(imp * (0.02 + r() * 0.03)), customers: Math.round(orders * 0.93),
      });
    });
    const visitors = Math.round(1800 + r() * 2600);
    const customers = Math.round(ordersDay * 0.92);
    const pimp = prods.filter((p) => p.stat_date === d).reduce((a, p) => a + Number(p.impressions), 0);
    daily.push({
      shop_id: DEMO_SHOP_ID, stat_date: d, currency: "MYR", gmv, orders: ordersDay, sku_orders: ordersDay,
      items_sold: Math.round(ordersDay * 1.2), customers, refunds: r2(gmv * (0.01 + r() * 0.02)),
      cancellations_returns: Math.round(ordersDay * 0.03), live_gmv: live, video_gmv: video, card_gmv: cardGmv,
      creator_live_gmv: r2(creatorLive), seller_live_gmv: r2(sellerLive), creator_video_gmv: r2(creatorVideo),
      seller_video_gmv: r2(sellerVideo), affiliate_card_gmv: r2(cardGmv * 0.15), seller_card_gmv: r2(cardGmv * 0.85),
      shop_tab_gmv: r2(other * 0.55), search_gmv: r2(other * 0.35), other_source_gmv: r2(other * 0.1),
      visitors, page_views: Math.round(visitors * (2 + r())), conversion_rate: Math.min(1, customers / visitors).toFixed(4),
      product_impressions: pimp, product_clicks: Math.round(pimp * 0.03),
    });
  }

  // Per-hour shop GMV: the last 30 settled days split exactly, plus today so far (real time).
  const hourly: Row[] = [];
  const split = (date: string, total: { gmv: number; items: number; customers: number; visitors: number }, upTo: number, frac: number, ready: string | null) => {
    const r = rng(`${bid}:hour:${date}`);
    const w = HOUR_PROFILE.map((p, h) => (h > upTo ? 0 : p * (0.75 + r() * 0.5) * (h === upTo ? frac : 1)));
    const ws = w.reduce((a, b) => a + b, 0) || 1;
    let g = 0, it = 0, cu = 0, vi = 0;
    for (let h = 0; h <= upTo; h++) {
      const last = h === upTo;
      const share = w[h] / ws;
      const hg = last ? r2(total.gmv - g) : r2(total.gmv * share);
      const hi = last ? total.items - it : Math.round(total.items * share);
      const hc = last ? total.customers - cu : Math.round(total.customers * share);
      const hv = last ? Math.round(total.visitors * 1.25) - vi : Math.round(total.visitors * 1.25 * share);
      g = r2(g + hg); it += hi; cu += hc; vi += hv;
      hourly.push({ shop_id: DEMO_SHOP_ID, stat_date: date, hour: h, gmv: Math.max(0, hg), items_sold: Math.max(0, hi),
        customers: Math.max(0, hc), visitors: Math.max(0, hv), ready_at: null });
    }
    hourly.push({ shop_id: DEMO_SHOP_ID, stat_date: date, hour: -1, gmv: total.gmv, items_sold: total.items,
      customers: total.customers, visitors: total.visitors, ready_at: ready });
  };
  for (const row of daily) {
    const d = String(row.stat_date);
    if (d < addDays(today, -29)) continue;
    split(d, { gmv: Number(row.gmv), items: Number(row.items_sold), customers: Number(row.customers), visitors: Number(row.visitors) },
      23, 1, `${d} 23:59:59`);
  }
  {
    const last7 = daily.slice(-7);
    const avg = (k: string) => last7.reduce((a, x) => a + Number(x[k] ?? 0), 0) / Math.max(1, last7.length);
    const hNow = now.getUTCHours(), frac = Math.max(0.05, now.getUTCMinutes() / 60);
    const sofar = HOUR_PROFILE.slice(0, hNow).reduce((a, b) => a + b, 0) + HOUR_PROFILE[hNow] * frac;
    const part = sofar / HOUR_PROFILE.reduce((a, b) => a + b, 0);
    const r = rng(`${bid}:today:${today}`);
    const k = part * (0.85 + r() * 0.3);
    const ready = `${today} ${String(hNow).padStart(2, "0")}:${String(Math.floor(now.getUTCMinutes() / 5) * 5).padStart(2, "0")}:00`;
    split(today, { gmv: r2(avg("gmv") * k), items: Math.round(avg("items_sold") * k), customers: Math.round(avg("customers") * k),
      visitors: Math.round(avg("visitors") * Math.min(1, k * 1.2)) }, hNow, frac, ready);
  }

  // LIVE Sekarang QA fixtures: three affiliate LIVEs on air now with no GMV Max room, so the card's
  // "Cipta kempen" block can be checked in practice mode — a host whose identity is free ("ok", same rule as
  // demoIdentities), one TikTok lists as taken elsewhere, one with no identity ("belum dibenarkan").
  {
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const camps = await db
      .prepare(
        `SELECT DISTINCT ON (tt_account_name) tt_account_name AS u, stat_date::text AS d, operation_status AS s
           FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND demo AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL
          ORDER BY tt_account_name, stat_date DESC`
      )
      .all<{ u: string; d: string; s: string }>(bid);
    const busy = new Set(
      (await db
        .prepare("SELECT lower(tt_account_name) AS u FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo AND live_status = 'ONGOING'")
        .all<{ u: string }>(bid)).map((x) => x.u)
    );
    const free = camps.find((c) => !(c.s === "ENABLE" && c.d >= recent) && !c.u.endsWith("10") && !busy.has(c.u.toLowerCase()))?.u ?? official;
    [{ acc: free, mins: 35, gmv: 186 }, { acc: DEMO_ONAIR_ELSEWHERE, mins: 22, gmv: 64 }, { acc: DEMO_ONAIR_NO_IDENTITY, mins: 9, gmv: 0 }]
      .forEach((f, i) => {
        const rr = rng(`${bid}:onair:${i}`);
        const start = ts(new Date(now.getTime() - f.mins * 60_000));
        const row = demoLive(`DEMO-SL-ONAIR-${i + 1}`, today, "AFFILIATE_ACCOUNTS", f.acc, start, start, f.gmv,
          f.gmv > 0 ? Math.max(1, Math.round(f.gmv / 62)) : 0, 60 + f.mins * 9, rr, false);
        row.ended_at = null; // on air
        lives.push(row);
      });
  }

  // Per-minute curves of the last 30 days' official/marketing LIVEs (Reporting Sheet) — they add
  // up exactly to each LIVE row, like TikTok's per-minute report does.
  const minutes: Row[] = [];
  const P = (s: string) => Date.parse(`${s.replace(" ", "T")}Z`);
  const F = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  for (const l of lives) {
    if (l.account_type === "AFFILIATE_ACCOUNTS" || !l.ended_at || String(l.stat_date) < addDays(today, -30)) continue;
    const t0 = P(String(l.started_at));
    const n = Math.max(1, Math.round((P(String(l.ended_at)) - t0) / 60000));
    const r = rng(`${bid}:min:${l.live_id}`);
    const w: number[] = [], gw: number[] = [];
    let wave = 1;
    for (let i = 0; i < n; i++) {
      wave = Math.max(0.45, Math.min(1.6, wave + (r() - 0.5) * 0.14));
      const x = Math.min(1, (i + 1) / 10) * Math.min(1, (n - i) / 6) * wave * (r() < 0.04 ? 1.7 : 1);
      w.push(x);
      gw.push(r() < 0.4 ? 0 : x * (0.4 + r() * 1.2)); // sales land in bursts, not every minute
    }
    const cumOf = (ws: number[]) => {
      const t = ws.reduce((a, b) => a + b, 0) || 1;
      let c = 0;
      return ws.map((v) => (c += v / t));
    };
    const cw = cumOf(w), cg = cumOf(gw.some((v) => v > 0) ? gw : w);
    const part = (total: unknown, cum: number[], i: number, dp = 0) => {
      if (total == null) return 0; // minute columns are NOT NULL DEFAULT 0
      const k = 10 ** dp, tot = Number(total);
      return (Math.round(tot * (i === n - 1 ? 1 : cum[i]) * k) - Math.round(tot * (i ? cum[i - 1] : 0) * k)) / k;
    };
    const wmax = Math.max(...w) || 1, pcu = Number(l.pcu ?? 0);
    for (let i = 0; i < n; i++) {
      minutes.push({
        shop_id: DEMO_SHOP_ID, live_id: l.live_id, minute_at: F(t0 + i * 60000),
        viewers: Math.max(1, Math.round(pcu * (w[i] / wmax) * (0.85 + r() * 0.3))),
        views: part(l.views, cw, i), gmv: part(l.gmv, cg, i, 2), sku_orders: part(l.sku_orders, cg, i),
        items_sold: part(l.items_sold, cg, i), impressions: part(l.impressions, cw, i),
        product_clicks: part(l.product_clicks, cw, i), likes: part(l.likes, cw, i), comments: part(l.comments, cw, i),
        shares: part(l.shares, cw, i), new_followers: part(l.new_followers, cw, i),
      });
    }
  }

  // Sample persona (BRD-REVIEW): fictional handles / English titles, and a fictional shop name.
  const persona = await demoPersona(bid);
  for (const rows of [lives, vids, prods]) personaRows(persona, rows);
  if (persona === "sample") {
    await db.prepare("UPDATE tiktok_shop_connections SET seller_name = ? WHERE brand_user_id = ? AND demo").run(SAMPLE_SHOP, bid);
    await db.prepare("UPDATE tiktok_shop_shops SET shop_name = ? WHERE brand_user_id = ? AND cipher = 'DEMO'").run(SAMPLE_SHOP, bid);
  }

  // tiktok_shop_creator_products has no demo column (real brands only, never seeded): deleting by it failed here and left the demo shop empty.
  for (const t of SHOP_DATA) if (t !== "tiktok_shop_creator_products") await db.prepare(`DELETE FROM ${t} WHERE brand_user_id = ? AND demo`).run(bid);
  await putHourly(bid, true, hourly);
  await putDaily(bid, true, daily);
  await putLives(bid, true, lives);
  await putMinutes(bid, true, minutes);
  await db
    .prepare(
      `UPDATE tiktok_shop_lives l SET minutes_status = 'done', minutes_synced_at = now()
        WHERE l.brand_user_id = ? AND l.demo
          AND EXISTS (SELECT 1 FROM tiktok_shop_live_minutes m
                       WHERE m.brand_user_id = l.brand_user_id AND m.shop_id = l.shop_id AND m.live_id = l.live_id)`
    )
    .run(bid);
  await putProducts(bid, true, prods);
  await putVideos(bid, true, vids);

  // Real-time "today" total: today's finished + running LIVE rooms with uplift.
  const t = await db
    .prepare(
      `SELECT COALESCE(SUM(gross_revenue),0)::float8 AS gmv, COALESCE(SUM(orders),0)::int AS orders,
              COALESCE(SUM(live_views),0)::float8 AS views
         FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo AND launched_at >= ?::date`
    )
    .get<{ gmv: number; orders: number; views: number }>(bid, today);
  const todayLive = {
    gmv: r2((t?.gmv ?? 0) * 1.35), sku_orders: Math.round((t?.orders ?? 0) * 1.3), items_sold: Math.round((t?.orders ?? 0) * 1.5),
    views: Math.round((t?.views ?? 0) * 1.8), updated_at: ts(now), date: today,
  };
  await db
    .prepare(
      `UPDATE tiktok_shop_connections
          SET history_status = 'done', history_cursor = ?::date, history_from = ?::date, last_recent_sync_at = now(),
              latest_available_date = ?::date, today_live = (?::text)::jsonb
        WHERE brand_user_id = ?`
    )
    .run(startDay, startDay, yest, JSON.stringify(todayLive), bid);
  return lives.length;
}

function demoLive(
  id: string, d: string, type: string, acc: string, start: string, end: string, gmv: number, orders: number,
  views: number, r: () => number, engagement: boolean
): Row {
  const v = Math.round(views);
  const imp = Math.round(v * (1.2 + r()));
  const pimp = Math.round(v * (0.3 + r() * 0.3));
  return {
    shop_id: DEMO_SHOP_ID, live_id: id, stat_date: d, account_type: type, title: `LIVE @${acc}`, started_at: start,
    ended_at: end, creator_username: acc, creator_nickname: acc, author_type: type === "AFFILIATE_ACCOUNTS" ? "AFFILIATE" : "OFFICIAL",
    gmv, direct_gmv: r2(gmv * 0.9), orders, sku_orders: orders, items_sold: Math.round(orders * 1.2),
    customers: Math.round(orders * 0.95), products_sold: Math.min(4, Math.max(gmv > 0 ? 1 : 0, Math.round(orders / 3))),
    views: v, viewers: Math.round(v * 0.62), pcu: Math.round(8 + r() * 60), avg_view_secs: Math.round(35 + r() * 90),
    impressions: imp, product_impressions: pimp, product_clicks: Math.round(pimp * (0.04 + r() * 0.05)),
    likes: engagement ? Math.round(v * (1 + r() * 2)) : null, comments: engagement ? Math.round(v * 0.03) : null,
    shares: engagement ? Math.round(v * 0.004) : null, new_followers: engagement ? Math.round(v * 0.006) : null,
  };
}

function demoVideo(
  id: string, d: string, title: string, acc: string, author: string, product: string | null, gmv: number,
  views: number, clicks: number, r: () => number
): Row {
  const v = Math.round(views);
  const orders = gmv > 0 ? Math.max(1, Math.round(gmv / 55)) : 0;
  return {
    shop_id: DEMO_SHOP_ID, video_id: id, stat_date: d, title, creator_username: acc, author_type: author,
    posted_at: `${addDays(d, -Math.floor(r() * 10))} ${String(9 + Math.floor(r() * 12)).padStart(2, "0")}:00:00`,
    duration_secs: 15 + Math.floor(r() * 75), product_name: product, gmv, direct_gmv: r2(gmv * 0.85),
    sku_orders: orders, items_sold: Math.round(orders * 1.15), views: v, product_impressions: Math.round(v * 0.25),
    product_clicks: Math.round(clicks || v * 0.02), likes: Math.round(v * 0.05), comments: Math.round(v * 0.004),
    shares: Math.round(v * 0.002), new_followers: Math.round(v * 0.001),
  };
}
