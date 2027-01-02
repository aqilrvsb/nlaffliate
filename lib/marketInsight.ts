import db from "@/lib/db";
import { decryptToken } from "@/lib/tiktokAds";
import { shopFetch, ShopError } from "@/lib/tiktokShop";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Insight → Pasaran & Kata Kunci. READ only, Shop Analytics 2026 endpoints (tested on a MY shop, 28 Dec 2026):
 *   - Bestsellers 202511  /analytics/202511/{products|creators|videos|lives}/bestselling — top 100 in the shop's
 *     market by GMV (GMV is a privacy RANGE with a random offset). Scope data.bestselling.public.read.
 *   - Search 202611       /analytics/202611/search/options + /search/keyword_rankings — what buyers search for in a
 *     category (scores are indexes, not counts). Product / shop search rankings and Customer Needs are US only.
 *   - Shop ranking 202611 /analytics/202611/shop_rankings — the shop's own rank in its category (no other shop's GMV).
 *   - Promotions 202611   /analytics/202611/shop_promotions(/overview) — the shop's own promotions.
 * Market data changes once a day: answers are cached per brand (ads_account_cache, key "mkt:…").
 * Demo brands never reach TikTok and get a clearly-labelled sample.
 */

export type BestKind = "products" | "creators" | "videos" | "lives";
export type Slot = "1D" | "7D" | "30D";
export const BEST_KINDS: BestKind[] = ["products", "creators", "videos", "lives"];
const SLOTS: Slot[] = ["1D", "7D", "30D"];

export type BestRow = {
  rank: number; id: string; name: string; sub: string | null; img: string | null;
  gmv_lo: number | null; gmv_hi: number | null; currency: string;
  /** Kind-specific numbers (followers, views, duration...). */
  stats: Record<string, number | string | null>;
  /** The brand's own shop / one of its official or marketing LIVE accounts. */
  mine: boolean;
  /** An affiliate that sold the brand's products in a LIVE (last 90 days). */
  aff: boolean;
};
export type Bestsellers = { kind: BestKind; slot: Slot; date: string; category_id: string | null; rows: BestRow[]; demo: boolean; fetched: string };

export type Category = { id: string; name: string };
export type KwType = "TOP_SEARCH" | "RISING" | "HIGH_POTENTIAL";
export type KwRow = {
  keyword: string; volume: number | null; ctr: number | null; cvr: number | null; clicks: number | null; orders: number | null;
  potential: number | null; products: number | null;
};
export type Keywords = {
  type: KwType; window: "DAY" | "WEEK"; intent: "PRODUCT" | "CONTENT"; category_id: string; from: string; to: string;
  rows: KwRow[]; categories: Category[]; demo: boolean; fetched: string;
};

export type RankShop = { rank: number | null; rank_change: number | null; status: string | null; shop_id: string; name: string; img: string | null };
export type ShopRanking = {
  period: string; type: string; category_id: string; snapshot: string | null; total: number | null;
  categories: Category[]; self: RankShop | null; shops: RankShop[]; demo: boolean; fetched: string;
};

export type Promo = {
  id: string; name: string; status: string | null; type: string | null; start: string | null; end: string | null;
  gmv: number | null; orders: number | null; items: number | null; aov: number | null;
};
export type Promotions = {
  from: string; to: string; currency: string;
  summary: { gmv: number | null; orders: number | null; items: number | null; aov: number | null; customers: number | null } | null;
  change: { gmv: number | null; orders: number | null; items: number | null; aov: number | null } | null;
  list: Promo[]; total: number | null; demo: boolean; fetched: string;
};

type Ctx = { demo: true } | { demo: false; token: string; cipher: string; shopId: string; shopName: string; scopes: string; accounts: Set<string>; affiliates: Set<string> };

