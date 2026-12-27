import db from "@/lib/db";
import { ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { createContext, listStores, productPage, videoIdentityBatches, type ProductOpt, type StoreOpt } from "@/lib/adsCreate";

/**
 * "Post Khas" — shop-level customized posts for GMV Max. They replace the campaign-level customized posts TikTok
 * removes on 15 Jan 2027 (we never used those). A video from the shop's TikTok accounts (or a video code) gets a
 * customized product link at SHOP level; TikTok then adds it by itself to every ACTIVE Product GMV Max campaign that
 * picks videos automatically and includes that product — so a post can start spending as soon as it is created.
 *
 *   list      GET  /gmv_max/creation/custom_anchor_video_list/get/  creative_source CUSTOMIZED, no campaign_id = shop level;
 *                  identity_list (≤20) and/or need_auth_code_video, else TikTok answers an empty list; page_size ≤50.
 *                  Every read goes over ALL the shop's identities in fixed batches of 20 (acrossBatches): identity/get
 *                  answers in a different order each call, so one batch was a different subset on every reload.
 *   eligible  GET  /gmv_max/video/get/  custom_posts_eligible true (the videos a post may be built from)
 *   create    POST /gmv_max/creation/custom_anchor_video_list/create/  ≤200 × {identity_info, item_id, spu_id_list[1]}
 *   delete    POST /gmv_max/creation/custom_anchor_video_list/delete/  ≤200 × {item_id, spu_id_list}
 *
 * Writes go through lib/adsWrite.ts (keys gmv_max:custom_post:create / gmv_max:custom_post:delete). Every read is a
 * person opening the page. Demo brands get sample shapes and never reach TikTok.
 */

type Conn = { demo: boolean; token: string | null };
export type CustomPost = {
  item_id: string; text: string | null; cover: string | null; user_name: string | null; spus: string[];
  /** Eligible videos only: TikTok's identity_info for the post (needed to create it; never sent to the browser). */
  identity?: Record<string, string> | null;
  gmv: number | null; views: number | null; post_time: string | null;
};
export type PostsCtx = {
  source: "tiktok" | "demo" | "none"; note: string | null; currency: string; advertiser_name: string;
  store: StoreOpt | null; conn: Conn;
};

/** At most this many posts per create / delete submit (TikTok allows 200; we keep a submit reviewable). */
export const POSTS_PER_SUBMIT = 20;
const ID_RX = /^(\d{10,25}|DEMO-[A-Z0-9-]+)$/;
const SPU_RX = /^[\w-]{3,40}$/;
const tt = <T,>(bid: number, fn: () => Promise<T>) => withTtContext(bid, "ui", 25_000, fn);
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** The account + its GMV Max shop (the one matched in Sambungan). store null = no usable shop. */
export async function postsContext(bid: number, adv: string): Promise<PostsCtx | null> {
  const got = await createContext(bid, adv);
  if (!got) return null;
  const { ctx, conn, link } = got;
  const base = { source: ctx.source, note: ctx.note, currency: ctx.currency, advertiser_name: ctx.advertiser_name, conn };
  if (ctx.source === "none") return { ...base, store: null };
  const stores = await listStores(bid, adv, conn, link);
  const store = stores.find((s) => s.store_id === link.store_id && s.bc_id) ?? stores.find((s) => s.usable) ?? null;
  return { ...base, store };
}

const toPost = (p: any, withIdentity: boolean): CustomPost => {
  const m = p.metrics ?? p;
  const idn = p.identity_info && typeof p.identity_info === "object" ? p.identity_info : null;
  return {
    item_id: String(p.item_id), text: p.text ? String(p.text).slice(0, 200) : null,
    cover: httpsOrNull(p.video_info?.video_cover_url ?? p.video_cover_url),
    user_name: idn?.user_name ? String(idn.user_name) : idn?.display_name ? String(idn.display_name) : null,
    spus: Array.isArray(p.spu_id_list) ? p.spu_id_list.map(String) : [],
    identity: withIdentity && idn ? identityInfo(idn) : undefined,
    gmv: num(m.gmv ?? m.gross_revenue), views: num(m.video_views ?? m.views), post_time: p.post_time ? String(p.post_time) : null,
  };
};

/** TikTok's identity_info for create: only the documented keys. */
function identityInfo(i: any): Record<string, string> {
  const out: Record<string, string> = { identity_id: String(i.identity_id), identity_type: String(i.identity_type) };
  for (const k of ["identity_authorized_bc_id", "identity_authorized_shop_id", "store_id"]) if (i[k]) out[k] = String(i[k]);
  return out;
}

/* ── Demo ───────────────────────────────────────────────────────── */

/**
 * Video identities seen in TikTok's eligible lists, kept server-side for 2 hours ("<adv>:cpost_ids", key item:spu).
 * TikTok's eligible list for a product can run to 100 pages in an order that changes between calls, and its exact
 * post-ID search misses some posts, so a re-read at Sahkan cannot be relied on. The values only ever come from
 * TikTok's own response — never from the browser.
 */
const idsKey = (adv: string) => `${adv}:cpost_ids`;
const IDS_TTL_MIN = 120;
const IDS_MAX = 1500;
async function recalledIdentities(bid: number, adv: string): Promise<Record<string, Record<string, string>>> {
  const row = await db
    .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - make_interval(mins => ?)`)
    .get<{ data: any }>(bid, idsKey(adv), IDS_TTL_MIN)
    .catch(() => null);
  const v = row?.data ? (typeof row.data === "string" ? JSON.parse(row.data) : row.data) : null;
  return v?.ids && typeof v.ids === "object" ? v.ids : {};
}
async function rememberIdentities(bid: number, adv: string, spu: string, videos: CustomPost[]): Promise<void> {
  const fresh = videos.filter((v) => v.identity);
  if (!fresh.length) return;
  const ids = await recalledIdentities(bid, adv);
  for (const v of fresh) { delete ids[`${v.item_id}:${spu}`]; ids[`${v.item_id}:${spu}`] = v.identity!; }
  const keys = Object.keys(ids);
  const keep = keys.length > IDS_MAX ? Object.fromEntries(keys.slice(-IDS_MAX).map((k) => [k, ids[k]])) : ids;
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, idsKey(adv), JSON.stringify({ ids: keep }))
    .catch(() => null);
}

/** Demo brands: rehearsed posts are kept in ads_account_cache under "<adv>:demo_custom_posts" (sample data only). */
const demoKey = (adv: string) => `${adv}:demo_custom_posts`;
async function demoPosts(bid: number, adv: string): Promise<{ posts: CustomPost[]; eligible: CustomPost[] }> {
  const row = await db
    .prepare("SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?")
    .get<{ data: any }>(bid, demoKey(adv))
    .catch(() => null);
  const v = row?.data ? (typeof row.data === "string" ? JSON.parse(row.data) : row.data) : null;
  const made: CustomPost[] = Array.isArray(v?.posts) ? v.posts : [];
  const idn = { identity_id: "DEMO-ID-0", identity_type: "TTS_TT", store_id: "DEMO-STORE-001" };
  const eligible: CustomPost[] = Array.from({ length: 6 }, (_, i) => ({
    item_id: `DEMO-POST-${9100 + i}`, text: `Video ulasan produk #${i + 1} (Sample)`, cover: null, user_name: "demo.official", spus: [],
    identity: idn, gmv: null, views: 1200 * (6 - i), post_time: null,
  }));
  return { posts: made, eligible };
}

