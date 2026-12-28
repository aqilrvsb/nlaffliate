import db from "@/lib/db";
import { VIDEO_IDENTITY_TYPES, decryptToken, identityRef, ttFetch, type GmvIdentity } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { accountTz, localToDate } from "@/lib/adsSession";
import { localParts } from "@/lib/roiProtection";
import { buildPromoDays } from "@/lib/adsGmv";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { DEMO_ONAIR_ELSEWHERE, demoPersona, personaHandle } from "@/lib/demoPersona";

/**
 * "Kempen baharu" wizard for GMV Max (LIVE or Product). Reads what TikTok allows for one ad account
 * (shops, identities, products, recommendation) and builds the POST /campaign/gmv_max/create/ request.
 * lib/adsWrite.ts runs it (dry_run = audited only). Every read is triggered by a person opening a
 * step of the wizard. Demo brands get the same shapes from their own sample data.
 *
 * TikTok rules applied before a request is built (v1.3 docs):
 *   - shop: is_gmv_max_available and exclusively authorised to this ad account (store/list);
 *     store_id + store_authorized_bc_id always from the same store/list entry;
 *   - LIVE: exactly one identity with live_gmv_max_available (else OCCUPIED / UNAUTHORIZED);
 *   - Product: "Semua produk" only when shop_ad_usage_check says promote_all_products_allowed;
 *     chosen products must be AVAILABLE and UNOCCUPIED (max 400 since TikTok's 6 Mar 2026 change; verifyCreate
 *     re-reads the new campaign and flags a product count that differs from what was sent); 0–20 identities with
 *     product_gmv_max_available as video sources (none = product images);
 *   - ROI target with one decimal (deep_bid_type VO_MIN_ROAS); request_id is a 64-bit integer string.
 */

export type CreateType = "LIVE" | "PRODUCT";
/** item_group_ids per Product GMV Max campaign (TikTok raised 50 → 400 on create and update, 6 Mar 2026). */
export const MAX_CAMPAIGN_PRODUCTS = 400;
export type StoreReason = "not_available" | "no_exclusive" | "other_exclusive" | null;
export type StoreOpt = {
  store_id: string; store_name: string; bc_id: string | null; thumbnail: string | null;
  usable: boolean; reason: StoreReason; exclusive_name: string | null;
};
export type IdentityOpt = {
  identity_id: string; identity_type: string; user_name: string | null; display_name: string | null; avatar: string | null;
  product_ok: boolean; live_ok: boolean; live_reason: "OCCUPIED" | "UNAUTHORIZED" | null; shop_ads: boolean;
};
export type ProductOpt = {
  spu: string; title: string; image: string | null; price: string | null; currency: string | null; sales: number | null;
  usable: boolean; reason: "NOT_AVAILABLE" | "OCCUPIED" | null; shop_ads: boolean;
};
export type Usage = { promote_all: boolean | null; shop_ads: boolean | null };
/** A TikTok post that can be picked as a creative (Manual selection). */
export type PostOpt = { item_id: string; text: string | null; cover: string | null; user_name: string | null; spus: string[] };
export type Recommend = { roas_bid: number | null; budget: number | null } | null;
export type CreateCtx = {
  source: "tiktok" | "demo" | "none"; note: string | null; currency: string; tz: string; advertiser_name: string;
};

const ID_RX = /^(\d{5,25}|DEMO-[A-Z0-9-]+)$/;
const LOCAL_RX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const NAME_MAX = 512;

type Conn = { demo: boolean; token: string | null };

/** The brand's selected ad account + how we can read it. Null when the account is not the brand's. */
export async function createContext(bid: number, adv: string): Promise<{ ctx: CreateCtx; conn: Conn; link: { store_id: string | null; store_name: string | null } } | null> {
  if (!ID_RX.test(adv)) return null;
  const c = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!c) return null;
  const link = await db
    .prepare(
      `SELECT advertiser_name, store_id, store_name, COALESCE(currency, 'MYR') AS currency FROM tiktok_ads_links
        WHERE brand_user_id = ? AND advertiser_id = ? AND selected`
    )
    .get<{ advertiser_name: string | null; store_id: string | null; store_name: string | null; currency: string }>(bid, adv);
  if (!link) return null;
  const tz = await accountTz(bid, adv);
  const base = { currency: link.currency, tz, advertiser_name: link.advertiser_name ?? adv };
  const ln = { store_id: link.store_id, store_name: link.store_name };
  if (c.demo) return { ctx: { ...base, source: "demo", note: null }, conn: { demo: true, token: null }, link: ln };
  if (!c.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok)
    return { ctx: { ...base, source: "none", note: "Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max." }, conn: { demo: false, token: null }, link: ln };
  return { ctx: { ...base, source: "tiktok", note: null }, conn: { demo: false, token: decryptToken(c.access_token_enc) }, link: ln };
}

const tt = <T,>(bid: number, fn: () => Promise<T>) => withTtContext(bid, "ui", 20_000, fn);

/* ── Shops ──────────────────────────────────────────────────────── */

