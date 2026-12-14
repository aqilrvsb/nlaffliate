import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import {
  VIDEO_IDENTITY_TYPES, decryptToken, getGmvMaxIdentities, identityRef, listGmvMaxStores, ttFetch, type GmvIdentity,
} from "@/lib/tiktokAds";
import { saveCover } from "@/lib/videoCovers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

/**
 * GET ?id=<TikTok post id> — a playable preview of one of the brand's videos, from TikTok's
 * official Business API: /gmv_max/video/get/ (keyword = item id, exact match) returns
 * video_info.preview_url (MP4) + video_cover_url for posts that are authorized for GMV Max
 * (our post list, or — e.g. affiliate videos — any post a GMV Max product campaign has run).
 *
 * Read fresh when a player opens (the URLs expire); only the URLs are passed on — the file is
 * never downloaded or stored. Answers { ok: false } (the player then shows "Main di TikTok")
 * when the video is not a GMV Max post of this brand, the brand has no real ads connection,
 * or TikTok does not return a preview. Store / identity lookups are cached per instance.
 */
type Preview = { ok: true; url: string; cover: string | null; width: number | null; height: number | null; duration: number | null };
type Miss = { ok: false; reason: "not_gmv" | "no_ads" | "no_preview" | "error" };

const HOUR = 3600_000;
const g = globalThis as unknown as { _vp?: Map<string, { at: number; ttl: number; v: Promise<unknown> }> };
const cache = (g._vp ??= new Map());
function cached<T>(key: string, ttl: number, f: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.v as Promise<T>;
  if (cache.size > 2000) for (const [k, e] of cache) if (Date.now() - e.at >= e.ttl) cache.delete(k);
  const v = f();
  cache.set(key, { at: Date.now(), ttl, v });
  v.catch(() => { if (cache.get(key)?.v === v) cache.delete(key); });
  return v;
}

const num = (x: unknown) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : null);
const isUrl = (x: unknown): x is string => typeof x === "string" && /^https:\/\//.test(x);

async function preview(bid: number, id: string): Promise<Preview | Miss> {
  const post = await db
    .prepare(
      `SELECT advertiser_id, store_id, identity_id, identity_type FROM tiktok_gmv_posts
        WHERE brand_user_id = ? AND item_id = ? AND NOT demo ORDER BY last_seen DESC NULLS LAST LIMIT 1`
    )
    .get<{ advertiser_id: string; store_id: string; identity_id: string | null; identity_type: string | null }>(bid, id);
  // Not in our GMV Max post list (e.g. an affiliate's video): if a GMV Max product campaign has
  // run it, its creative row tells us the ad account + shop to ask.
  const src = post ?? (await db
    .prepare(
      `SELECT advertiser_id, store_id, item_group_id FROM tiktok_gmv_creative_daily
        WHERE brand_user_id = ? AND item_id = ? AND NOT demo ORDER BY stat_date DESC LIMIT 1`
    )
    .get<{ advertiser_id: string; store_id: string; item_group_id?: string | null }>(bid, id));
  if (!src) return { ok: false, reason: "not_gmv" };
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return { ok: false, reason: "no_ads" };
  const token = decryptToken(conn.access_token_enc);
  const adv = src.advertiser_id, store = src.store_id;

  const stores = await cached(`st|${bid}|${adv}`, HOUR, () => listGmvMaxStores(token, adv));
  const bc = stores.find((s) => s.store_id === store)?.store_authorized_bc_id ?? null;
  const ids = () => cached(`id|${bid}|${adv}|${store}`, HOUR, () => getGmvMaxIdentities(token, adv, store, bc));
  // identity_list needs the identity as identity/get returns it (BC id, shop id…); AUTH_CODE posts
  // are only reachable with need_auth_code_video. A video known only from a creative row: ask
  // with every video identity of the shop (max 20) plus AUTH_CODE posts.
  let list: GmvIdentity[] = [];
  if (post?.identity_id && VIDEO_IDENTITY_TYPES.includes(String(post.identity_type))) {
    const one = (await ids()).find((i) => String(i.identity_id) === String(post.identity_id));
    if (one) list = [one];
  } else if (!post) {
    list = (await ids()).filter((i) => VIDEO_IDENTITY_TYPES.includes(String(i.identity_type))).slice(0, 20);
  }
  const d = await ttFetch("/gmv_max/video/get/", {
    token,
    query: {
      advertiser_id: adv, store_id: store, store_authorized_bc_id: bc ?? undefined, keyword: id, page: 1, page_size: 5,
      ...(list.length ? { identity_list: list.map((i) => identityRef(i, store)) } : {}),
      ...(!list.length || !post ? { need_auth_code_video: true } : {}),
    },
  });
  let item = ((d?.item_list ?? []) as any[]).find((x) => String(x?.item_id) === id);
  // EXPERIMENT (temporary): the product's customized-post-eligible videos may include affiliates'.
  const spu = !post && (src as { item_group_id?: string | null }).item_group_id;
  if (!item && spu) {
    const d2 = await ttFetch("/gmv_max/video/get/", {
      token,
      query: {
        advertiser_id: adv, store_id: store, store_authorized_bc_id: bc ?? undefined, keyword: id, page: 1, page_size: 5,
        spu_id_list: [String(spu)], custom_posts_eligible: true, need_auth_code_video: true,
        ...(list.length ? { identity_list: list.map((i) => identityRef(i, store)) } : {}),
      },
    }).catch(() => null);
    item = ((d2?.item_list ?? []) as any[]).find((x) => String(x?.item_id) === id);
    if (!item) return { ok: false, reason: d2 ? "no_preview" : "error" };
  }
  const vi = item?.video_info;
  if (!isUrl(vi?.preview_url)) return { ok: false, reason: "no_preview" };
  const cover = isUrl(vi.video_cover_url) ? vi.video_cover_url : null;
  // Keep a copy of the cover (once per video) so galleries show the thumbnail without asking
  // TikTok again; waits at most 3 s so the player never stalls on it.
  if (cover) await Promise.race([saveCover(id, cover), new Promise((r) => setTimeout(r, 3000))]);
  return {
    ok: true, url: vi.preview_url, cover,
    width: num(vi.width), height: num(vi.height), duration: num(vi.duration),
  };
}

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^\d{10,25}$/.test(id)) return NextResponse.json({ error: t("ID video tidak sah.") }, { status: 400 });
  const bid = ctx.brandUserId;
  let out: Preview | Miss;
  try {
    // Re-opened within a few minutes → the same (still valid) URLs, no second TikTok call.
    out = await cached(`pv|${bid}|${id}`, 5 * 60_000, () => preview(bid, id));
  } catch {
    out = { ok: false, reason: "error" }; // TikTok error text / URLs are never passed to the browser
  }
  return NextResponse.json(out, { headers: { "cache-control": "private, no-store" } });
}
