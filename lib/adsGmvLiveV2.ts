import db from "@/lib/db";
import { decryptToken, TikTokError, ttFetchMeta } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * GMV Max → Butiran kempen LIVE: two reads that only the v2.0 GMV Max report gives (tested on QASTCADE, 28 Dec 2026):
 *   - ITEM  (dimensions campaign_id + item_id, filter campaign_id): the short videos TikTok uses to bring viewers
 *     into the LIVE — spend, impressions, clicks into the LIVE, 2s / 6s views, GMV. v1.3 has no LIVE creative rows.
 *   - SESSION (dimensions session_id + room_id, filter campaign_id + room_id): each LIVE's spend split by optimisation
 *     mode (bid_type CUSTOM = Target ROI, NO_BID = Max Delivery, BOOST = Viewer Boost, CREATIVE_NO_BID = Creative Boost).
 *     Without a bid_type filter TikTok leaves the boosts out (HARIKA, 29 Dec 2026), so they are asked for separately.
 * READ only, last 7 days (MYT), cached 30 min per campaign. Demo campaigns never reach TikTok.
 */

export type LiveVideo = {
  item_id: string; title: string | null; account: string | null; cost: number; gmv: number;
  impressions: number; clicks: number; view2s: number; view6s: number;
};
export type LiveMode = { bid_type: string; cost: number; gmv: number; orders: number; lives: number };
export type LiveV2 = {
  from: string; to: string; campaign_cost: number; videos: LiveVideo[]; video_count: number;
  video_cost: number; video_gmv: number; modes: LiveMode[]; modes_error: string | null; demo: boolean; fetched: string;
};

const MYT = 8 * 3600_000;
const day = (n: number) => new Date(Date.now() + MYT - n * 86400_000).toISOString().slice(0, 10);
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const s = (v: unknown) => { const x = v == null ? "" : String(v).trim(); return x && x !== "0" && x !== "-" ? x.slice(0, 200) : null; };
const CACHE_MIN = 30;

export class LiveV2Error extends Error {}

async function report(token: string, adv: string, store: string, q: Record<string, unknown>, maxPages: number) {
  const rows: any[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await ttFetchMeta("/v2.0/gmv_max/report/get/", {
      token, bigIntSafe: true, timeoutMs: 25_000,
      query: { advertiser_id: adv, store_ids: [store], start_date: day(6), end_date: day(0), page, page_size: 200, ...q },
    });
    const list = Array.isArray(r.data?.list) ? r.data.list : [];
    rows.push(...list);
    const total = n(r.data?.page_info?.total_page);
    if (!list.length || page >= total) break;
  }
  return rows;
}