/* ── Reads ──────────────────────────────────────────────────────── */

const postTime = (p: any) => {
  const v = p?.post_time;
  if (v == null || v === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n * (n < 1e12 ? 1000 : 1) : Date.parse(String(v)) || 0;
};

/**
 * One page of a TikTok video read over every identity batch (fixed order; AUTH_CODE posts with the first batch),
 * merged by post + products and sorted newest first. A batch TikTok refuses is skipped; all refused → TikTok's error.
 * total = the batches' totals added up (an identity's posts belong to that identity only); total_page = the largest.
 */
async function acrossBatches(
  bid: number, adv: string, c: PostsCtx,
  read: (ids: Record<string, string>[] | undefined, authCode: boolean) => Promise<any>,
  pick: (d: any) => any[],
): Promise<{ items: any[]; total_page: number; total: number | null }> {
  const batches = await videoIdentityBatches(bid, adv, c.conn, c.store!);
  if (!batches.length) batches.push([]);
  const items = new Map<string, any>();
  let totalPage = 0;
  let total: number | null = null;
  let ok = 0;
  let refused: unknown = null;
  await tt(bid, async () => {
    for (let b = 0; b < batches.length; b++) {
      try {
        const d = await read(batches[b].length ? batches[b] : undefined, b === 0);
        for (const it of pick(d)) {
          if (!it?.item_id) continue;
          const k = `${it.item_id}:${Array.isArray(it.spu_id_list) ? it.spu_id_list.map(String).sort().join(",") : ""}`;
          if (!items.has(k)) items.set(k, it);
        }
        totalPage = Math.max(totalPage, Number(d?.page_info?.total_page ?? 1));
        if (d?.page_info?.total_number != null) total = (total ?? 0) + Number(d.page_info.total_number);
        ok++;
      } catch (e) {
        refused ??= e;
      }
    }
  });
  if (!ok && refused) throw refused;
  return { items: [...items.values()].sort((a, b) => postTime(b) - postTime(a)), total_page: totalPage, total };
}

/** The shop-level customized posts made from this ad account (newest first, one TikTok page of ≤50). */
export async function listCustomPosts(bid: number, adv: string, c: PostsCtx, opts: { keyword?: string; page?: number } = {}):
  Promise<{ posts: CustomPost[]; page: number; total_page: number; total: number | null }> {
  if (c.conn.demo) {
    const { posts } = await demoPosts(bid, adv);
    return { posts, page: 1, total_page: 1, total: posts.length };
  }
  if (!c.conn.token || !c.store?.bc_id) return { posts: [], page: 1, total_page: 0, total: 0 };
  const page = Math.max(1, Math.min(200, Math.floor(Number(opts.page) || 1)));
  // A POST despite its name: TikTok answers GET with HTTP 405 (seen on QASTCADE, 27 Dec 2026).
  const r = await acrossBatches(bid, adv, c, (ids, authCode) => ttFetch("/gmv_max/creation/custom_anchor_video_list/get/", {
    token: c.conn.token!, bigIntSafe: true, method: "POST",
    body: {
      advertiser_id: adv, store_id: c.store!.store_id, store_authorized_bc_id: c.store!.bc_id, creative_source: "CUSTOMIZED",
      identity_list: ids, need_auth_code_video: authCode,
      keyword: opts.keyword?.trim() || undefined, sort_field: "POST_TIME", sort_type: "DESC", page, page_size: 50,
    },
  }), (d) => d?.custom_anchor_video_list ?? d?.item_list ?? d?.video_list ?? d?.list ?? []);
  return { posts: r.items.map((p) => toPost(p, false)), page, total_page: r.total_page, total: r.total };
}

/**
 * Videos a customized post may be built from, for ONE product (identity kept server-side).
 * TikTok: custom_posts_eligible=true needs exactly one SPU in spu_id_list and NO sort_field (newest post first).
 */
export async function listEligible(bid: number, adv: string, c: PostsCtx, opts: { spu: string; keyword?: string; page?: number }):
  Promise<{ videos: CustomPost[]; page: number; total_page: number }> {
  if (!SPU_RX.test(String(opts.spu ?? ""))) throw new Error("Pilih produk dahulu.");
  if (c.conn.demo) return { videos: (await demoPosts(bid, adv)).eligible, page: 1, total_page: 1 };
  if (!c.conn.token || !c.store?.bc_id) return { videos: [], page: 1, total_page: 0 };
  const page = Math.max(1, Math.min(200, Math.floor(Number(opts.page) || 1)));
  const r = await acrossBatches(bid, adv, c, (ids, authCode) => ttFetch("/gmv_max/video/get/", {
    token: c.conn.token!, bigIntSafe: true,
    query: {
      advertiser_id: adv, store_id: c.store!.store_id, store_authorized_bc_id: c.store!.bc_id, need_auth_code_video: authCode,
      identity_list: ids, custom_posts_eligible: true, spu_id_list: [opts.spu],
      keyword: opts.keyword?.trim() || undefined, sort_type: "DESC", page, page_size: 50,
    },
  }), (d) => d?.item_list ?? []);
  const videos: CustomPost[] = r.items.map((p: any) => toPost(p, true));
  await rememberIdentities(bid, adv, opts.spu, videos);
  return { videos, page, total_page: r.total_page };
}

/** One page of the shop's products for the product picker (NOT_AVAILABLE ones are shown but cannot be linked). */
export async function postProducts(bid: number, adv: string, c: PostsCtx, opts: { keyword?: string; page?: number } = {}) {
  if (!c.store) return { products: [] as ProductOpt[], page: 1, total_page: 0, total: 0 };
  return productPage(bid, adv, c.conn, c.store, { page: opts.page, keyword: opts.keyword });
}

/* ── Plans ──────────────────────────────────────────────────────── */

export type PostsPlan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  path: string; body: Record<string, unknown>; objectName: string; items: { item_id: string; spu: string }[];
};