export async function listStores(bid: number, adv: string, conn: Conn, link: { store_id: string | null; store_name: string | null }): Promise<StoreOpt[]> {
  if (conn.demo) {
    return [
      { store_id: link.store_id ?? "DEMO-STORE-001", store_name: link.store_name ?? "Demo Store (Sample)", bc_id: "DEMO-BC-1", thumbnail: null,
        usable: true, reason: null, exclusive_name: null },
      { store_id: "DEMO-STORE-002", store_name: "Kedai Rakan (Sample)", bc_id: "DEMO-BC-2", thumbnail: null,
        usable: false, reason: "other_exclusive", exclusive_name: "Agensi Lain (Sample)" },
    ];
  }
  if (!conn.token) return [];
  const d = await tt(bid, () => ttFetch("/gmv_max/store/list/", { token: conn.token!, bigIntSafe: true, query: { advertiser_id: adv } }));
  return (d.store_list ?? []).map((s: any): StoreOpt => {
    const ex = s.exclusive_authorized_advertiser_info;
    const exId = ex?.advertiser_id ? String(ex.advertiser_id) : null;
    const reason: StoreReason = s.is_gmv_max_available === false ? "not_available" : !exId ? "no_exclusive" : exId !== adv ? "other_exclusive" : null;
    return {
      store_id: String(s.store_id), store_name: String(s.store_name ?? s.store_id),
      bc_id: s.store_authorized_bc_id ? String(s.store_authorized_bc_id) : null,
      thumbnail: s.thumbnail_url ? String(s.thumbnail_url) : null,
      usable: !reason && !!s.store_authorized_bc_id, reason: reason ?? (s.store_authorized_bc_id ? null : "not_available"),
      exclusive_name: reason === "other_exclusive" ? String(ex?.advertiser_name ?? exId) : null,
    };
  });
}

/* ── Identities ─────────────────────────────────────────────────── */

type RawIdentity = GmvIdentity & { live_gmv_max_available?: boolean; unavailable_reason?: string; is_running_custom_shop_ads?: boolean; store_id?: string };

const toOpt = (i: RawIdentity): IdentityOpt => ({
  identity_id: String(i.identity_id), identity_type: String(i.identity_type),
  user_name: i.user_name ? String(i.user_name) : null, display_name: i.display_name ? String(i.display_name) : null,
  avatar: i.profile_image ? String(i.profile_image) : null,
  product_ok: i.product_gmv_max_available === true, live_ok: i.live_gmv_max_available === true,
  live_reason: i.live_gmv_max_available === true ? null
    : i.unavailable_reason === "OCCUPIED" ? "OCCUPIED" : i.unavailable_reason === "UNAUTHORIZED" ? "UNAUTHORIZED" : null,
  shop_ads: i.is_running_custom_shop_ads === true,
});

async function demoIdentities(bid: number): Promise<RawIdentity[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (tt_account_name) tt_account_name AS u, stat_date::text AS d, operation_status AS s
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL
        ORDER BY tt_account_name, stat_date DESC`
    )
    .all<{ u: string; d: string; s: string }>(bid);
  const recent = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const out: RawIdentity[] = [{
    identity_id: "DEMO-ID-0", identity_type: "TTS_TT", user_name: "demo.official", display_name: "Demo Official (Sample)",
    product_gmv_max_available: true, live_gmv_max_available: true,
  }];
  rows.forEach((r, i) => {
    const occupied = r.s === "ENABLE" && r.d >= recent;
    const unauthorized = !occupied && r.u.endsWith("10");
    out.push({
      identity_id: `DEMO-ID-${i + 1}`, identity_type: "BC_AUTH_TT", identity_authorized_bc_id: "DEMO-BC-1",
      user_name: r.u, display_name: r.u, product_gmv_max_available: true,
      live_gmv_max_available: !occupied && !unauthorized,
      unavailable_reason: occupied ? "OCCUPIED" : unauthorized ? "UNAUTHORIZED" : undefined,
      is_running_custom_shop_ads: r.u.endsWith("05"),
    });
  });
  // QA fixture (LIVE Sekarang "elsewhere"): an on-air host TikTok lists as taken by a LIVE campaign that is
  // not in the brand's synced data — see seedShopDemo.
  const taken = personaHandle(await demoPersona(bid), DEMO_ONAIR_ELSEWHERE);
  if (!out.some((i) => i.user_name === taken))
    out.push({
      identity_id: "DEMO-ID-X1", identity_type: "BC_AUTH_TT", identity_authorized_bc_id: "DEMO-BC-1",
      user_name: taken, display_name: taken, product_gmv_max_available: true,
      live_gmv_max_available: false, unavailable_reason: "OCCUPIED", is_running_custom_shop_ads: false,
    });
  return out;
}

async function rawIdentities(bid: number, adv: string, conn: Conn, store: StoreOpt): Promise<RawIdentity[]> {
  if (conn.demo) return demoIdentities(bid);
  if (!conn.token) return [];
  const d = await tt(bid, () => ttFetch("/gmv_max/identity/get/", {
    token: conn.token!, bigIntSafe: true, query: { advertiser_id: adv, store_id: store.store_id, store_authorized_bc_id: store.bc_id ?? undefined },
  }));
  return (d.identity_list ?? []) as RawIdentity[];
}

/* ── Products ───────────────────────────────────────────────────── */

const toProduct = (p: any): ProductOpt => {
  const reason = p.status === "NOT_AVAILABLE" ? "NOT_AVAILABLE" : p.gmv_max_ads_status === "OCCUPIED" ? "OCCUPIED" : null;
  return {
    spu: String(p.item_group_id), title: String(p.title ?? p.item_group_id),
    image: p.product_image_url ? String(p.product_image_url) : null,
    price: p.min_price == null ? null : p.max_price != null && String(p.max_price) !== String(p.min_price) ? `${p.min_price}–${p.max_price}` : String(p.min_price),
    currency: p.currency ? String(p.currency) : null, sales: p.historical_sales == null ? null : Number(p.historical_sales),
    usable: !reason, reason, shop_ads: p.is_running_custom_shop_ads === true,
  };
};

async function demoProducts(bid: number): Promise<ProductOpt[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (p.item_group_id) p.item_group_id AS spu, p.product_name AS title, p.product_image_url AS image,
              COALESCE(p.currency, 'MYR') AS currency
         FROM tiktok_gmv_product_daily p
        WHERE p.brand_user_id = ? AND p.demo
        ORDER BY p.item_group_id, p.stat_date DESC`
    )
    .all<{ spu: string; title: string | null; image: string | null; currency: string }>(bid);
  const list: ProductOpt[] = rows.map((r) => ({
    spu: r.spu, title: r.title ?? r.spu, image: r.image, price: null, currency: r.currency, sales: null,
    usable: false, reason: "OCCUPIED", shop_ads: false,
  }));
  list.push(
    { spu: "DEMO-SPU-1005", title: "Sample Lip Tint 5g", image: null, price: "59", currency: "MYR", sales: 120, usable: true, reason: null, shop_ads: false },
    { spu: "DEMO-SPU-1006", title: "Sample Mist 100ml", image: null, price: "29", currency: "MYR", sales: 64, usable: true, reason: null, shop_ads: true },
    { spu: "DEMO-SPU-1007", title: "Sample Hand Cream 50ml", image: null, price: "35", currency: "MYR", sales: 8, usable: false, reason: "NOT_AVAILABLE", shop_ads: false },
  );
  return list;
}

