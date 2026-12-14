import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import {
  TikTokError, VIDEO_IDENTITY_TYPES, decryptToken, getGmvMaxIdentities, identityRef, listGmvMaxStores, ttFetch,
} from "@/lib/tiktokAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TEMPORARY, READ-only diagnostic (remove after the video-player / LIVE-cover checks).
 * Same Bearer secret as the cron. Returns response SHAPES only — field names, counts and
 * redacted URLs (host, length, seconds to expiry). Never the token, never a full media URL.
 *   kind=video&bid=&id=   /gmv_max/video/get/ (keyword = item id) for the post's ad account + shop
 *   kind=identities&bid=  /gmv_max/identity/get/ + /identity/info/ fields per linked pair
 *   kind=lives&bid=       /identity/live/get/ per TT_USER / BC_AUTH_TT identity, matched to today's LIVE ids
 */
const red = (v: unknown): unknown => {
  if (typeof v !== "string" || !/^https?:\/\//.test(v)) return v;
  try {
    const u = new URL(v);
    const exp = Number(u.searchParams.get("x-expires") || u.searchParams.get("expires") || u.searchParams.get("Expires") || 0);
    return { url: `${u.host}${u.pathname.slice(0, 18)}…`, len: v.length, expires_in_s: exp ? exp - Math.floor(Date.now() / 1000) : null };
  } catch {
    return "url?";
  }
};
const shape = (o: unknown, d = 0): unknown =>
  Array.isArray(o) ? (o.length ? [shape(o[0], d + 1), `(${o.length})`] : [])
    : o && typeof o === "object" && d < 4 ? Object.fromEntries(Object.entries(o as any).map(([k, v]) => [k, shape(v, d + 1)]))
    : red(o);

async function handle(req: Request) {
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const expected = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter((s): s is string => !!s && s.length >= 16);
  if (!given || !expected.includes(given)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const u = new URL(req.url);
  const bid = Number(u.searchParams.get("bid"));
  const kind = u.searchParams.get("kind") || "";
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return NextResponse.json({ error: "no real ads connection" }, { status: 404 });
  const token = decryptToken(conn.access_token_enc);
  const links = await db
    .prepare("SELECT advertiser_id, store_id FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND store_id <> ''")
    .all<{ advertiser_id: string; store_id: string }>(bid);
  const bcOf = new Map<string, string | null>();
  const bc = async (adv: string, store: string) => {
    const k = `${adv}|${store}`;
    if (!bcOf.has(k)) {
      const stores = await listGmvMaxStores(token, adv);
      for (const s of stores) bcOf.set(`${adv}|${s.store_id}`, s.store_authorized_bc_id ?? null);
    }
    return bcOf.get(k) ?? null;
  };
  const err = (e: any) => (e instanceof TikTokError ? `${e.message} (kod ${e.code})` : String(e?.message || e)).slice(0, 200);

  try {
    if (kind === "video") {
      const id = String(u.searchParams.get("id") || "");
      const post = await db
        .prepare(`SELECT advertiser_id, store_id, identity_id, identity_type FROM tiktok_gmv_posts WHERE brand_user_id = ? AND item_id = ? LIMIT 1`)
        .get<{ advertiser_id: string; store_id: string; identity_id: string | null; identity_type: string | null }>(bid, id);
      const pairs = post ? [{ advertiser_id: post.advertiser_id, store_id: post.store_id }] : links;
      const out: unknown[] = [];
      for (const p of pairs.slice(0, 4)) {
        const b = await bc(p.advertiser_id, p.store_id);
        const ids = await getGmvMaxIdentities(token, p.advertiser_id, p.store_id, b);
        const own = post?.identity_id ? ids.filter((i) => String(i.identity_id) === String(post.identity_id)) : [];
        const usable = (own.length ? own : ids.filter((i) => i.product_gmv_max_available && VIDEO_IDENTITY_TYPES.includes(String(i.identity_type))))
          .filter((i) => VIDEO_IDENTITY_TYPES.includes(String(i.identity_type))).slice(0, 20).map((i) => identityRef(i, p.store_id));
        for (const [label, q] of [
          ["identity", { identity_list: usable.length ? usable : undefined, need_auth_code_video: !usable.length }],
          ["auth_code", { need_auth_code_video: true }],
        ] as const) {
          const t0 = Date.now();
          const d = await ttFetch("/gmv_max/video/get/", {
            token,
            query: { advertiser_id: p.advertiser_id, store_id: p.store_id, store_authorized_bc_id: b ?? undefined, keyword: id, page: 1, page_size: 5, ...q },
          }).catch((e) => ({ error: err(e) }));
          const items = (d as any).item_list ?? [];
          out.push({ pair: `${p.advertiser_id.slice(-4)}/${p.store_id.slice(-4)}`, label, ms: Date.now() - t0, error: (d as any).error,
            found: items.filter((x: any) => String(x?.item_id) === id).length, first: items[0] ? shape(items[0]) : null });
          if (items.some((x: any) => String(x?.item_id) === id)) break;
        }
      }
      return NextResponse.json({ kind, in_posts: !!post, post_identity_type: post?.identity_type ?? null, out });
    }

    if (kind === "identities" || kind === "lives") {
      const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const ourLives = await db
        .prepare(`SELECT live_id, lower(creator_username) AS u FROM tiktok_shop_lives WHERE brand_user_id = ? AND stat_date = ?::date`)
        .all<{ live_id: string; u: string | null }>(bid, today);
      const ourIds = new Set(ourLives.map((l) => String(l.live_id)));
      const out: unknown[] = [];
      // All identities across the linked pairs, one per identity id (first pair that lists it).
      const all = new Map<string, { adv: string; i: any }>();
      const perPair: unknown[] = [];
      for (const p of links.slice(0, 8)) {
        const b = await bc(p.advertiser_id, p.store_id);
        const ids = await getGmvMaxIdentities(token, p.advertiser_id, p.store_id, b).catch(() => []);
        perPair.push({ pair: `${p.advertiser_id.slice(-4)}/${p.store_id.slice(-4)}`, identities: ids.length,
          types: [...new Set(ids.map((i) => i.identity_type))], first: kind === "identities" && ids[0] ? shape(ids[0]) : undefined });
        for (const i of ids) if (!all.has(String(i.identity_id))) all.set(String(i.identity_id), { adv: p.advertiser_id, i });
      }
      const creators = new Set(ourLives.map((l) => l.u).filter(Boolean) as string[]);
      const byUser = new Map<string, any>();
      for (const { i } of all.values()) if (i.user_name) byUser.set(String(i.user_name).toLowerCase(), i);
      const withAvatar = [...creators].filter((c) => byUser.get(c)?.profile_image);
      const livesWithAvatar = ourLives.filter((l) => l.u && byUser.get(l.u)?.profile_image).length;
      const coverage = { identities: all.size, creators_today: creators.size, creators_with_identity: [...creators].filter((c) => byUser.has(c)).length,
        creators_with_avatar: withAvatar.length, lives_today: ourLives.length, lives_with_avatar: livesWithAvatar,
        missing: [...creators].filter((c) => !byUser.get(c)?.profile_image) };
      if (kind === "identities") return NextResponse.json({ kind, today, coverage, perPair });
      // /identity/live/get/ — today's creators first, then the rest, at most 24 calls.
      const order = [...all.values()].filter(({ i }) => ["TT_USER", "BC_AUTH_TT"].includes(String(i.identity_type)))
        .sort((x, y) => Number(creators.has(String(y.i.user_name).toLowerCase())) - Number(creators.has(String(x.i.user_name).toLowerCase())));
      let calls = 0;
      for (const { adv, i } of order) {
        if (calls >= 24) break;
        calls++;
        const d = await ttFetch("/identity/live/get/", {
          token, query: { advertiser_id: adv, identity_id: i.identity_id, identity_type: i.identity_type,
            identity_authorized_bc_id: i.identity_type === "BC_AUTH_TT" ? i.identity_authorized_bc_id : undefined, cursor: 0 },
        }).catch((e) => ({ error: err(e) }));
        const list: any[] = (d as any).live_list ?? (d as any).list ?? (d as any).live_videos ?? (d as any).lives ?? [];
        const idsOf = (x: any) => [x?.room_id, x?.live_id, x?.item_id, x?.id].filter(Boolean).map(String);
        out.push({ type: i.identity_type, user: i.user_name ?? null, today_creator: creators.has(String(i.user_name).toLowerCase()),
          error: (d as any).error, keys: Object.keys(d as any), n: list.length,
          match_today: list.filter((x) => idsOf(x).some((v) => ourIds.has(v))).length, first: list[0] ? shape(list[0]) : null });
      }
      return NextResponse.json({ kind, today, coverage, out });
    }
    if (kind === "report") {
      // GMV Max LIVE report at room level: is tt_account_profile_image_url (or any image) returned?
      const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const camps = await db
        .prepare(`SELECT advertiser_id, store_id, campaign_id, COUNT(*)::int AS n FROM tiktok_live_rooms
                   WHERE brand_user_id = ? AND NOT demo AND store_id IS NOT NULL AND launched_at >= ?::date
                   GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 4`)
        .all<{ advertiser_id: string; store_id: string; campaign_id: string; n: number }>(bid, today);
      const creators = new Set((await db
        .prepare(`SELECT DISTINCT lower(creator_username) AS u FROM tiktok_shop_lives WHERE brand_user_id = ? AND stat_date = ?::date`)
        .all<{ u: string | null }>(bid, today)).map((r) => r.u).filter(Boolean) as string[]);
      const out: unknown[] = [];
      const seenAcc = new Map<string, boolean>();
      for (const c of camps) {
        for (const [label, dims, mets] of [
          ["room", ["room_id"], ["live_name", "tt_account_name", "tt_account_profile_image_url", "tt_account_authorization_type", "identity_id"]],
          ["room_img_only", ["room_id"], ["tt_account_profile_image_url"]],
        ] as const) {
          const d = await ttFetch("/gmv_max/report/get/", {
            token, query: { advertiser_id: c.advertiser_id, store_ids: [c.store_id], start_date: today, end_date: today,
              dimensions: dims, metrics: mets, filtering: { campaign_ids: [c.campaign_id] }, page: 1, page_size: 50 },
          }).catch((e) => ({ error: err(e) }));
          const list: any[] = (d as any).list ?? [];
          for (const r of list) {
            const acc = String(r.metrics?.tt_account_name ?? "").toLowerCase();
            if (acc) seenAcc.set(acc, seenAcc.get(acc) || !!r.metrics?.tt_account_profile_image_url);
          }
          out.push({ camp: c.campaign_id.slice(-4), rooms_today: c.n, label, error: (d as any).error, n: list.length,
            with_img: list.filter((r) => r.metrics?.tt_account_profile_image_url).length, first: list[0] ? shape(list[0]) : null });
          if (!(d as any).error) break;
        }
      }
      const hit = [...creators].filter((u) => seenAcc.get(u));
      return NextResponse.json({ kind, today, camps: camps.length, creators_today: creators.size, creators_with_report_img: hit.length,
        report_accounts: [...seenAcc.entries()].map(([a, i]) => `${a}:${i ? "img" : "none"}`), out });
    }
    return NextResponse.json({ error: "kind?" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: err(e) }, { status: 500 });
  }
}

export const GET = handle;