function readItems(raw: unknown): { item_id: string; spu: string }[] {
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length) throw new Error("Pilih sekurang-kurangnya satu video.");
  if (list.length > POSTS_PER_SUBMIT) throw new Error("Maksimum 20 post dalam satu hantaran."); // = POSTS_PER_SUBMIT
  const out = list.map((x: any) => ({ item_id: String(x?.item_id ?? ""), spu: String(x?.spu ?? "") }));
  for (const x of out) {
    if (!ID_RX.test(x.item_id)) throw new Error("Video tidak sah.");
    if (!SPU_RX.test(x.spu)) throw new Error("Pilih satu produk untuk setiap video.");
  }
  const seen = new Set<string>();
  for (const x of out) {
    const k = `${x.item_id}:${x.spu}`;
    if (seen.has(k)) throw new Error("Video dan produk yang sama dipilih dua kali.");
    seen.add(k);
  }
  return out;
}

/** Create: each picked video must still be eligible (TikTok's identity_info is re-read here, never taken from the browser). */
export async function planCreatePosts(bid: number, adv: string, c: PostsCtx, raw: unknown): Promise<PostsPlan> {
  if (!c.store || (!c.conn.demo && !c.store.bc_id)) throw new Error("Tiada kedai GMV Max yang layak untuk akaun iklan ini.");
  const items = readItems(raw);
  // Eligibility is per product (TikTok). The identity comes from TikTok's own eligible list: the one this person's
  // page just read (kept server-side, 2 h), else a fresh read of the product's first page / an exact post-ID search.
  const idOf = new Map<string, CustomPost>();
  const spuList = [...new Set(items.map((x) => x.spu))];
  if (spuList.length > 5) throw new Error("Maksimum 5 produk dalam satu hantaran.");
  const recalled = c.conn.demo ? {} : await recalledIdentities(bid, adv);
  for (const x of items) {
    const idn = recalled[`${x.item_id}:${x.spu}`];
    if (idn?.identity_id && idn?.identity_type)
      idOf.set(`${x.item_id}:${x.spu}`, { item_id: x.item_id, text: null, cover: null, user_name: null, spus: [], identity: idn, gmv: null, views: null, post_time: null });
  }
  for (const spu of spuList) {
    if (!c.conn.demo && items.every((x) => x.spu !== spu || idOf.has(`${x.item_id}:${spu}`))) continue;
    const pool = await listEligible(bid, adv, c, { spu, page: 1 });
    for (const v of pool.videos) idOf.set(`${v.item_id}:${spu}`, v);
  }
  // Picked from a later page or a search: look each missing one up by its exact post ID.
  for (const x of items) {
    if (idOf.has(`${x.item_id}:${x.spu}`) || c.conn.demo) continue;
    const hit = await listEligible(bid, adv, c, { spu: x.spu, keyword: x.item_id });
    for (const v of hit.videos) idOf.set(`${v.item_id}:${x.spu}`, v);
  }
  const vid = (x: { item_id: string; spu: string }) => idOf.get(`${x.item_id}:${x.spu}`);
  const missing = items.filter((x) => !vid(x)?.identity);
  if (missing.length) throw new Error("Sebahagian video tidak lagi layak untuk post khas — muat semula senarai video.");
  // Product check: available in the shop (a product already in a campaign is fine — that is the point).
  const spus = [...new Set(items.map((x) => x.spu))];
  const prods = new Map<string, ProductOpt>();
  for (const spu of spus) {
    const pg = await postProducts(bid, adv, c, { keyword: spu });
    for (const p of pg.products) prods.set(p.spu, p);
  }
  const bad = spus.filter((s) => !c.conn.demo && prods.get(s)?.reason === "NOT_AVAILABLE");
  if (bad.length) throw new Error("Produk yang dipilih tidak tersedia di kedai (NOT_AVAILABLE).");
  const name = (spu: string) => prods.get(spu)?.title ?? spu;
  const warnings = [
    "Post khas dicipta di peringkat kedai. Jika produknya ada dalam kempen Product GMV Max yang AKTIF (pilihan video automatik), TikTok terus menambah video itu ke kempen tersebut dan ia boleh mula berbelanja.",
    "Post khas tidak mengubah video asal di TikTok — ia hanya menambah pautan produk untuk iklan.",
  ];
  const list = items.map((x) => ({ identity_info: vid(x)!.identity!, item_id: x.item_id, spu_id_list: [x.spu] }));
  return {
    before: {}, after: { posts: items.length, products: spus.map(name) }, warnings,
    path: "/gmv_max/creation/custom_anchor_video_list/create/",
    body: { advertiser_id: adv, store_id: c.store.store_id, store_authorized_bc_id: c.store.bc_id ?? "DEMO-BC-1", custom_anchor_video_list: list },
    objectName: items.length === 1 ? (vid(items[0])?.text ?? items[0].item_id) : `${items.length} post khas`, items,
  };
}