export type ProductPage = { products: ProductOpt[]; page: number; total_page: number; total: number | null };
export const PRODUCT_PAGE_SIZE = 100;
export const FIRST_PRODUCT_PAGES = 3;

/** One page (100) of the shop's GMV Max-eligible products, best sellers first. keyword: product name, or an exact
 *  SPU ID. Every product of the shop can be reached page by page (the first load stops at FIRST_PRODUCT_PAGES). */
export async function productPage(bid: number, adv: string, conn: Conn, store: StoreOpt, opts: { page?: number; keyword?: string } = {}): Promise<ProductPage> {
  const page = Math.min(500, Math.max(1, Math.floor(Number(opts.page) || 1)));
  const kw = (opts.keyword ?? "").trim().slice(0, 100);
  if (conn.demo) {
    const s = kw.toLowerCase();
    const all = (await demoProducts(bid)).filter((p) => !s || p.title.toLowerCase().includes(s) || p.spu.toLowerCase().includes(s));
    return { products: page === 1 ? all : [], page, total_page: 1, total: all.length };
  }
  if (!conn.token || !store.bc_id) return { products: [], page, total_page: 1, total: 0 };
  const filtering: Record<string, unknown> = { ad_creation_eligible: "GMV_MAX" };
  if (/^\d{10,25}$/.test(kw)) filtering.item_group_ids = [kw];
  else if (kw) filtering.product_name = kw;
  const d = await tt(bid, () => ttFetch("/store/product/get/", {
    token: conn.token!, bigIntSafe: true,
    query: { advertiser_id: adv, bc_id: store.bc_id, store_id: store.store_id, filtering,
      sort_field: "historical_sales", sort_type: "DESC", page, page_size: PRODUCT_PAGE_SIZE },
  }));
  const tn = Number(d.page_info?.total_number);
  return {
    products: (d.store_products ?? []).map(toProduct), page,
    total_page: Math.max(1, Number(d.page_info?.total_page ?? 1) || 1), total: Number.isFinite(tn) ? tn : null,
  };
}

/** The first FIRST_PRODUCT_PAGES pages (up to 300 products, best sellers first) + how many pages the shop has. */
export async function listProducts(bid: number, adv: string, conn: Conn, store: StoreOpt): Promise<Omit<ProductPage, "page">> {
  const out: ProductOpt[] = [];
  let total_page = 1;
  let total: number | null = null;
  for (let page = 1; page <= FIRST_PRODUCT_PAGES; page++) {
    const d = await productPage(bid, adv, conn, store, { page });
    out.push(...d.products);
    total_page = d.total_page;
    total = d.total;
    if (d.total_page <= page) break;
  }
  return { products: out, total_page, total };
}

/** The chosen products, read fresh (10 SPUs per request, the endpoint's limit). */
async function productsById(bid: number, adv: string, conn: Conn, store: StoreOpt, spus: string[]): Promise<Map<string, ProductOpt>> {
  const m = new Map<string, ProductOpt>();
  if (conn.demo) {
    for (const p of await demoProducts(bid)) if (spus.includes(p.spu)) m.set(p.spu, p);
    return m;
  }
  if (!conn.token || !store.bc_id) return m;
  // TikTok answers 10 SPUs per request; up to 400 SPUs = 40 requests, run 4 at a time so a preview stays
  // well inside the route's 60 s (the limiter still paces them).
  const chunks: string[][] = [];
  for (let i = 0; i < spus.length; i += 10) chunks.push(spus.slice(i, i + 10));
  await tt(bid, async () => {
    for (let i = 0; i < chunks.length; i += 4) {
      const ds = await Promise.all(chunks.slice(i, i + 4).map((ids) => ttFetch("/store/product/get/", {
        token: conn.token!, bigIntSafe: true,
        query: { advertiser_id: adv, bc_id: store.bc_id, store_id: store.store_id,
          filtering: { ad_creation_eligible: "GMV_MAX", item_group_ids: ids }, page_size: 10 },
      })));
      for (const d of ds) for (const p of d.store_products ?? []) m.set(String(p.item_group_id), toProduct(p));
    }
  });
  return m;
}

export async function shopUsage(bid: number, adv: string, conn: Conn, store: StoreOpt): Promise<Usage> {
  if (conn.demo) return { promote_all: false, shop_ads: false };
  if (!conn.token) return { promote_all: null, shop_ads: null };
  const d = await tt(bid, () => ttFetch("/gmv_max/store/shop_ad_usage_check/", { token: conn.token!, query: { advertiser_id: adv, store_id: store.store_id } }));
  return {
    promote_all: typeof d.promote_all_products_allowed === "boolean" ? d.promote_all_products_allowed : null,
    shop_ads: typeof d.is_running_custom_shop_ads === "boolean" ? d.is_running_custom_shop_ads : null,
  };
}

