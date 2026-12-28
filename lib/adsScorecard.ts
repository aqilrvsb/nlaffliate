import db from "@/lib/db";
import { getConn, mytToday, smartAccounts } from "@/lib/adsSmart";
import { TikTokError, addDays, decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Iklan TTAM → Kad Skor Kreatif (key ads-scorecard). READ only — nothing is written to TikTok.
 *  - Every auction ad of one ad account over 7 or 30 days: GET /report/integrated/get/ BASIC, AUCTION_AD, dimension ad_id
 *    (works with every token, old ones included). Per ad: hook (2-second views ÷ impressions), hold (6-second ÷ 2-second),
 *    finish (100% views ÷ plays), CTR and CPA. Each is ranked against the account's other ads with ≥1,000 impressions
 *    (TikTok's own benchmark floor) — the score is the mean rank, graded A–D — with one plain next step per ad.
 *  - TikTok's own suggestions for active ad groups: GET /tool/diagnosis/get/ (newer tokens only; an old token says so).
 * Answers are cached 15 minutes per account and period, so opening the page twice costs one report call.
 * Demo brands: a fixed made-up list (labelled demo in the page), nothing reaches TikTok.
 */

export const SC_DAYS = [7, 30] as const;
export const SC_MIN_IMPR = 1000;
const CACHE_MIN = 15;
const ID_RX = /^(\d{5,25}|DEMO-\d+)$/;

export type ScRow = {
  ad_id: string; name: string | null; campaign: string | null; adgroup: string | null;
  spend: number; impressions: number; clicks: number; conversions: number; plays: number;
  v2s: number; v6s: number; p25: number; p50: number; p75: number; p100: number; avg_play: number | null;
  hook: number | null; hold: number | null; finish: number | null; ctr: number | null; cpa: number | null;
  score: number | null; grade: "A" | "B" | "C" | "D" | null; advice: string[];
};
export type ScDiag = { adgroup_id: string; name: string | null; notes: string[] };
export type Scorecard = {
  advertiser_id: string; advertiser_name: string; currency: string; days: number; from: string; to: string; demo: boolean;
  rows: ScRow[]; graded: number; medians: { hook: number | null; hold: number | null; finish: number | null; ctr: number | null; cpa: number | null };
  diagnosis: { items: ScDiag[]; error: string | null }; fetched: string;
};

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const s = (v: unknown) => (v == null || v === "" || v === "-" ? null : String(v));
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

const FULL = [
  "ad_name", "campaign_name", "adgroup_name", "spend", "impressions", "clicks", "conversion", "video_play_actions",
  "video_watched_2s", "video_watched_6s", "video_views_p25", "video_views_p50", "video_views_p75", "video_views_p100", "average_video_play",
];
// Attribute metrics (names) are refused by some accounts — the numbers alone still make the card.
const BASE = FULL.filter((m) => !m.endsWith("_name"));

async function readReport(token: string, adv: string, from: string, to: string): Promise<any[]> {
  const run = async (metrics: string[]) => {
    const out: any[] = [];
    for (let page = 1; page <= 3; page++) {
      const d = await ttFetch("/report/integrated/get/", {
        token, bigIntSafe: true,
        query: { advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_AD", dimensions: ["ad_id"], metrics, start_date: from, end_date: to, page, page_size: 1000 },
      });
      out.push(...(Array.isArray(d?.list) ? d.list : []));
      if (page >= n(d?.page_info?.total_page)) break;
    }
    return out;
  };
  try { return await run(FULL); } catch (e) { if (e instanceof TikTokError && e.code === 40001) throw e; return run(BASE); }
}

function toRow(r: any): ScRow {
  const m = r?.metrics ?? {};
  const impressions = n(m.impressions), plays = n(m.video_play_actions), v2s = n(m.video_watched_2s), v6s = n(m.video_watched_6s);
  const p100 = n(m.video_views_p100), clicks = n(m.clicks), conversions = n(m.conversion), spend = n(m.spend);
  return {
    ad_id: String(r?.dimensions?.ad_id ?? ""), name: s(m.ad_name), campaign: s(m.campaign_name), adgroup: s(m.adgroup_name),
    spend, impressions, clicks, conversions, plays, v2s, v6s, p25: n(m.video_views_p25), p50: n(m.video_views_p50), p75: n(m.video_views_p75), p100,
    avg_play: s(m.average_video_play) == null ? null : n(m.average_video_play),
    hook: plays > 0 ? ratio(v2s, impressions) : null, hold: plays > 0 ? ratio(v6s, v2s) : null, finish: plays > 0 ? ratio(p100, plays) : null,
    ctr: ratio(clicks, impressions), cpa: conversions > 0 ? spend / conversions : null,
    score: null, grade: null, advice: [],
  };
}

/** Rank of v among xs, 0 (worst) … 1 (best); `low` = smaller is better (CPA). */
function rank(v: number, xs: number[], low = false) {
  if (xs.length < 2) return 0.5;
  const below = xs.filter((x) => (low ? x > v : x < v)).length, same = xs.filter((x) => x === v).length;
  return (below + (same - 1) / 2) / (xs.length - 1);
}
function median(xs: number[]) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y), m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Score + grade + advice for ads with enough impressions, ranked against each other. */
export function grade(rows: ScRow[]): { graded: number; medians: Scorecard["medians"] } {
  const g = rows.filter((r) => r.impressions >= SC_MIN_IMPR);
  const vals = (k: "hook" | "hold" | "finish" | "ctr" | "cpa") => g.map((r) => r[k]).filter((x): x is number => x != null);
  const pool = { hook: vals("hook"), hold: vals("hold"), finish: vals("finish"), ctr: vals("ctr"), cpa: vals("cpa") };
  const useCpa = pool.cpa.length >= 3;
  for (const r of g) {
    const ranks: { k: string; v: number }[] = [];
    if (r.hook != null) ranks.push({ k: "hook", v: rank(r.hook, pool.hook) });
    if (r.hold != null) ranks.push({ k: "hold", v: rank(r.hold, pool.hold) });
    if (r.finish != null) ranks.push({ k: "finish", v: rank(r.finish, pool.finish) });
    if (r.ctr != null) ranks.push({ k: "ctr", v: rank(r.ctr, pool.ctr) });
    if (useCpa && r.cpa != null) ranks.push({ k: "cpa", v: rank(r.cpa, pool.cpa, true) });
    if (!ranks.length || g.length < 2) continue;
    r.score = Math.round((100 * ranks.reduce((a, x) => a + x.v, 0)) / ranks.length);
    r.grade = r.score >= 75 ? "A" : r.score >= 50 ? "B" : r.score >= 25 ? "C" : "D";
    const weak = (k: string) => (ranks.find((x) => x.k === k)?.v ?? 1) < 0.25;
    if (weak("hook")) r.advice.push("3 saat pertama lemah — tukar pembuka video (hook) dahulu.");
    if (weak("hold")) r.advice.push("Ramai keluar selepas 2 saat — padatkan bahagian awal, terus tunjuk produk atau masalah.");
    if (weak("finish")) r.advice.push("Sedikit yang tonton hingga habis — pendekkan video atau beri sebab untuk tunggu hujung.");
    if (weak("ctr")) r.advice.push("Ditonton tetapi kurang klik — kuatkan tawaran dan seruan bertindak (CTA).");
    if (weak("cpa")) r.advice.push("Kos setiap penukaran tinggi berbanding iklan lain — semak halaman produk dan tawaran.");
    if (!r.advice.length && r.grade === "A") r.advice.push("Kreatif kuat — pertimbang naikkan bajet atau salin ke ad group lain.");
  }
  const med = (k: keyof typeof pool) => median(pool[k]);
  return { graded: g.filter((r) => r.score != null).length, medians: { hook: med("hook"), hold: med("hold"), finish: med("finish"), ctr: med("ctr"), cpa: med("cpa") } };
}

/** Text worth showing from one diagnosis entry (TikTok's field names vary: read every short string under a known key). */
function notesOf(x: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length >= 6 || x == null) return out;
  if (Array.isArray(x)) { for (const y of x) notesOf(y, out, depth + 1); return out; }
  if (typeof x === "object") {
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (typeof v === "string" && /suggest|title|desc|content|issue|reason|advice|tip|detail/i.test(k) && v.trim() && v.length <= 400 && !out.includes(v.trim())) out.push(v.trim());
      else if (v && typeof v === "object") notesOf(v, out, depth + 1);
      if (out.length >= 6) break;
    }
  }
  return out;
}