const MYT = 8 * 3600_000;
const today = () => new Date(Date.now() + MYT).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const stamp = () => new Date(Date.now() + MYT).toISOString().replace("T", " ").slice(0, 16);
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(typeof v === "object" ? (v as any)?.amount : v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown, max = 200) => (v == null ? "" : String(v).slice(0, max));
const img = (o: any): string | null => {
  const u = o?.thumb_urls?.[0] ?? o?.urls?.[0] ?? null;
  return typeof u === "string" && /^https:\/\//.test(u) ? u : null;
};

/** "MYR754632.98~MYR1268219.71" → [754632.98, 1268219.71, "MYR"]. */
export function parseRange(s: unknown): [number | null, number | null, string] {
  const m = /^([A-Z$]*)\s*([\d.]+)\s*~\s*[A-Z$]*\s*([\d.]+)/.exec(String(s ?? ""));
  if (!m) return [null, null, "MYR"];
  return [Number(m[2]), Number(m[3]), m[1] === "$" ? "USD" : m[1] || "MYR"];
}

export class MarketError extends Error {}

export async function shopCtx(bid: number): Promise<Ctx> {
  const c = await db
    .prepare(
      `SELECT demo, access_token_enc, COALESCE(granted_scopes::text, '') AS scopes FROM tiktok_shop_connections
        WHERE brand_user_id = ? AND revoked_at IS NULL ORDER BY demo LIMIT 1`
    )
    .get<{ demo: boolean; access_token_enc: string | null; scopes: string }>(bid);
  if (!c) throw new MarketError("Sambung TikTok Shop dahulu di tab Sambungan.");
  if (c.demo) return { demo: true };
  const s = await db
    .prepare("SELECT shop_id, shop_name, cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ shop_id: string; shop_name: string | null; cipher: string }>(bid);
  if (!c.access_token_enc || !s?.cipher) throw new MarketError("Sambung TikTok Shop dahulu di tab Sambungan.");
  const acc = await db
    .prepare(
      `SELECT lower(creator_username) AS u, bool_or(account_type <> 'AFFILIATE_ACCOUNTS') AS own, COALESCE(SUM(gmv), 0)::float8 AS gmv
         FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND NOT demo AND stat_date >= CURRENT_DATE - 90 AND creator_username IS NOT NULL
        GROUP BY 1`
    )
    .all<{ u: string; own: boolean; gmv: number }>(bid);
  return {
    demo: false, token: decryptToken(c.access_token_enc), cipher: s.cipher, shopId: s.shop_id, shopName: (s.shop_name ?? "").trim().toLowerCase(),
    scopes: c.scopes, accounts: new Set(acc.filter((a) => a.own).map((a) => a.u)),
    affiliates: new Set(acc.filter((a) => !a.own && a.gmv > 0).map((a) => a.u)),
  };
}

export async function cached<T>(bid: number, key: string, minutes: number, fresh: boolean, fn: () => Promise<T>): Promise<T> {
  if (!fresh) {
    const hit = await db
      .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - make_interval(mins => ?)`)
      .get<{ data: T }>(bid, key, minutes);
    if (hit?.data) return hit.data;
  }
  const v = await fn();
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(v));
  return v;
}

async function get(bid: number, ctx: Extract<Ctx, { demo: false }>, path: string, query: Record<string, unknown>) {
  return withTtContext(bid, "ui", 40_000, () => shopFetch(path, { token: ctx.token, cipher: ctx.cipher, query, timeoutMs: 25_000 }));
}

/** The latest available date named in TikTok's refusal. The message repeats the date we sent first ("received
 *  `2026-12-28`, but date must be on or before 2026-12-27"), so take the newest one that is before it. */
export function availableDate(message: string, asked: string): string | null {
  return (String(message).match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter((d) => d < asked).sort().pop() ?? null;
}

/** A date past TikTok's latest available date is rejected with that date in the message: retry once with it. */
async function withLatestDate<T>(date: string, run: (d: string) => Promise<T>): Promise<{ v: T; date: string }> {
  try {
    return { v: await run(date), date };
  } catch (e: any) {
    const last = e instanceof ShopError ? availableDate(e.message, date) : null;
    if (!last) throw e;
    return { v: await run(last), date: last };
  }
}

export function friendly(e: unknown): Error {
  if (e instanceof MarketError) return e;
  if (e instanceof ShopError) {
    const msg = String(e.message || "");
    if (/scope|permission|unauthori[sz]ed|access denied/i.test(msg) || e.code === 105005 || e.code === 105001)
      return new MarketError("Kebenaran TikTok Shop belum termasuk data ini — sambung semula TikTok Shop di tab Sambungan.");
    if (/token|expired/i.test(msg)) return new MarketError("Token TikTok Shop tamat — sistem akan memperbaharuinya. Cuba lagi sebentar.");
    console.error("[market]", e.code, msg.slice(0, 200));
  } else {
    console.error("[market]", String((e as any)?.message || e).slice(0, 200));
  }
  return new MarketError("Tidak dapat membaca data TikTok. Cuba lagi sebentar.");
}

/* ───────────── Bestsellers ───────────── */

function bestRow(kind: BestKind, r: any, ctx: Extract<Ctx, { demo: false }> | null): BestRow {
  const [lo, hi, cur] = parseRange(r?.gmv_range);
  const base = { rank: Number(r?.rank) || 0, gmv_lo: lo, gmv_hi: hi, currency: cur, aff: false };
  if (kind === "products") {
    const shop = str(r?.shop_name, 120);
    return { ...base, id: str(r?.id, 40), name: str(r?.name), sub: shop || null, img: img(r?.product_image),
      stats: { rating: num(r?.rating) }, mine: !!ctx && !!shop && shop.trim().toLowerCase() === ctx.shopName };
  }
  if (kind === "creators") {
    const u = str(r?.user_name, 80);
    return { ...base, id: u || str(r?.open_id, 80), name: str(r?.nick_name, 120) || u, sub: u ? `@${u}` : null, img: null,
      stats: { followers: num(r?.followers_count), likes: num(r?.likes_count) }, mine: !!ctx && ctx.accounts.has(u.toLowerCase()),
      aff: !!ctx && ctx.affiliates.has(u.toLowerCase()) };
  }
  if (kind === "videos") {
    const p = Array.isArray(r?.product_infos) ? r.product_infos[0] : null;
    return { ...base, id: str(r?.id, 40), name: str(p?.product_name) || "—", sub: str(r?.nick_name, 120) || null, img: null,
      stats: { views: num(r?.views), likes: num(r?.likes), comments: num(r?.comments), shares: num(r?.shares), secs: num(r?.duration),
        posted: num(r?.publish_time), products: Array.isArray(r?.product_infos) ? r.product_infos.length : 0 },
      mine: false };
  }
  const u = str(r?.creator_name, 80);
  return { ...base, id: str(r?.id, 40), name: str(r?.title) || "LIVE", sub: [str(r?.creator_nick_name, 80), u ? `@${u}` : ""].filter(Boolean).join(" · ") || null,
    img: null, stats: { secs: num(r?.duration), start: num(r?.start_time) }, mine: !!ctx && ctx.accounts.has(u.toLowerCase()),
    aff: !!ctx && ctx.affiliates.has(u.toLowerCase()) };
}

export async function bestsellers(bid: number, kindIn: string | null, slotIn: string | null, categoryIn: string | null, fresh: boolean): Promise<Bestsellers> {
  const kind = (BEST_KINDS as string[]).includes(kindIn ?? "") ? (kindIn as BestKind) : "products";
  const slot = (SLOTS as string[]).includes(slotIn ?? "") ? (slotIn as Slot) : "7D";
  const category = kind === "products" && /^\d{3,12}$/.test(categoryIn ?? "") ? String(categoryIn) : null;
  const ctx = await shopCtx(bid);
  if (ctx.demo) return demoBest(kind, slot, category);
  if (!/data\.bestselling\.public\.read/.test(ctx.scopes))
    throw new MarketError("Kebenaran TikTok Shop belum termasuk data Bestseller — sambung semula TikTok Shop di tab Sambungan (tanda semua kebenaran).");
  const want = addDays(today(), -1);
  return cached(bid, `mkt:best:${kind}:${slot}:${category ?? "all"}:${want}`, 360, fresh, async () => {
    try {
      const { v, date } = await withLatestDate(want, (d) =>
        get(bid, ctx, `/analytics/202511/${kind}/bestselling`, {
          date: d, time_slot: slot, currency: "LOCAL", ...(kind === "creators" ? { author_type: "ALL" } : {}), ...(category ? { category_id: category } : {}),
        }));
      const list: any[] = Array.isArray(v?.[kind]) ? v[kind] : [];
      const rows = list.slice(0, 100).map((r) => bestRow(kind, r, ctx)).sort((a, b) => a.rank - b.rank);
      return { kind, slot, date, category_id: category, rows, demo: false, fetched: stamp() };
    } catch (e) {
      throw friendly(e);
    }
  });
}

/* ───────────── Search keywords ───────────── */

const OPT_MODULE: Record<KwType, string> = { TOP_SEARCH: "TOP_SEARCH_KEYWORDS", RISING: "RISING_KEYWORDS", HIGH_POTENTIAL: "HIGH_POTENTIAL_KEYWORDS" };

async function searchOptions(bid: number, ctx: Extract<Ctx, { demo: false }>, type: KwType, fresh: boolean) {
  return cached(bid, `mkt:kwopt:${type}:${today()}`, 720, fresh, async () => {
    const d = await get(bid, ctx, "/analytics/202611/search/options", { module: OPT_MODULE[type], page_size: 100 });
    const categories: Category[] = (Array.isArray(d?.categories) ? d.categories : [])
      .filter((c: any) => Number(c?.level) === 1 && c?.is_selectable !== false)
      .map((c: any) => ({ id: str(c.category_id, 20), name: str(c.category_name, 80) }));
    const lad = d?.latest_available_date;
    const latest = typeof lad === "string" ? lad : typeof lad === "object" && lad ? str(Object.values(lad)[0], 10) : null;
    return { categories, latest: latest && /^\d{4}-\d{2}-\d{2}$/.test(latest) ? latest : addDays(today(), -2) };
  });
}

/** Level-1 product categories of the shop's market (the Bestseller product filter uses the same ids). */
export async function marketCategories(bid: number): Promise<{ categories: Category[]; demo: boolean }> {
  const ctx = await shopCtx(bid);
  if (ctx.demo) return { categories: [{ id: "601450", name: "Beauty & Personal Care" }], demo: true };
  try {
    return { categories: (await searchOptions(bid, ctx, "TOP_SEARCH", false)).categories, demo: false };
  } catch (e) {
    throw friendly(e);
  }
}

/** The last whole Monday→Monday week whose Sunday is on or before `latest` (end exclusive). */
export function lastWeek(latest: string): { from: string; to: string } {
  const after = addDays(latest, 1);
  const dow = new Date(`${after}T00:00:00Z`).getUTCDay(); // 1 = Monday
  const to = addDays(after, -((dow + 6) % 7));
  return { from: addDays(to, -7), to };
}

export async function keywords(
  bid: number, q: { type: string | null; window: string | null; intent: string | null; category: string | null }, fresh: boolean
): Promise<Keywords> {
  const type: KwType = q.type === "RISING" || q.type === "HIGH_POTENTIAL" ? q.type : "TOP_SEARCH";
  const window: "DAY" | "WEEK" = type === "HIGH_POTENTIAL" || q.window === "WEEK" ? "WEEK" : "DAY";
  const intent: "PRODUCT" | "CONTENT" = q.intent === "CONTENT" ? "CONTENT" : "PRODUCT";
  const ctx = await shopCtx(bid);
  if (ctx.demo) return demoKw(type, window, intent);
  try {
    const opt = await searchOptions(bid, ctx, type, fresh);
    if (!opt.categories.length) throw new MarketError("TikTok belum membuka data kata kunci carian untuk pasaran kedai ini.");
    const cat = opt.categories.find((c) => c.id === q.category) ?? opt.categories.find((c) => c.id === "601450") ?? opt.categories[0];
    const { from, to } = window === "DAY" ? { from: opt.latest, to: addDays(opt.latest, 1) } : lastWeek(opt.latest);
    return await cached(bid, `mkt:kw:${type}:${window}:${intent}:${cat.id}:${from}`, 360, fresh, async () => {
      const rows: KwRow[] = [];
      let token: string | undefined;
      for (let page = 0; page < 2; page++) {
        const d = await get(bid, ctx, "/analytics/202611/search/keyword_rankings", {
          ranking_type: type, start_date: from, end_date: to, granularity: window, category_id: cat.id, category_level: 1,
          search_intent: intent, sort_order: "DESC", page_size: 50, ...(token ? { page_token: token } : {}),
        });
        for (const k of Array.isArray(d?.keywords) ? d.keywords : []) {
          rows.push({
            keyword: str(k?.keyword, 120), volume: num(k?.search_volume_score), ctr: num(k?.ctr_score), cvr: num(k?.cvr_score),
            clicks: num(k?.product_click_score), orders: num(k?.transaction_score), potential: num(k?.potential_score),
            products: num(k?.related_product_count),
          });
        }
        token = d?.next_page_token || undefined;
        if (!token) break;
      }
      return { type, window, intent, category_id: cat.id, from, to: addDays(to, -1), rows: rows.filter((r) => r.keyword), categories: opt.categories, demo: false, fetched: stamp() };
    });
  } catch (e) {
    throw friendly(e);
  }
}

/* ───────────── Shop ranking ───────────── */

const PERIODS = ["DAY", "LAST_7_DAYS", "LAST_30_DAYS"];
const RANK_TYPES = ["TOTAL_GMV", "LIVE_GMV", "VIDEO_GMV", "PRODUCT_CARD_GMV"];

function rankShop(s: any): RankShop {
  return {
    rank: num(s?.rank), rank_change: num(s?.rank_change), status: s?.rank_status ? str(s.rank_status, 30) : null,
    shop_id: str(s?.shop_id, 30), name: str(s?.shop_name, 120), img: typeof s?.image_url === "string" && /^https:\/\//.test(s.image_url) ? s.image_url : null,
  };
}

export async function shopRanking(bid: number, q: { period: string | null; type: string | null; category: string | null }, fresh: boolean): Promise<ShopRanking> {
  const period = PERIODS.includes(q.period ?? "") ? String(q.period) : "LAST_7_DAYS";
  const type = RANK_TYPES.includes(q.type ?? "") ? String(q.type) : "TOTAL_GMV";
  const category = /^\d{3,12}$/.test(q.category ?? "") ? String(q.category) : "";
  const ctx = await shopCtx(bid);
  if (ctx.demo) return demoRank(period, type);
  return cached(bid, `mkt:rank:${period}:${type}:${category || "default"}:${today()}`, 180, fresh, async () => {
    try {
      const d = await get(bid, ctx, "/analytics/202611/shop_rankings", {
        period, ranking_type: type, sort_field: "rank", sort_order: "ASC", page_size: 50, ...(category ? { category_id: category } : {}),
      });
      return {
        period, type, category_id: str(d?.category_id, 20) || category, snapshot: d?.snapshot_date ? str(d.snapshot_date, 10) : null,
        total: num(d?.total_count),
        categories: (Array.isArray(d?.available_categories) ? d.available_categories : []).map((c: any) => ({ id: str(c?.category_id, 20), name: str(c?.category_name, 80) })),
        self: d?.self ? rankShop(d.self) : null,
        shops: (Array.isArray(d?.shops) ? d.shops : []).map(rankShop),
        demo: false, fetched: stamp(),
      };
    } catch (e) {
      throw friendly(e);
    }
  });
}

/* ───────────── Promotions ───────────── */

const isDate = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function promotions(bid: number, fromIn: string | null, toIn: string | null, fresh: boolean): Promise<Promotions> {
  const to = isDate(toIn) && toIn! <= today() ? toIn! : addDays(today(), -1);
  let from = isDate(fromIn) && fromIn! <= to ? fromIn! : addDays(to, -29);
  if (from < addDays(to, -89)) from = addDays(to, -89);
  const ctx = await shopCtx(bid);
  if (ctx.demo) return demoPromo(from, to);
  return cached(bid, `mkt:promo:${from}:${to}`, 60, fresh, async () => {
    try {
      const sum = await get(bid, ctx, "/analytics/202611/shop_promotions/overview", { start_date: from, end_date: to, promotion_tool: "ALL" });
      const list: Promo[] = [];
      let total: number | null = null;
      let token: string | undefined;
      for (let page = 0; page < 2; page++) {
        const d = await get(bid, ctx, "/analytics/202611/shop_promotions", {
          start_date: from, end_date: to, sort_field: "promotion_gmv", sort_order: "DESC", page_size: 50, ...(token ? { page_token: token } : {}),
        });
        total = num(d?.total_count);
        for (const p of Array.isArray(d?.items) ? d.items : []) {
          list.push({
            id: str(p?.promotion_id, 30), name: str(p?.promotion_name, 160), status: p?.status ? str(p.status, 20) : null,
            type: p?.promotion_type ? str(p.promotion_type, 40) : null,
            start: p?.promotion_period_start_time ? str(p.promotion_period_start_time, 25) : null,
            end: p?.promotion_period_end_time ? str(p.promotion_period_end_time, 25) : null,
            gmv: num(p?.promotion_gmv), orders: num(p?.order_count), items: num(p?.item_quantity), aov: num(p?.average_order_value),
          });
        }
        token = d?.next_page_token || undefined;
        if (!token) break;
      }
      const s = sum?.summary, c = sum?.change_rates;
      return {
        from, to, currency: str(s?.promotion_gmv?.currency, 5) || "MYR",
        summary: s ? { gmv: num(s.promotion_gmv), orders: num(s.order_count), items: num(s.item_quantity), aov: num(s.average_order_value), customers: num(s.average_daily_customer_count) } : null,
        change: c ? { gmv: num(c.promotion_gmv), orders: num(c.order_count), items: num(c.item_quantity), aov: num(c.average_order_value) } : null,
        list, total, demo: false, fetched: stamp(),
      };
    } catch (e) {
      throw friendly(e);
    }
  });
}

/* ───────────── Conversion & discounts (Shop AI Report 202611, shop totals only) ───────────── */

export type Rates = { from: string; to: string; ctor: number | null; live_watch_s: number | null; video_finish: number | null; seller_discount: number | null; seller_shipping: number | null; demo: boolean };

/** One shop-level row for the range. T+1, and TikTok's rates cannot be added up: the range must fit one day, month or year. */
export async function contentRates(bid: number, fromIn: string, toIn: string): Promise<Rates | null> {
  const y = addDays(today(), -1), to = toIn > y ? y : toIn, from = fromIn;
  if (from > to) return null;
  const gran = from === to ? "DAY" : from.slice(0, 7) === to.slice(0, 7) ? "MONTH" : from.slice(0, 4) === to.slice(0, 4) ? "YEAR" : null;
  if (!gran) return null;
  const ctx = await shopCtx(bid);
  if (ctx.demo) return null;
  return cached(bid, `sum:rates:${from}:${to}`, 180, false, async () => {
    try {
      const codes = ["click_to_order_rate", "live_avg_watch_duration_per_view", "video_finish_rate", "seller_product_subsidy_amt", "seller_shipping_subsidy_amt"];
      const d = await withTtContext(bid, "ui", 40_000, () => shopFetch("/analytics/202611/ai_report/data/query", {
        token: ctx.token, cipher: ctx.cipher, query: { page_size: 10 }, timeoutMs: 25_000,
        body: { metric_codes: codes, group_dimensions: [], filters: [], start_date: from, end_date: to, time_granularity: gran },
      }));
      const rows = Array.isArray(d?.rows) ? d.rows : [];
      const v = (code: string) => (rows.length === 1 ? num((rows[0]?.metrics ?? []).find((m: any) => m?.code === code)?.value) : null);
      return { from, to, ctor: v(codes[0]), live_watch_s: v(codes[1]), video_finish: v(codes[2]), seller_discount: v(codes[3]), seller_shipping: v(codes[4]), demo: false };
    } catch (e) {
      throw friendly(e);
    }
  });
}

/* ───────────── Demo (labelled; never shown to a real brand) ───────────── */

function demoBest(kind: BestKind, slot: Slot, category: string | null): Bestsellers {
  const names: Record<BestKind, string[]> = {
    products: ["Serum Contoh A", "Pelembap Contoh B", "Sunscreen Contoh C"],
    creators: ["Creator Contoh 1", "Creator Contoh 2", "Creator Contoh 3"],
    videos: ["Produk Contoh dalam video 1", "Produk Contoh dalam video 2", "Produk Contoh dalam video 3"],
    lives: ["LIVE Contoh 1", "LIVE Contoh 2", "LIVE Contoh 3"],
  };
  const rows: BestRow[] = names[kind].map((name, i): BestRow => ({
    rank: i + 1, id: `demo-${kind}-${i + 1}`, name, sub: kind === "products" ? "Kedai Contoh" : "@contoh", img: null,
    gmv_lo: 90_000 / (i + 1), gmv_hi: 150_000 / (i + 1), currency: "MYR",
    stats: kind === "creators" ? { followers: 50_000 / (i + 1), likes: 800_000 / (i + 1) } : kind === "videos" ? { views: 300_000 / (i + 1), likes: 9_000 / (i + 1), comments: 120, shares: 80, secs: 30, posted: null, products: 1 } : kind === "lives" ? { secs: 10_800, start: null } : { rating: 4.8 },
    mine: i === 1, aff: false,
  }));
  return { kind, slot, date: addDays(today(), -1), category_id: category, rows, demo: true, fetched: stamp() };
}
function demoKw(type: KwType, window: "DAY" | "WEEK", intent: "PRODUCT" | "CONTENT"): Keywords {
  const rows = ["sunscreen", "serum", "moisturizer", "lip tint", "toner"].map((keyword, i) => ({
    keyword, volume: 1000 - i * 120, ctr: 25 + i, cvr: 6 - i * 0.3, clicks: 800 - i * 100, orders: 400 - i * 50, potential: type === "HIGH_POTENTIAL" ? 90 - i * 5 : null, products: 3000 - i * 400,
  }));
  return { type, window, intent, category_id: "601450", from: addDays(today(), -2), to: addDays(today(), -2), rows, categories: [{ id: "601450", name: "Beauty & Personal Care" }], demo: true, fetched: stamp() };
}
function demoRank(period: string, type: string): ShopRanking {
  const shops = [1, 2, 3].map((r) => ({ rank: r, rank_change: 0, status: "RANKED", shop_id: `demo-${r}`, name: `Kedai Contoh ${r}`, img: null }));
  return { period, type, category_id: "601450", snapshot: addDays(today(), -1), total: 1000, categories: [{ id: "601450", name: "Kecantikan & Penjagaan Diri" }],
    self: { rank: 120, rank_change: 3, status: "RANKED", shop_id: "demo-self", name: "Kedai Anda (demo)", img: null }, shops, demo: true, fetched: stamp() };
}
function demoPromo(from: string, to: string): Promotions {
  return { from, to, currency: "MYR", summary: { gmv: 12_000, orders: 130, items: 140, aov: 92.3, customers: 4 }, change: { gmv: 0.2, orders: 0.15, items: 0.1, aov: 0.05 },
    list: [{ id: "demo-1", name: "Promosi Contoh", status: "ONGOING", type: "FIX_PRICE", start: `${from}T00:00:00Z`, end: `${to}T00:00:00Z`, gmv: 12_000, orders: 130, items: 140, aov: 92.3 }],
    total: 1, demo: true, fetched: stamp() };
}