/** TikTok's suggestion for one choice is kept 6 h (per server instance), so repeat views cost no API call. */
const REC_TTL_MS = 6 * 3_600_000;
const recCache = new Map<string, { at: number; v: Recommend }>();

export async function recommendNew(bid: number, adv: string, conn: Conn, store: StoreOpt, type: CreateType, identityId: string | null, spus: string[], cacheOnly = false): Promise<Recommend> {
  if (type === "LIVE" && !identityId) return null;
  if (conn.demo) return type === "LIVE" ? { roas_bid: 4, budget: 300 } : { roas_bid: 3.5, budget: 200 };
  if (!conn.token) return null;
  const key = [bid, adv, store.store_id, type, identityId ?? "", [...spus].sort().join(",")].join("|");
  const hit = recCache.get(key);
  if (hit && Date.now() - hit.at < REC_TTL_MS) return hit.v;
  if (cacheOnly) return null;
  try {
    const d = await tt(bid, () => ttFetch("/gmv_max/bid/recommend/", {
      token: conn.token!,
      query: { advertiser_id: adv, store_id: store.store_id, shopping_ads_type: type, optimization_goal: "VALUE",
        identity_id: type === "LIVE" ? identityId : undefined,
        item_group_ids: type === "PRODUCT" && spus.length ? spus.slice(0, 50) : undefined },
    }));
    const v = { roas_bid: d.roas_bid == null ? null : Number(d.roas_bid), budget: d.budget == null ? null : Number(d.budget) };
    if (recCache.size >= 500) recCache.delete(recCache.keys().next().value as string);
    recCache.set(key, { at: Date.now(), v });
    return v;
  } catch {
    return null;
  }
}

/* ── Posts (Manual creative selection) ──────────────────────────── */

const POST_RX = /^(\d{10,25}|DEMO-[A-Z0-9-]+)$/;

/** Sample posts for demo brands: two per product, plus one post that features two products. */
async function demoPosts(bid: number, spus: string[]): Promise<any[]> {
  const prods = (await demoProducts(bid)).sort((a, b) => Number(b.usable) - Number(a.usable)).slice(0, 8);
  const idn = { identity_id: "DEMO-ID-0", identity_type: "TTS_TT", user_name: "demo.official" };
  const out: any[] = [];
  prods.forEach((p, i) => {
    for (const k of [1, 2]) {
      out.push({ item_id: `DEMO-POST-${i + 1}-${k}`, text: `${p.title} — video ${k} (Sample)`, spu_id_list: [p.spu], identity_info: idn,
        video_info: { video_id: `DEMO-VID-${i + 1}-${k}`, video_cover_url: null } });
    }
  });
  if (prods.length >= 2)
    out.push({ item_id: "DEMO-POST-MIX", text: "Bundle video (Sample)", spu_id_list: [prods[0].spu, prods[1].spu], identity_info: idn,
      video_info: { video_id: "DEMO-VID-MIX", video_cover_url: null } });
  return spus.length ? out.filter((p) => p.spu_id_list.some((s: string) => spus.includes(s))) : out;
}

/**
 * The shop's posts that a Product GMV Max campaign may use (GMV first within each identity batch), from every one of
 * the store's TikTok accounts (fixed batches of 20, videoIdentityBatches) and video-code posts. `spus` limits them to
 * posts featuring those products; `keyword` is TikTok's caption / exact post-ID search.
 */
async function rawPosts(bid: number, adv: string, conn: Conn, store: StoreOpt, spus: string[], keyword = ""): Promise<any[]> {
  if (conn.demo) {
    const list = await demoPosts(bid, spus);
    const k = keyword.trim().toLowerCase();
    return k ? list.filter((p) => p.item_id.toLowerCase() === k || String(p.text).toLowerCase().includes(k)) : list;
  }
  if (!conn.token || !store.bc_id) return [];
  // Every identity batch (fixed order), AUTH_CODE posts with the first one — the same read as the daily "Beg Kuning" sync.
  const batches = await videoIdentityBatches(bid, adv, conn, store);
  if (!batches.length) batches.push([]);
  const pages = batches.length > 2 ? 2 : 4; // ≤ 20 TikTok reads per wizard load
  const out = new Map<string, any>();
  let refused: unknown = null;
  let ok = 0;
  await tt(bid, async () => {
    for (let b = 0; b < batches.length; b++) {
      try {
        for (let page = 1; page <= pages; page++) {
          const d = await ttFetch("/gmv_max/video/get/", {
            token: conn.token!, bigIntSafe: true,
            query: {
              advertiser_id: adv, store_id: store.store_id, store_authorized_bc_id: store.bc_id, need_auth_code_video: b === 0,
              identity_list: batches[b].length ? batches[b] : undefined, spu_id_list: spus.length ? spus.slice(0, 50) : undefined,
              keyword: keyword.trim() || undefined, sort_field: "GMV", sort_type: "DESC", page, page_size: 50,
            },
          });
          for (const it of d.item_list ?? []) if (it?.item_id && !out.has(String(it.item_id))) out.set(String(it.item_id), it);
          if (Number(d.page_info?.total_page ?? 1) <= page) break;
        }
        ok++;
      } catch (e) {
        refused ??= e; // one batch refused: keep the others' videos
      }
    }
  });
  if (!ok && refused) throw refused;
  return [...out.values()];
}

const toPost = (p: any): PostOpt => ({
  item_id: String(p.item_id), text: p.text ? String(p.text).slice(0, 200) : null,
  cover: httpsOrNull(p.video_info?.video_cover_url),
  user_name: p.identity_info?.user_name ? String(p.identity_info.user_name) : p.identity_info?.display_name ? String(p.identity_info.display_name) : null,
  spus: Array.isArray(p.spu_id_list) ? p.spu_id_list.map(String) : [],
});

