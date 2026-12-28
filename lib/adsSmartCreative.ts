import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import {
  addDays, cacheGet, cachePut, demoAll, getConn, hash, loadSmartDetail, mytToday, ownsAccount, type SpAd,
} from "@/lib/adsSmart";

/**
 * Run Iklan TTAM — what each Smart+ ad looks like (read only, loaded when a campaign is opened):
 *   GET  /file/video/ad/info/                 playable preview URL + cover of uploaded videos (URLs valid ~6 h)
 *   GET  /file/image/ad/info/                 image URLs of image / carousel creatives
 *   GET  /identity/get/                       display name / @username / avatar the ad shows as
 *   GET  /page/get/ (LEAD_GEN)                Instant Form NAME only — never any lead data
 *   GET  /smart_plus/material_report/overview/  per-creative metrics, 7 days (smart_plus_ad_id × main_material_id)
 *   POST /smart_plus/ad/preview/ (preview_type AD)  TikTok's official preview link (valid 30 days) — on click only
 * Spark ads (TikTok posts) play through the same post player as the rest of the app.
 * Everything is cached in ads_account_cache (bundle 15 min, preview link 1 day).
 */

export type SpCrVideo = { url: string | null; cover: string | null; duration: number | null };
export type SpCrIdentity = { name: string; username: string | null; avatar: string | null };
export type SpCrMetric = {
  ad_id: string; material_id: string; type: string | null;
  spend: number; impressions: number; clicks: number; ctr: number | null;
  conversions: number; cpa: number | null;
  /** Video plays and how many watched 2 s / 6 s / to the end (counts; null = not returned). */
  plays: number | null; v2s: number | null; v6s: number | null; p100: number | null;
};
export type SpCreativeExtra = {
  demo: boolean; from: string; to: string;
  videos: Record<string, SpCrVideo>;
  images: Record<string, string>;
  identities: Record<string, SpCrIdentity>;
  forms: Record<string, string>;
  metrics: SpCrMetric[];
  /** Parts TikTok could not give (plain Malay; the rest still shows). */
  notes: string[];
  /** Smart+ only: TikTok's Creative Fatigue Detection, latest day of the last 7, by ad_material_id (true = fatigued). */
  fatigue?: Record<string, boolean>;
};

export const BUNDLE_TTL_MIN = 15;
export const PREVIEW_TTL_MIN = 24 * 60;
export const FULL_METRICS = [
  "spend", "impressions", "clicks", "ctr", "conversion", "cost_per_conversion",
  "video_play_actions", "video_watched_2s", "video_watched_6s", "video_views_p100",
];
export const BASE_METRICS = ["spend", "impressions", "clicks", "ctr"];