async function readDiagnosis(token: string, adv: string): Promise<{ items: ScDiag[]; error: string | null }> {
  try {
    const d = await ttFetch("/tool/diagnosis/get/", { token, bigIntSafe: true, query: { advertiser_id: adv } });
    const list = Array.isArray(d?.results) ? d.results : Array.isArray(d?.list) ? d.list : [];
    return {
      items: list.slice(0, 30).map((r: any) => ({
        adgroup_id: String(r?.adgroup_id ?? r?.adgroup?.adgroup_id ?? ""), name: s(r?.adgroup_name ?? r?.adgroup?.adgroup_name), notes: notesOf(r),
      })).filter((r: ScDiag) => r.notes.length),
      error: null,
    };
  } catch (e: any) {
    if (e instanceof TikTokError && e.code === 40001) return { items: [], error: "Cadangan TikTok perlukan sambungan TikTok Ads yang baharu — sambung semula di tab Sambungan." };
    return { items: [], error: "Cadangan TikTok tidak dapat dibaca sekarang." };
  }
}

function demoCard(adv: string, name: string, days: number, from: string, to: string): Scorecard {
  const base = [
    ["Testimoni pelanggan — 15s", 420, 61000, 0.31, 0.42, 0.12, 0.021, 38],
    ["Unboxing set hadiah — 22s", 310, 52000, 0.22, 0.35, 0.08, 0.014, 21],
    ["Sebelum & selepas — 9s", 260, 47000, 0.38, 0.51, 0.19, 0.026, 33],
    ["Cara guna 3 langkah — 30s", 180, 30000, 0.15, 0.28, 0.05, 0.009, 7],
    ["Promosi hujung tahun — 12s", 120, 21000, 0.27, 0.40, 0.11, 0.017, 12],
  ] as const;
  const rows: ScRow[] = base.map(([nm, spend, impr, hook, hold, fin, ctr, conv], i) => {
    const plays = Math.round(impr * 0.97), v2s = Math.round(impr * hook), v6s = Math.round(v2s * hold), p100 = Math.round(plays * fin), clicks = Math.round(impr * ctr);
    return {
      ad_id: `DEMO-${900 + i}`, name: nm, campaign: "Kempen Demo", adgroup: "Ad group Demo", spend, impressions: impr, clicks, conversions: conv, plays, v2s, v6s,
      p25: Math.round(plays * 0.4), p50: Math.round(plays * 0.25), p75: Math.round(plays * 0.15), p100, avg_play: 3 + i,
      hook: v2s / impr, hold: v6s / v2s, finish: p100 / plays, ctr: clicks / impr, cpa: spend / conv, score: null, grade: null, advice: [],
    };
  });
  const g = grade(rows);
  return {
    advertiser_id: adv, advertiser_name: name, currency: "MYR", days, from, to, demo: true, rows, ...g,
    diagnosis: { items: [{ adgroup_id: "DEMO-1", name: "Ad group Demo", notes: ["Bajet harian mungkin terlalu rendah untuk keluar dari fasa pembelajaran (contoh demo)."] }], error: null },
    fetched: new Date(Date.now() + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16),
  };
}