export async function listPosts(bid: number, adv: string, conn: Conn, store: StoreOpt, spus: string[], keyword = ""): Promise<PostOpt[]> {
  return (await rawPosts(bid, adv, conn, store, spus, keyword)).map(toPost);
}

/** Campaigns created today (MYT) for the brand's GMV Max, and how many of those were rehearsals (dry run). */
export async function createdToday(bid: number): Promise<{ n: number; tests: number }> {
  const r = await db
    .prepare(
      `SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE status = 'dry_run')::int AS tests FROM ads_write_audit
        WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'create' AND status IN ('ok', 'dry_run')
          AND at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur')`
    )
    .get<{ n: number; tests: number }>(bid);
  return { n: r?.n ?? 0, tests: r?.tests ?? 0 };
}

/** TikTok takes at most 20 identities per video read; we read at most 10 batches (200 identities) per request. */
const ID_BATCH = 20;
const ID_BATCHES_MAX = 10;
const ID_RANK: Record<string, number> = { TTS_TT: 0, BC_AUTH_TT: 1, TT_USER: 2 };

/**
 * The shop's video-source identities (Product GMV Max, TT_USER / BC_AUTH_TT / TTS_TT) as TikTok's identity_list refs,
 * in a FIXED order and in TikTok's batches of 20. identity/get answers in a different order on every call (QASTCADE:
 * 103–104 identities, 27 Dec 2026), so "the first 20" was a different subset each time and the video and post lists
 * changed on every reload. The shop's own accounts come first, then creators; ties by identity_id.
 */
export async function videoIdentityBatches(bid: number, adv: string, conn: Conn, store: StoreOpt): Promise<Record<string, string>[][]> {
  if (conn.demo || !conn.token) return [];
  const usable = (await rawIdentities(bid, adv, conn, store))
    .filter((i) => i.product_gmv_max_available === true && VIDEO_IDENTITY_TYPES.includes(String(i.identity_type)))
    .sort((a, b) => (ID_RANK[String(a.identity_type)] ?? 9) - (ID_RANK[String(b.identity_type)] ?? 9)
      || String(a.identity_id).localeCompare(String(b.identity_id)));
  const out: Record<string, string>[][] = [];
  for (let i = 0; i < usable.length && out.length < ID_BATCHES_MAX; i += ID_BATCH)
    out.push(usable.slice(i, i + ID_BATCH).map((x) => identityRef(x, store.store_id)));
  return out;
}

/** Identities as the wizard shows them (fresh read). */
export async function listIdentities(bid: number, adv: string, conn: Conn, store: StoreOpt): Promise<IdentityOpt[]> {
  return (await rawIdentities(bid, adv, conn, store)).map(toOpt);
}

/* ── The request ────────────────────────────────────────────────── */

export type CreatePlan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  path: string; body: Record<string, unknown>; objectName: string; ctx: CreateCtx; recommend: Recommend;
  /** "Paused after creation": TikTok's create has no status field, so the job pauses the new campaign right after. */
  pauseAfter: boolean;
};

const utcString = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A fresh idempotency key: a positive 64-bit integer as a string. */
export const newRequestId = () => `${Date.now()}${String(Math.floor(Math.random() * 1e5)).padStart(5, "0")}`;

/**
 * Shared reads while planning many campaigns of one ad account at once (Batch Create's review): the account,
 * its shops, the shop's identities and the chosen products are read once for every plan, and TikTok's
 * suggestion is taken only from the cache (no extra call per plan). Each item is still re-planned fresh,
 * without a memo, when it runs.
 */
export type PlanMemo = {
  adv?: string;
  got?: ReturnType<typeof createContext>;
  stores?: Promise<StoreOpt[]>;
  idents?: Promise<RawIdentity[]>;
  products: Map<string, ProductOpt>;
};
export const newPlanMemo = (): PlanMemo => ({ products: new Map() });

/** Validate the wizard's answers against TikTok's current state and build the create request. Throws Error(message).
 *  opts.copyOf: Copy & Rebuild of that campaign — its own products are still occupied by it (it is paused just
 *  before the create), so "occupied" is accepted for them; TikTok still validates the create itself.
 *  opts.memo: Batch Create's review (see PlanMemo).
 *  opts.lateStartOk: a Batch Create item whose start time passed while earlier plans ran starts now instead. */
