import db from "@/lib/db";
import { getConn, mytToday, smartAccounts } from "@/lib/adsSmart";
import { TikTokError, addDays, decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Iklan TTAM → Kata Carian (key ads-search). READ only.
 * What people searched on TikTok when this account's TTAM ads showed in the results (Automatic Search Placement):
 * GET /report/integrated/get/ BASIC, AUCTION_ADVERTISER, dimension search_terms — checked on a Malaysian account 30 Dec 2026.
 * TikTok hides small counts ("<5" impressions); they stay marked as such. GMV Max has no search-terms report.
 * Answers are cached 30 minutes per account and period. Demo brands: a fixed made-up list.
 */
export const ST_DAYS = [7, 30] as const;
const CACHE_MIN = 30;
const ID_RX = /^(\d{5,25}|DEMO-\d+)$/;
const PAGES = 3;

export type StRow = { term: string; spend: number; impressions: number | null; clicks: number; conversions: number };
export type SearchTerms = {
  advertiser_id: string; advertiser_name: string; currency: string; days: number; from: string; to: string; demo: boolean;
  rows: StRow[]; totals: { terms: number; spend: number; clicks: number; conversions: number };
  /** More terms than we read (the lowest-spend ones are left out). */
  more: boolean; fetched: string;
};

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
/** "<5" → null (hidden by TikTok), else the number. */
const hid = (v: unknown) => (String(v ?? "").startsWith("<") ? null : n(v));
const stamp = () => new Date(Date.now() + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16);

function pack(rows: StRow[]) {
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    rows, totals: {
      terms: rows.length, spend: r2(rows.reduce((a, r) => a + r.spend, 0)),
      clicks: rows.reduce((a, r) => a + r.clicks, 0), conversions: rows.reduce((a, r) => a + r.conversions, 0),
    },
  };
}

export async function searchTerms(bid: number, adv: string, rawDays: unknown, fresh = false): Promise<SearchTerms> {
  if (!ID_RX.test(adv)) throw new Error("Pilih akaun iklan.");
  const days = ST_DAYS.includes(Number(rawDays) as 7 | 30) ? Number(rawDays) : 30;
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const to = mytToday(), from = addDays(to, -(days - 1));
  const head = { advertiser_id: adv, advertiser_name: acc.advertiser_name, days, from, to };
  if (demo) {
    const rows: StRow[] = [
      ["serum muka glowing", 42.1, 3100, 88, 4], ["sunscreen untuk kulit berminyak", 31.6, 2400, 61, 3], ["set skincare murah", 18.2, 1500, 40, 0],
      ["cara hilangkan jeragat", 9.4, 900, 22, 1], ["resepi kek batik", 2.3, 210, 6, 0], ["pencuci muka lelaki", 0.4, null, 1, 0],
    ].map(([term, spend, impressions, clicks, conversions]) => ({ term, spend, impressions, clicks, conversions }) as StRow);
    return { ...head, currency: "MYR", demo: true, ...pack(rows), more: false, fetched: stamp() };
  }
  if (!conn?.access_token_enc) throw new Error("Sambung TikTok Ads dahulu di tab Sambungan.");
  const key = `${adv}:searchterms:${days}`;
  if (!fresh) {
    const hit = await db
      .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - interval '${CACHE_MIN} minutes'`)
      .get<{ data: SearchTerms }>(bid, key);
    if (hit?.data?.rows) return hit.data;
  }
  const token = decryptToken(conn.access_token_enc);
  let more = false;
  const list = await withTtContext(bid, "ui", 45_000, async () => {
    const out: any[] = [];
    for (let page = 1; page <= PAGES; page++) {
      const d = await ttFetch("/report/integrated/get/", {
        token, bigIntSafe: true,
        query: {
          advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_ADVERTISER", dimensions: ["advertiser_id", "search_terms"],
          metrics: ["spend", "impressions", "clicks", "conversion"], start_date: from, end_date: to, order_field: "spend", order_type: "DESC", page, page_size: 1000,
        },
      });
      out.push(...(Array.isArray(d?.list) ? d.list : []));
      const pages = n(d?.page_info?.total_page);
      if (page >= pages) break;
      if (page === PAGES) more = true;
    }
    return out;
  });
  const rows = list
    .map((r: any): StRow => ({
      term: String(r?.dimensions?.search_terms ?? "").trim(), spend: n(r?.metrics?.spend), impressions: hid(r?.metrics?.impressions),
      clicks: n(r?.metrics?.clicks), conversions: n(r?.metrics?.conversion),
    }))
    .filter((r) => r.term && r.term !== "-" && (r.spend > 0 || r.clicks > 0 || r.impressions !== 0))
    .sort((a, b) => b.spend - a.spend || (b.impressions ?? 0) - (a.impressions ?? 0));
  const res: SearchTerms = { ...head, currency: acc.currency, demo: false, ...pack(rows), more, fetched: stamp() };
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(res));
  return res;
}

/** One line for a failed TikTok read. */
export const searchError = (e: unknown) =>
  e instanceof TikTokError
    ? e.code === 40001 ? "Token TikTok Ads tiada kebenaran laporan untuk akaun ini — sambung semula di tab Sambungan." : "Tidak dapat membaca data TikTok. Cuba lagi sebentar."
    : null;