/** Delete: unlink the product from the video (the shop-level post goes; the TikTok video itself stays). */
export async function planDeletePosts(bid: number, adv: string, c: PostsCtx, raw: unknown): Promise<PostsPlan> {
  if (!c.store || (!c.conn.demo && !c.store.bc_id)) throw new Error("Tiada kedai GMV Max yang layak untuk akaun iklan ini.");
  const items = readItems(raw);
  return {
    before: { posts: items.length }, after: { posts: 0 },
    warnings: [
      "Post khas akan dibuang dari kedai dan dari semua kempen yang menggunakannya. Video asal di TikTok tidak dipadam.",
    ],
    path: "/gmv_max/creation/custom_anchor_video_list/delete/",
    body: {
      advertiser_id: adv, store_id: c.store.store_id, store_authorized_bc_id: c.store.bc_id ?? "DEMO-BC-1",
      custom_anchor_video_list: items.map((x) => ({ item_id: x.item_id, spu_id_list: [x.spu] })),
    },
    objectName: items.length === 1 ? items[0].item_id : `${items.length} post khas`, items,
  };
}

/** Live only: re-read the shop-level list for each item (present after create, gone after delete). */
export async function verifyPosts(bid: number, adv: string, c: PostsCtx, items: { item_id: string; spu: string }[]): Promise<unknown> {
  const found: Record<string, boolean> = {};
  for (const x of items.slice(0, 5)) {
    const r = await listCustomPosts(bid, adv, c, { keyword: x.item_id }).catch(() => null);
    found[x.item_id] = !!r?.posts.some((p) => p.item_id === x.item_id && (!p.spus.length || p.spus.includes(x.spu)));
  }
  return { found, checked: Object.keys(found).length, of: items.length };
}

/** Demo: remember the rehearsed posts so the list shows them (sample data only). */
export async function demoApply(bid: number, adv: string, op: "create" | "delete", plan: PostsPlan): Promise<void> {
  const { posts, eligible } = await demoPosts(bid, adv);
  let next = posts;
  if (op === "create") {
    const add = plan.items.map((x) => {
      const v = eligible.find((e) => e.item_id === x.item_id);
      return { item_id: x.item_id, text: v?.text ?? x.item_id, cover: null, user_name: v?.user_name ?? null, spus: [x.spu], gmv: null, views: v?.views ?? null, post_time: null };
    });
    next = [...add, ...posts.filter((p) => !add.some((a) => a.item_id === p.item_id))].slice(0, 50);
  } else next = posts.filter((p) => !plan.items.some((x) => x.item_id === p.item_id));
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, demoKey(adv), JSON.stringify({ posts: next }))
    .catch(() => null);
}