export async function liveV2(bid: number, adv: string, cid: string, fresh: boolean): Promise<LiveV2> {
  if (!/^\d{5,25}$/.test(adv) && !/^DEMO-\d+$/.test(adv)) throw new LiveV2Error("Permintaan tidak sah.");
  if (!/^[\w-]{3,40}$/.test(cid)) throw new LiveV2Error("Permintaan tidak sah.");
  const camp = await db
    .prepare(
      `SELECT bool_or(demo) AS demo, COALESCE(SUM(cost) FILTER (WHERE stat_date >= ?::date), 0)::float8 AS cost
         FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND promotion_type = 'LIVE'`
    )
    .get<{ demo: boolean | null; cost: number }>(day(6), bid, adv, cid);
  if (camp?.demo == null) throw new LiveV2Error("Kempen tidak dijumpai dalam akaun iklan brand ini.");
  if (camp.demo) return demo(camp.cost);

  const key = `${adv}:livev2:${cid}`;
  if (!fresh) {
    const hit = await db
      .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - interval '${CACHE_MIN} minutes'`)
      .get<{ data: LiveV2 }>(bid, key);
    if (hit?.data?.videos) return hit.data;
  }
  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  const link = await db
    .prepare("SELECT store_id FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND store_id <> '' LIMIT 1")
    .get<{ store_id: string }>(bid, adv);
  if (!conn?.access_token_enc) throw new LiveV2Error("Sambung TikTok Ads dahulu di tab Sambungan.");
  if (!link) throw new LiveV2Error("Akaun iklan ini belum dipautkan kepada kedai.");
  const rooms = (await db
    .prepare(
      `SELECT room_id FROM tiktok_live_rooms WHERE brand_user_id = ? AND NOT demo AND campaign_id = ? AND launched_at >= now() - interval '7 days'
        ORDER BY launched_at DESC LIMIT 100`
    )
    .all<{ room_id: string }>(bid, cid)).map((r) => r.room_id).filter((r) => /^\d{5,30}$/.test(r));
  const token = decryptToken(conn.access_token_enc);
  const camp7 = [{ field_name: "campaign_id", filter_type: "IN", filter_values: [cid] }];

  const out = await withTtContext(bid, "ui", 50_000, async () => {
    const items = await report(token, adv, link.store_id, {
      report_type: "ITEM", dimensions: ["campaign_id", "item_id"], filtering: camp7,
      metrics: ["title", "tt_account_name", "cost", "gross_revenue", "ads_video_impressions", "ads_video_clicks", "ad_video_view_2s", "ad_video_view_6s"],
    }, 3);
    let modes: LiveMode[] = [];
    let modesError: string | null = null;
    if (rooms.length) {
      try {
        const ses: any[] = [], seen = new Set<string>();
        for (let i = 0; i < rooms.length; i += 50) {
          for (const types of [null, ["BOOST", "CREATIVE_NO_BID", "NO_BID"]]) {
            const part = await report(token, adv, link.store_id, {
              report_type: "SESSION", dimensions: ["session_id", "room_id"],
              filtering: [
                ...camp7, { field_name: "room_id", filter_type: "IN", filter_values: rooms.slice(i, i + 50) },
                ...(types ? [{ field_name: "bid_type", filter_type: "IN", filter_values: types }] : []),
              ],
              metrics: ["bid_type", "cost", "gross_revenue", "orders"],
            }, 2);
            for (const r of part) {
              const k = `${r?.dimensions?.session_id}|${r?.dimensions?.room_id}|${r?.metrics?.bid_type}`;
              if (!seen.has(k)) { seen.add(k); ses.push(r); }
            }
          }
        }
        const by = new Map<string, LiveMode & { roomSet: Set<string> }>();
        for (const r of ses) {
          const m = r?.metrics ?? {};
          const bt = String(m.bid_type || "UNKNOWN").toUpperCase().slice(0, 30);
          const x = by.get(bt) ?? { bid_type: bt, cost: 0, gmv: 0, orders: 0, lives: 0, roomSet: new Set<string>() };
          x.cost += n(m.cost); x.gmv += n(m.gross_revenue); x.orders += n(m.orders);
          if (r?.dimensions?.room_id) x.roomSet.add(String(r.dimensions.room_id));
          by.set(bt, x);
        }
        modes = [...by.values()].map(({ roomSet, ...m }) => ({ ...m, lives: roomSet.size })).filter((m) => m.cost > 0 || m.gmv > 0).sort((a, b) => b.cost - a.cost);
      } catch (e: any) {
        console.error("[livev2 session]", e instanceof TikTokError ? e.code : "", String(e?.message || e).slice(0, 160));
        modesError = "Pecahan mod tidak dapat dibaca sekarang.";
      }
    }
    return { items, modes, modesError };
  });

  const videos: LiveVideo[] = out.items
    .map((r: any) => {
      const m = r?.metrics ?? {};
      return {
        item_id: String(r?.dimensions?.item_id ?? ""), title: s(m.title), account: s(m.tt_account_name), cost: n(m.cost), gmv: n(m.gross_revenue),
        impressions: n(m.ads_video_impressions), clicks: n(m.ads_video_clicks), view2s: n(m.ad_video_view_2s), view6s: n(m.ad_video_view_6s),
      };
    })
    .filter((v: LiveVideo) => v.item_id);
  const active = videos.filter((v) => v.cost > 0 || v.impressions > 0).sort((a, b) => b.cost - a.cost || b.impressions - a.impressions);
  const res: LiveV2 = {
    from: day(6), to: day(0), campaign_cost: Math.round(camp.cost * 100) / 100,
    videos: active.slice(0, 50), video_count: videos.length,
    video_cost: Math.round(videos.reduce((a, v) => a + v.cost, 0) * 100) / 100,
    video_gmv: Math.round(videos.reduce((a, v) => a + v.gmv, 0) * 100) / 100,
    modes: out.modes, modes_error: out.modesError, demo: false,
    fetched: new Date(Date.now() + MYT).toISOString().replace("T", " ").slice(0, 16),
  };
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(res));
  return res;
}

function demo(cost: number): LiveV2 {
  return {
    from: day(6), to: day(0), campaign_cost: cost || 700, video_count: 2, video_cost: 42.5, video_gmv: 180,
    videos: [
      { item_id: "demo-1", title: "Video contoh — jom join LIVE", account: "contoh", cost: 30, gmv: 120, impressions: 5200, clicks: 140, view2s: 1900, view6s: 700 },
      { item_id: "demo-2", title: "Video contoh 2", account: "contoh", cost: 12.5, gmv: 60, impressions: 2100, clicks: 40, view2s: 800, view6s: 260 },
    ],
    modes: [{ bid_type: "CUSTOM", cost: 600, gmv: 2400, orders: 30, lives: 5 }, { bid_type: "BOOST", cost: 100, gmv: 250, orders: 3, lives: 2 }],
    modes_error: null, demo: true, fetched: new Date(Date.now() + MYT).toISOString().replace("T", " ").slice(0, 16),
  };
}