export async function planCreate(bid: number, v: any, opts: { copyOf?: string; memo?: PlanMemo; lateStartOk?: boolean } = {}): Promise<CreatePlan> {
  const adv = String(v?.advertiser_id ?? "");
  const memo = opts.memo;
  if (memo && memo.adv && memo.adv !== adv) throw new Error("Permintaan tidak sah.");
  if (memo) memo.adv = adv;
  const got = await (memo ? (memo.got ??= createContext(bid, adv)) : createContext(bid, adv));
  if (!got) throw new Error("Akaun iklan tidak dijumpai untuk brand ini.");
  const { ctx, conn, link } = got;
  if (ctx.source === "none") throw new Error("Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max.");
  const type: CreateType | null = v?.type === "LIVE" ? "LIVE" : v?.type === "PRODUCT" ? "PRODUCT" : null;
  if (!type) throw new Error("Permintaan tidak sah.");

  const name = String(v?.campaign_name ?? "").trim();
  if (!name) throw new Error("Nama kempen diperlukan.");
  if (name.length > NAME_MAX) throw new Error("Nama kempen terlalu panjang.");
  const budget = round2(Number(v?.budget));
  if (!(budget > 0)) throw new Error("Bajet harian mesti lebih daripada 0.");
  const roas = round1(Number(v?.roas_bid));
  if (!(roas > 0)) throw new Error("ROI target mesti lebih daripada 0.");

  // Shop: the same store/list entry gives store_id and store_authorized_bc_id.
  const stores = await (memo ? (memo.stores ??= listStores(bid, adv, conn, link)) : listStores(bid, adv, conn, link));
  const store = stores.find((s) => s.store_id === String(v?.store_id ?? ""));
  if (!store) throw new Error("Kedai tidak dijumpai untuk akaun iklan ini.");
  if (store.reason === "not_available") throw new Error("Kedai ini tidak layak untuk GMV Max.");
  if (store.reason === "no_exclusive" || store.reason === "other_exclusive")
    throw new Error("Akaun iklan ini tiada kebenaran eksklusif GMV Max untuk kedai ini — urus di TikTok Ads Manager.");
  if (!store.usable || !store.bc_id) throw new Error("Kedai ini tidak layak untuk GMV Max.");

  // Schedule, in the ad account's time zone.
  const now = Date.now();
  const startLocal = typeof v?.start_local === "string" && v.start_local.trim() ? v.start_local.trim() : null;
  const endLocal = typeof v?.end_local === "string" && v.end_local.trim() ? v.end_local.trim() : null;
  if ((startLocal && !LOCAL_RX.test(startLocal)) || (endLocal && !LOCAL_RX.test(endLocal))) throw new Error("Masa tidak sah.");
  if (v?.schedule === "window" && (!startLocal || !endLocal)) throw new Error("Pilih masa mula dan masa tamat untuk tetingkap tetap.");
  let start = startLocal ? localToDate(startLocal, ctx.tz) : new Date(now);
  let lateStart = false;
  if (startLocal && start.getTime() < now - 5 * 60_000) {
    if (!opts.lateStartOk) throw new Error("Masa mula sudah lepas.");
    start = new Date(now);
    lateStart = true;
  }
  if (start.getTime() >= Date.UTC(2028, 0, 1)) throw new Error("Masa mula terlalu jauh.");
  const end = endLocal ? localToDate(endLocal, ctx.tz) : null;
  if (end && (end.getTime() < Math.max(now, start.getTime()) + 60 * 60_000)) throw new Error("Masa tamat mesti sekurang-kurangnya 1 jam selepas masa mula.");
  if (end && end.getTime() >= Date.UTC(2038, 0, 1)) throw new Error("Masa tamat terlalu jauh.");

  const warnings: string[] = [];
  if (lateStart) warnings.push("Masa mula sudah lepas semasa pelan ini dijalankan — kempen mula serta-merta.");
  const raw = await (memo ? (memo.idents ??= rawIdentities(bid, adv, conn, store)) : rawIdentities(bid, adv, conn, store));
  const byId = new Map(raw.map((i) => [String(i.identity_id), i]));
  const ids: string[] = Array.isArray(v?.identity_ids) ? [...new Set<string>(v.identity_ids.map((x: unknown) => String(x)))] : [];

  const body: Record<string, unknown> = {
    advertiser_id: adv,
    request_id: /^\d{10,19}$/.test(String(v?.request_id ?? "")) ? String(v.request_id) : newRequestId(),
    store_id: store.store_id, store_authorized_bc_id: store.bc_id,
    shopping_ads_type: type, optimization_goal: "VALUE", deep_bid_type: "VO_MIN_ROAS",
    roas_bid: roas, budget, campaign_name: name,
    schedule_type: end ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW",
    schedule_start_time: utcString(start),
    ...(end ? { schedule_end_time: utcString(end) } : {}),
  };
  const after: Record<string, unknown> = { campaign_name: name, type, store: store.store_name };
  let spus: string[] = [];
  let identityForRec: string | null = null;

  if (type === "LIVE") {
    if (ids.length !== 1) throw new Error("Pilih satu akaun TikTok untuk LIVE.");
    const i = byId.get(ids[0]);
    if (!i) throw new Error("Akaun TikTok tidak dijumpai untuk kedai ini.");
    const o = toOpt(i);
    if (!o.live_ok)
      throw new Error(o.live_reason === "OCCUPIED" ? "Akaun TikTok ini sudah digunakan oleh kempen LIVE GMV Max lain yang aktif."
        : o.live_reason === "UNAUTHORIZED" ? "Akaun TikTok ini belum dibenarkan untuk LIVE GMV Max."
        : "Akaun TikTok ini tidak tersedia untuk LIVE GMV Max.");
    if (o.shop_ads) warnings.push("Akaun TikTok ini juga digunakan oleh Shopping Ads lain yang aktif — semak di TikTok Ads Manager.");
    body.identity_list = [identityRef(i, store.store_id)];
    after.identities = [o.user_name ?? o.display_name ?? o.identity_id];
    identityForRec = o.identity_id;
  } else {
    const mode = v?.product_mode === "ALL" ? "ALL" : v?.product_mode === "CUSTOM" ? "CUSTOM" : null;
    if (!mode) throw new Error("Pilih produk untuk dipromosi.");
    if (mode === "ALL") {
      const u = await shopUsage(bid, adv, conn, store);
      if (u.promote_all !== true && !(opts.copyOf && u.promote_all === false))
        throw new Error("TikTok tidak membenarkan \"Semua produk\" untuk kedai ini sekarang — pilih produk tertentu.");
      if (opts.copyOf && u.promote_all === false)
        warnings.push("Semua produk kini digunakan oleh kempen sumber — kempen sumber dihentikan sementara dahulu sebelum salinan dicipta.");
      if (u.shop_ads) warnings.push("Kedai ini juga digunakan oleh Shopping Ads lain yang aktif — semak di TikTok Ads Manager.");
      body.product_specific_type = "ALL";
      after.products = "ALL";
    } else {
      spus = Array.isArray(v?.spus) ? [...new Set<string>(v.spus.map((x: unknown) => String(x)))] : [];
      if (!spus.length) throw new Error("Pilih sekurang-kurangnya satu produk.");
      if (spus.length > MAX_CAMPAIGN_PRODUCTS) throw new Error("Maksimum 400 produk dalam satu kempen.");
      let found: Map<string, ProductOpt>;
      if (memo) {
        const missing = spus.filter((s) => !memo.products.has(s));
        if (missing.length) for (const [k, p] of await productsById(bid, adv, conn, store, missing)) memo.products.set(k, p);
        found = memo.products;
      } else {
        found = await productsById(bid, adv, conn, store, spus);
      }
      const list = spus.map((s) => found.get(s));
      if (list.some((p) => !p)) throw new Error("Produk tidak dijumpai dalam kedai ini.");
      const occ = (p: ProductOpt) => p.reason === "OCCUPIED";
      if (!opts.copyOf && list.some((p) => occ(p!))) throw new Error("Produk yang dipilih sudah digunakan oleh kempen GMV Max lain yang aktif.");
      if (list.some((p) => !p!.usable && !(opts.copyOf && occ(p!)))) throw new Error("Produk yang dipilih tidak tersedia untuk iklan.");
      if (opts.copyOf && list.some((p) => occ(p!)))
        warnings.push("Produk ini kini digunakan oleh kempen sumber — kempen sumber dihentikan sementara dahulu sebelum salinan dicipta.");
      if (list.some((p) => p!.shop_ads)) warnings.push("Sebahagian produk yang dipilih juga digunakan oleh Shopping Ads lain yang aktif — semak di TikTok Ads Manager.");
      body.product_specific_type = "CUSTOMIZED_PRODUCTS";
      body.item_group_ids = spus;
      after.products = list.map((p) => p!.title);
    }
    if (v?.creative_mode === "MANUAL") {
      // Manual selection: the chosen posts, each with the campaign products it features (fresh from video/get).
      const seen = new Set<string>();
      // Copy & Rebuild only: each pick may carry the source campaign's identity + video (server-read from
      // /campaign/gmv_max/info/), used when /gmv_max/video/get does not list the post.
      type Src = { identity_info: any; video_id: string };
      const picks: { item_id: string; spus: string[] | null; src: Src | null }[] = [];
      for (const x of Array.isArray(v?.items) ? v.items : []) {
        const id = String(x?.item_id ?? "");
        if (!POST_RX.test(id)) throw new Error("Video tidak sah.");
        if (seen.has(id)) continue;
        seen.add(id);
        const src: Src | null = opts.copyOf && x?.src?.identity_info?.identity_id && x?.src?.identity_info?.identity_type && x?.src?.video_id
          ? { identity_info: x.src.identity_info, video_id: String(x.src.video_id) } : null;
        picks.push({ item_id: id, spus: Array.isArray(x?.spus) ? x.spus.map((s: unknown) => String(s)) : null, src });
      }
      if (!picks.length) throw new Error("Pilih sekurang-kurangnya satu video.");
      if (picks.length > 50) throw new Error("Maksimum 50 video dalam satu kempen.");
      const posts = new Map((await rawPosts(bid, adv, conn, store, spus)).map((p) => [String(p.item_id), p]));
      // A post found by search may sit past the first pages: look it up by its exact ID (at most 10).
      const missing = picks.filter((p) => !posts.has(p.item_id) && !p.src);
      if (missing.length > 10) throw new Error("Video tidak dijumpai untuk kedai ini — muat semula senarai video.");
      for (const m of missing) for (const p of await rawPosts(bid, adv, conn, store, spus, m.item_id)) posts.set(String(p.item_id), p);
      const items = picks.map((pk) => {
        const p = posts.get(pk.item_id);
        if (!p && pk.src) {
          const linked = (pk.spus ?? []).filter((s) => mode !== "CUSTOM" || spus.includes(s));
          if (!linked.length) throw new Error("Video yang dipilih tidak dikaitkan dengan produk kempen ini.");
          return { item_id: pk.item_id, spu_id_list: linked, identity_info: identityRef(pk.src.identity_info, store.store_id), video_info: { video_id: pk.src.video_id } };
        }
        if (!p) throw new Error("Video tidak dijumpai untuk kedai ini — muat semula senarai video.");
        const own: string[] = Array.isArray(p.spu_id_list) ? p.spu_id_list.map(String) : [];
        let linked = mode === "CUSTOM" ? own.filter((s) => spus.includes(s)) : own;
        if (pk.spus) linked = linked.filter((s) => pk.spus!.includes(s));
        if (!linked.length) throw new Error("Video yang dipilih tidak dikaitkan dengan produk kempen ini.");
        const idn = p.identity_info;
        const vid = p.video_info?.video_id ? String(p.video_info.video_id) : "";
        if (!idn?.identity_id || !idn?.identity_type || !vid) throw new Error("Video ini tidak boleh digunakan sebagai iklan.");
        return { item_id: String(p.item_id), spu_id_list: linked, identity_info: identityRef(idn, store.store_id), video_info: { video_id: vid } };
      });
      body.product_video_specific_type = "CUSTOM_SELECTION";
      body.item_list = items;
      after.creative_mode = "MANUAL";
      after.videos = items.length;
    } else {
      if (ids.length > 20) throw new Error("Maksimum 20 akaun TikTok untuk video.");
      const chosen = ids.map((id) => byId.get(id));
      if (chosen.some((i) => !i)) throw new Error("Akaun TikTok tidak dijumpai untuk kedai ini.");
      if (chosen.some((i) => i!.product_gmv_max_available !== true)) throw new Error("Akaun TikTok yang dipilih tidak tersedia untuk Product GMV Max.");
      body.product_video_specific_type = "AUTO_SELECTION";
      if (chosen.length) body.identity_list = chosen.map((i) => identityRef(i!, store.store_id));
      else warnings.push("Tiada akaun TikTok dipilih — TikTok akan guna gambar produk sebagai iklan.");
      const aff = v?.affiliate_posts !== false;
      body.affiliate_posts_enabled = aff;
      after.creative_mode = "AUTO";
      after.identities = chosen.map((i) => i!.user_name ?? i!.display_name ?? String(i!.identity_id));
      after.affiliate_posts = aff;
    }
  }

  after.budget = budget;
  after.roas_bid = roas;
  const sp = localParts(start, ctx.tz);
  after.start = startLocal && !lateStart ? `${sp.day} ${sp.time}` : "NOW";
  if (end) { const ep = localParts(end, ctx.tz); after.end_local = `${ep.day} ${ep.time}`; } else after.end_local = "SCHEDULE_FROM_NOW";

  // Promotion days (optional): the same rules as editing them on a campaign.
  if (v?.promotion_days?.is_enabled) {
    const today = localParts(new Date(now), ctx.tz).day;
    const pdPlan = buildPromoDays(v.promotion_days, today);
    const first = pdPlan.after.custom[0]?.start;
    if (first && first < sp.day) throw new Error("Tarikh promosi mesti pada atau selepas tarikh mula kempen.");
    body.promotion_days = pdPlan.pd;
    after.promotion_days = pdPlan.after;
    warnings.push(...pdPlan.warnings);
  }

  const pauseAfter = v?.status_after === "DISABLE";
  after.status_after = pauseAfter ? "DISABLE" : "ENABLE";

  const recommend = await recommendNew(bid, adv, conn, store, type, identityForRec, spus, !!memo);
  if (recommend?.budget && budget < recommend.budget * 0.5)
    warnings.push("Bajet jauh lebih rendah daripada cadangan TikTok — kempen mungkin tidak berbelanja penuh.");
  if (recommend?.roas_bid && roas > recommend.roas_bid * 1.5)
    warnings.push("ROI target jauh lebih tinggi daripada cadangan TikTok — kempen mungkin sukar berbelanja.");
  if (pauseAfter)
    warnings.push("TikTok tiada pilihan \"dihentikan sementara\" semasa cipta: kempen dicipta dahulu, kemudian dihentikan sementara serta-merta oleh langkah kedua tugasan ini. Ia mungkin berbelanja beberapa saat.");
  else
    warnings.push(startLocal && !lateStart ? "Kempen akan mula pada masa yang dipilih dan terus berbelanja." : "Kempen akan aktif serta-merta selepas disahkan dan mula berbelanja.");
  warnings.push("Kempen baharu perlu masa untuk belajar — elak ubah ROI target dalam 3 hari pertama.");

  return { before: {}, after, warnings, path: "/campaign/gmv_max/create/", body, objectName: name, ctx, recommend, pauseAfter };
}