export async function scorecard(bid: number, adv: string, rawDays: unknown, fresh = false): Promise<Scorecard> {
  if (!ID_RX.test(adv)) throw new Error("Pilih akaun iklan.");
  const days = SC_DAYS.includes(Number(rawDays) as 7 | 30) ? Number(rawDays) : 7;
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const to = mytToday(), from = addDays(to, -(days - 1));
  if (demo) return demoCard(adv, acc.advertiser_name, days, from, to);
  if (!conn?.access_token_enc) throw new Error("Sambung TikTok Ads dahulu di tab Sambungan.");
  const key = `${adv}:scorecard:${days}`;
  if (!fresh) {
    const hit = await db
      .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - interval '${CACHE_MIN} minutes'`)
      .get<{ data: Scorecard }>(bid, key);
    if (hit?.data?.rows) return hit.data;
  }
  const token = decryptToken(conn.access_token_enc);
  const [rep, diagnosis] = await withTtContext(bid, "ui", 45_000, () => Promise.all([readReport(token, adv, from, to), readDiagnosis(token, adv)]));
  const rows = rep.map(toRow).filter((r) => r.ad_id && (r.spend > 0 || r.impressions > 0)).sort((a, b) => b.spend - a.spend).slice(0, 300);
  const g = grade(rows);
  const card: Scorecard = {
    advertiser_id: adv, advertiser_name: acc.advertiser_name, currency: acc.currency, days, from, to, demo: false, rows, ...g, diagnosis,
    fetched: new Date(Date.now() + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16),
  };
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(card));
  return card;
}