const str = (v: unknown) => (v == null ? "" : String(v));
const num = (v: unknown) => (v == null || v === "" || v === "-" ? 0 : Number(v) || 0);
const numOrNull = (v: unknown) => (v == null || v === "" || v === "-" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/** TikTok CDN hosts that also serve https (Asset Library covers come back as http://p19-common-sign.tiktokcdn.com/…). */
const TT_CDN_HTTP = /^http:\/\/[a-z0-9.-]+\.(?:tiktokcdn(?:-[a-z]+)?\.com|byteimg\.com|ibyteimg\.com)\//i;
/** An https URL, or null. A TikTok-CDN http:// URL is upgraded to https:// (same host and signed path), never dropped. */
export const httpsOrNull = (v: unknown) =>
  typeof v !== "string" ? null : /^https:\/\//i.test(v) ? v : TT_CDN_HTTP.test(v) ? `https://${v.slice(7)}` : null;
const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export function metricRow(adId: string, materialId: string, type: string | null, x: any): SpCrMetric {
  const spend = num(x.spend), impressions = num(x.impressions), clicks = num(x.clicks), conversions = num(x.conversion);
  const ctr = numOrNull(x.ctr);
  return {
    ad_id: adId, material_id: materialId, type,
    spend, impressions, clicks,
    // TikTok returns CTR as a percentage ("1.23" = 1.23%); keep it as a fraction like the rest of the tab.
    ctr: ctr != null ? ctr / 100 : impressions > 0 ? clicks / impressions : null,
    conversions, cpa: numOrNull(x.cost_per_conversion) ?? (conversions > 0 ? spend / conversions : null),
    plays: numOrNull(x.video_play_actions), v2s: numOrNull(x.video_watched_2s), v6s: numOrNull(x.video_watched_6s), p100: numOrNull(x.video_views_p100),
  };
}

/**
 * Two windows of the same creative rows added up (counts summed, CTR and cost per conversion recomputed). The 7-day read
 * is split into (from … yesterday) + today because one multi-day read that includes today lags behind today's own read.
 */
export function mergeCrMetrics(a: SpCrMetric[], b: SpCrMetric[]): SpCrMetric[] {
  const add = (x: number | null, y: number | null) => (x == null && y == null ? null : (x ?? 0) + (y ?? 0));
  const out = new Map<string, SpCrMetric>();
  for (const r of [...a, ...b]) {
    const k = `${r.ad_id}|${r.material_id}`;
    const p = out.get(k);
    if (!p) { out.set(k, { ...r }); continue; }
    const spend = Math.round((p.spend + r.spend) * 100) / 100, impressions = p.impressions + r.impressions;
    const clicks = p.clicks + r.clicks, conversions = p.conversions + r.conversions;
    out.set(k, {
      ...p, type: p.type ?? r.type, spend, impressions, clicks, conversions,
      ctr: impressions > 0 ? clicks / impressions : null, cpa: conversions > 0 ? spend / conversions : null,
      plays: add(p.plays, r.plays), v2s: add(p.v2s, r.v2s), v6s: add(p.v6s, r.v6s), p100: add(p.p100, r.p100),
    });
  }
  return [...out.values()];
}
/** Runs a (from, to) read as (from … to-1) + (to … to) and merges the rows. */
export async function splitWeek(from: string, to: string, run: (s: string, e: string) => Promise<SpCrMetric[]>): Promise<SpCrMetric[]> {
  const y = addDays(to, -1);
  if (y < from) return run(from, to);
  return mergeCrMetrics(await run(from, y), await run(to, to));
}

/* ── Demo (made-up ids: placeholders + simulated numbers) ───────── */

export function demoExtra(ads: SpAd[], from: string, to: string): SpCreativeExtra {
  const identities: Record<string, SpCrIdentity> = {};
  const forms: Record<string, string> = {};
  const metrics: SpCrMetric[] = [];
  for (const a of ads) {
    if (a.identity) identities[a.identity.id] = { name: "Kedai Demo Rasmi", username: "kedai.demo", avatar: null };
    for (const p of a.page_ids ?? []) forms[p] = "Borang Daftar Ejen (demo)";
    for (const c of a.creatives) {
      const h = hash(c.material_id);
      const on = c.status === "ENABLE";
      const spend = on ? Math.round((12 + (h % 60)) * 7 * 100) / 100 : Math.round((h % 9) * 100) / 100;
      const impressions = Math.round((spend / (6 + (h % 6))) * 1000);
      const clicks = Math.round(impressions * (0.005 + (h % 11) / 1000));
      const plays = Math.round(impressions * 0.92);
      metrics.push(metricRow(a.ad_id, c.material_id, "VIDEO_NON_SPARK_ADS", {
        spend, impressions, clicks, ctr: impressions ? (clicks / impressions) * 100 : null,
        conversion: Math.round(clicks * (0.04 + (h % 5) / 100)),
        video_play_actions: plays, video_watched_2s: Math.round(plays * (0.38 + (h % 20) / 100)),
        video_watched_6s: Math.round(plays * (0.17 + (h % 12) / 100)), video_views_p100: Math.round(plays * (0.04 + (h % 6) / 100)),
      }));
    }
  }
  return { demo: true, from, to, videos: {}, images: {}, identities, forms, metrics, notes: [] };
}

/* ── Real reads ─────────────────────────────────────────────────── */

export async function readVideos(token: string, adv: string, ids: string[], out: SpCreativeExtra) {
  for (const part of chunks(ids, 60)) {
    const d = await ttFetch("/file/video/ad/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, video_ids: part } });
    for (const v of (Array.isArray(d?.list) ? d.list : Array.isArray(d) ? d : [])) {
      const id = str(v?.video_id);
      if (id) out.videos[id] = { url: httpsOrNull(v.preview_url), cover: httpsOrNull(v.video_cover_url), duration: numOrNull(v.duration) };
    }
  }
}

export async function readImages(token: string, adv: string, ids: string[], out: SpCreativeExtra) {
  for (const part of chunks(ids, 100)) {
    const d = await ttFetch("/file/image/ad/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, image_ids: part } });
    for (const im of (Array.isArray(d?.list) ? d.list : [])) {
      const id = str(im?.image_id), url = httpsOrNull(im?.image_url);
      if (id && url) out.images[id] = url;
    }
  }
}

export async function readIdentities(token: string, adv: string, refs: { type: string; bc: string | null }[], out: SpCreativeExtra) {
  for (const r of refs) {
    const d = await ttFetch("/identity/get/", {
      token, bigIntSafe: true,
      query: { advertiser_id: adv, identity_type: r.type, identity_authorized_bc_id: r.type === "BC_AUTH_TT" ? r.bc ?? undefined : undefined, page_size: 100 },
    });
    for (const x of (Array.isArray(d?.identity_list) ? d.identity_list : [])) {
      const id = str(x?.identity_id);
      if (!id) continue;
      out.identities[id] = {
        name: str(x.display_name) || str(x.username) || id,
        username: x.username ? str(x.username).replace(/^@/, "") : null,
        avatar: httpsOrNull(x.profile_image),
      };
    }
  }
}

/** Instant Form names only (title). No lead data is read anywhere. */
export async function readForms(token: string, adv: string, wanted: Set<string>, out: SpCreativeExtra) {
  for (let page = 1; page <= 3; page++) {
    const d = await ttFetch("/page/get/", { token, bigIntSafe: true, query: { advertiser_id: adv, business_types: ["LEAD_GEN"], page, page_size: 100 } });
    for (const p of (Array.isArray(d?.list) ? d.list : [])) {
      const id = str(p?.page_id);
      if (wanted.has(id)) out.forms[id] = str(p.title) || id;
    }
    if ([...wanted].every((id) => out.forms[id]) || Number(d?.page_info?.total_page ?? 1) <= page) break;
  }
}

async function readMetrics(token: string, adv: string, cid: string, from: string, to: string, out: SpCreativeExtra) {
  const run = (metrics: string[]) => splitWeek(from, to, (s, e) => runRange(metrics, s, e));
  const runRange = async (metrics: string[], start: string, end: string) => {
    const rows: SpCrMetric[] = [];
    for (let page = 1; page <= 3; page++) {
      const d = await ttFetch("/smart_plus/material_report/overview/", {
        token, bigIntSafe: true,
        query: {
          advertiser_id: adv, dimensions: ["smart_plus_ad_id", "main_material_id"], metrics,
          filtering: { campaign_ids: [cid] }, start_date: start, end_date: end, page, page_size: 100,
        },
      });
      for (const r of (Array.isArray(d?.list) ? d.list : [])) {
        const dim = r?.dimensions ?? {};
        const ad = str(dim.smart_plus_ad_id), mid = str(dim.main_material_id);
        if (ad && mid) rows.push(metricRow(ad, mid, dim.main_material_type ? str(dim.main_material_type) : null, r?.metrics ?? {}));
      }
      if (Number(d?.page_info?.total_page ?? 1) <= page) break;
    }
    return rows;
  };
  try {
    out.metrics = await run(FULL_METRICS);
  } catch {
    // Some accounts don't return every video metric: the basic four still tell the story.
    out.metrics = await run(BASE_METRICS);
  }
}

/** One campaign's creative extras. null = not this brand's account / campaign. */
export async function loadSmartCreatives(bid: number, adv: string, cid: string): Promise<SpCreativeExtra | null> {
  const today = mytToday();
  const from = addDays(today, -6);
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  if (demo) {
    const t = (await demoAll(bid, today)).find((x) => x.campaign.campaign_id === cid && x.campaign.advertiser_id === adv);
    return t ? demoExtra(t.ads, from, today) : null;
  }
  const empty: SpCreativeExtra = { demo: false, from, to: today, videos: {}, images: {}, identities: {}, forms: {}, metrics: [], notes: [] };
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok)
    return { ...empty, notes: ["Token TikTok ini belum ada kebenaran Smart+ — sila sambung semula akaun iklan TikTok."] };

  const key = `${adv}:spc:${cid}`;
  const cached = await cacheGet<SpCreativeExtra>(bid, key, BUNDLE_TTL_MIN);
  if (cached) return cached;

  const detail = await loadSmartDetail(bid, adv, cid);
  if (!detail) return null;
  if (detail.error) return { ...empty, notes: [detail.error] };
  const ads = detail.ads;
  const token = decryptToken(conn.access_token_enc);
  const out = empty;

  const crs = ads.flatMap((a) => a.creatives);
  const videoIds = [...new Set(crs.filter((c) => c.video_id && !c.tiktok_item_id).map((c) => c.video_id!))];
  const imageIds = [...new Set(crs.filter((c) => !c.video_id && !c.tiktok_item_id).flatMap((c) => c.images ?? []))];
  const refs = new Map<string, { type: string; bc: string | null }>();
  for (const r of [...ads.map((a) => a.identity), ...crs.map((c) => c.identity)])
    if (r?.type) refs.set(`${r.type}:${r.bc ?? ""}`, { type: r.type, bc: r.bc });
  const formIds = new Set(ads.flatMap((a) => a.page_ids ?? []));

  const part = async (label: string, f: () => Promise<void>) => {
    try { await f(); } catch { out.notes.push(label); }
  };
  await withTtContext(bid, "ui", 45_000, async () => {
    if (videoIds.length) await part("Pratonton video tidak dapat dibaca dari TikTok.", () => readVideos(token, adv, videoIds, out));
    if (imageIds.length) await part("Gambar iklan tidak dapat dibaca dari TikTok.", () => readImages(token, adv, imageIds, out));
    if (refs.size) await part("Nama identiti iklan tidak dapat dibaca dari TikTok.", () => readIdentities(token, adv, [...refs.values()], out));
    if (formIds.size) await part("Nama borang (Instant Form) tidak dapat dibaca dari TikTok.", () => readForms(token, adv, formIds, out));
    await part("Metrik setiap kreatif tidak dapat dibaca dari TikTok.", () => readMetrics(token, adv, cid, from, today, out));
    // Optional: a fatigue read TikTok refuses (objective, too new) leaves no note, so the bundle still caches.
    await readFatigue(token, adv, ads, from, today, out).catch(() => undefined);
  }).catch(() => { out.notes.push("TikTok sibuk — sebahagian maklumat kreatif tidak dimuatkan. Cuba lagi sebentar."); });

  // Only a complete read is kept; a partial one is retried the next time the campaign is opened.
  if (!out.notes.length) await cachePut(bid, key, out);
  return out;
}

/**
 * /creative_fatigue/get/ per ad group (≤100 ad_material_ids a call, last 14 days only). The answer is per day; the latest
 * day that lists a material decides. end_date is an open interval, so "today" means up to yesterday's full day.
 */
async function readFatigue(token: string, adv: string, ads: SpAd[], from: string, today: string, out: SpCreativeExtra) {
  const byGroup = new Map<string, string[]>();
  for (const a of ads) for (const c of a.creatives) if (c.material_id) byGroup.set(a.adgroup_id, [...(byGroup.get(a.adgroup_id) ?? []), c.material_id]);
  const fat: Record<string, boolean> = {};
  const seen: Record<string, string> = {};
  for (const [gid, mids] of byGroup) {
    for (const part of chunks([...new Set(mids)], 100)) {
      const d = await ttFetch("/creative_fatigue/get/", {
        token, bigIntSafe: true,
        query: { advertiser_id: adv, adgroup_id: gid, ad_material_ids: part, filtering: { start_date: from, end_date: today }, page_size: 500 },
      });
      for (const row of Array.isArray(d?.list) ? d.list : []) {
        const day = str(row?.date);
        for (const m of Array.isArray(row?.metrics) ? row.metrics : []) {
          const id = str(m?.ad_material_id);
          if (!id || typeof m?.has_fatigue !== "boolean") continue;
          if (!seen[id] || day >= seen[id]) { seen[id] = day; fat[id] = m.has_fatigue; }
        }
      }
    }
  }
  out.fatigue = fat;
}

/* ── Official preview link (on click) ───────────────────────────── */

export type SpPreviewLink = { link: string | null; note: string | null };

/** TikTok's own preview of an existing Smart+ ad. Only a tiktok.com https link is passed on. */
export async function smartAdPreview(bid: number, adv: string, adId: string): Promise<SpPreviewLink | null> {
  const conn = await getConn(bid);
  if (!conn) return null;
  const demo = !!conn.demo;
  if (!(await ownsAccount(bid, adv, demo))) return null;
  if (demo) return { link: null, note: "Pratonton rasmi tidak tersedia untuk akaun demo." };
  if (!conn.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok)
    return { link: null, note: "Token TikTok ini belum ada kebenaran Smart+ — sila sambung semula akaun iklan TikTok." };
  const key = `${adv}:spp:${adId}`;
  const cached = await cacheGet<SpPreviewLink>(bid, key, PREVIEW_TTL_MIN);
  if (cached?.link) return cached;
  const token = decryptToken(conn.access_token_enc);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/smart_plus/ad/preview/", {
      token, bigIntSafe: true, method: "POST",
      body: { advertiser_id: adv, preview_type: "AD", smart_plus_ad_id: adId },
    }));
  const fromIframe = typeof d?.iframe === "string" ? (d.iframe.match(/src=["']([^"']+)["']/)?.[1] ?? null) : null;
  const raw = httpsOrNull(d?.preview_link) ?? httpsOrNull(fromIframe);
  let link: string | null = null;
  try {
    if (raw && /(^|\.)tiktok\.com$/i.test(new URL(raw).hostname)) link = raw;
  } catch { /* not a URL */ }
  const out: SpPreviewLink = link ? { link, note: null } : { link: null, note: "TikTok tidak memberi pautan pratonton untuk iklan ini." };
  if (link) await cachePut(bid, key, out);
  return out;
}