/**
 * Batch Create's review: every plan of one ad account and shop, planned with shared reads (PlanMemo). The products
 * of all plans are read together first (10 per request). Errors are per plan; nothing is written.
 */
export async function planCreateMany(bid: number, values: any[]): Promise<{ plan: CreatePlan | null; error: string | null }[]> {
  const memo = newPlanMemo();
  const first = values[0];
  if (first) {
    try {
      const adv = String(first.advertiser_id ?? "");
      memo.adv = adv;
      const got = await (memo.got = createContext(bid, adv));
      if (got && got.ctx.source !== "none") {
        const stores = await (memo.stores = listStores(bid, adv, got.conn, got.link));
        const store = stores.find((s) => s.store_id === String(first.store_id ?? ""));
        if (store?.usable && store.bc_id) {
          const all = [...new Set<string>(values.flatMap((v) => (Array.isArray(v?.spus) ? v.spus.map((x: unknown) => String(x)) : [])))];
          for (const [k, p] of await productsById(bid, adv, got.conn, store, all)) memo.products.set(k, p);
        }
      }
    } catch {
      // Each plan below reads (and reports) the failure itself.
    }
  }
  const out: { plan: CreatePlan | null; error: string | null }[] = [];
  for (const v of values) {
    try {
      out.push({ plan: await planCreate(bid, v, { memo }), error: null });
    } catch (e: any) {
      out.push({ plan: null, error: String(e?.message || e) });
    }
  }
  return out;
}

/** After a real create: TikTok's campaign as it now stands. sentSpus = item_group_ids sent (custom products):
 *  the read-back must hold the same number, else products_mismatch flags it (TikTok's own doc page still said 50). */
export async function verifyCreate(token: string, adv: string, data: any, sentSpus?: number): Promise<unknown> {
  const cid = data?.campaign_id ? String(data.campaign_id) : null;
  if (!cid) return { error: "Tiada campaign_id dalam jawapan TikTok." };
  try {
    const d = await ttFetch("/campaign/gmv_max/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, campaign_id: cid } });
    return {
      campaign_id: cid, campaign_name: d.campaign_name ?? null, operation_status: d.operation_status ?? null,
      budget: d.budget ?? null, roas_bid: d.roas_bid ?? null, shopping_ads_type: d.shopping_ads_type ?? null,
      roi_protection_enabled: d.roi_protection_enabled ?? null,
      ...(sentSpus ? (() => {
        const got = Array.isArray(d.item_group_ids) ? d.item_group_ids.length : null;
        return { products_sent: sentSpus, products_on_tiktok: got, ...(got != null && got !== sentSpus ? { products_mismatch: true } : {}) };
      })() : {}),
    };
  } catch (e: any) {
    // Keep the new campaign's ID even when the read-back fails (the next step of the task needs it).
    return { campaign_id: cid, error: String(e?.message || e).slice(0, 200) };
  }
}
