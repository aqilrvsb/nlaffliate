import db from "@/lib/db";
import { addDays, nowMYT, ymd } from "@/lib/tiktokAds";
import { shopFetch } from "@/lib/tiktokShop";

/**
 * Which product each account sells in its LIVEs — for affiliate-account LIVEs too.
 *
 * TikTok's per-LIVE product list (/analytics/202512/shop/{live_id}/products_performance) is empty for
 * affiliate-account LIVEs (checked on QASTCADE, 28 Dec 2026: 0 products for LIVEs of RM1,500+), so the
 * WhatsApp report's "Produk" was a fixed text. The Shop AI Report API (202611, Analytics scope) does break
 * LIVE GMV down by account × product per day ("product_creator" rule group: content_type LIVE, filter by
 * product), and matched the stored LIVE GMV to the sen for 10 of 12 accounts on 27 Dec. It is T+1 (today
 * has no rows), so a LIVE's product is learned from the account's latest day of LIVE sales (last 7 days).
 * READ only; no buyer data (product / account / GMV / units).
 */

const AI_QUERY = "/analytics/202611/ai_report/data/query";
const DAYS_BACK = 7;
/** More distinct product words than this across the brand = design names, not sub-brands (accountProducts). */
const MAX_LABELS = 5;

type AiRow = { author_id: string; author_name: string; product_id: string; product_name: string; day: string; gmv: number; items: number };

/** Pull the last `days` days (to yesterday) of LIVE GMV by account × product into tiktok_shop_creator_products. */
export async function pullCreatorProducts(
  c: { bid: number; token: string; cipher: string }, days = DAYS_BACK, maxPages = 12
): Promise<number> {
  // The rule group needs a product (or account) filter: the shop's products that sold in the last 30 days.
  const prods = await db
    .prepare(
      `SELECT product_id FROM tiktok_shop_product_daily
        WHERE brand_user_id = ? AND NOT demo AND stat_date >= CURRENT_DATE - 30
        GROUP BY product_id ORDER BY SUM(gmv) DESC NULLS LAST LIMIT 500`
    )
    .all<{ product_id: string }>(c.bid);
  if (!prods.length) return 0;
  const today = ymd(nowMYT());
  const start = addDays(today, -days), end = addDays(today, -1);
  const body = {
    metric_codes: ["pay_amt", "pay_sub_order_cnt"],
    group_dimensions: ["author_id", "product_id"],
    filters: [{ code: "content_type", values: ["LIVE"] }, { code: "product_id", values: prods.map((p) => p.product_id) }],
    start_date: start, end_date: end, time_granularity: "DAY",
  };
  const rows: AiRow[] = [];
  let pageToken = "";
  for (let p = 0; p < maxPages; p++) {
    const d = await shopFetch(AI_QUERY, {
      token: c.token, cipher: c.cipher, body, query: { page_size: 100, page_token: pageToken || undefined }, timeoutMs: 30_000,
    });
    for (const r of d?.rows ?? []) {
      const dim = Object.fromEntries((r?.dimensions ?? []).map((x: any) => [x?.code, x]));
      const met = Object.fromEntries((r?.metrics ?? []).map((x: any) => [x?.code, x?.value]));
      const gmv = Number(met.pay_amt) || 0;
      // The account comes as { name, creator: { creator_open_id } } (no "value").
      const author = String(dim.author_id?.value ?? dim.author_id?.creator?.creator_open_id ?? dim.author_id?.name ?? "");
      if (gmv <= 0 || !author || !dim.product_id?.value) continue;
      rows.push({
        author_id: author.slice(0, 64), author_name: String(dim.author_id?.name ?? "").slice(0, 120),
        product_id: String(dim.product_id.value).slice(0, 64), product_name: String(dim.product_id.name ?? "").slice(0, 300),
        day: String(r?.start_date ?? "").slice(0, 10), gmv, items: Math.round(Number(met.pay_sub_order_cnt) || 0),
      });
    }
    pageToken = d?.next_page_token || "";
    if (!pageToken) break;
  }
  // The window is replaced whole: a day TikTok has revised loses its old rows.
  await db.prepare("DELETE FROM tiktok_shop_creator_products WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date")
    .run(c.bid, start, end);
  const ok = rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day));
  for (let i = 0; i < ok.length; i += 200) {
    const chunk = ok.slice(i, i + 200);
    await db
      .prepare(
        `INSERT INTO tiktok_shop_creator_products (brand_user_id, stat_date, author_id, author_name, product_id, product_name, gmv, items)
         VALUES ${chunk.map(() => "(?, ?::date, ?, ?, ?, ?, ?, ?)").join(", ")}
         ON CONFLICT (brand_user_id, stat_date, author_id, product_id) DO NOTHING`
      )
      .run(...chunk.flatMap((r) => [c.bid, r.day, r.author_id, r.author_name, r.product_id, r.product_name, r.gmv, r.items]));
  }
  return ok.length;
}

/** Due: only brands with a WhatsApp LIVE report, and nothing pulled in the last 2.5 hours (each ~3-hourly window). */
export async function creatorProductsDue(bid: number): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM wa_live_reports WHERE brand_user_id = ?) AS has_report,
              (SELECT MAX(synced_at) > now() - interval '150 minutes' FROM tiktok_shop_creator_products WHERE brand_user_id = ?) AS fresh`
    )
    .get<{ has_report: boolean; fresh: boolean | null }>(bid, bid);
  return !!r?.has_report && !r?.fresh;
}

/* ── Product label ("KIYORA", "GLUVERA") from a product title ─────────────── */

// Title words that never name the product.
const STOP = new Set([
  "PROMO", "NEW", "BUY", "GET", "FULL", "FREE", "READY", "STOCK", "HOT", "SALE", "SALES", "COMBO", "SET", "PAKEJ",
  "BUNDLE", "ORIGINAL", "OFFICIAL", "HQ", "SPECIAL", "MURAH", "BEST", "SELLER", "SELLERS", "VIRAL", "TERLARIS",
  "DIRECT", "LIMITED", "EDITION", "FLASH", "DEAL", "OFFER", "BORONG", "RM", "THE", "AND",
]);

/** First word of a product title that names it (letters / digits, ≥ 3 chars, not a promo word), upper case. */
export function productWord(title: string): string {
  for (const w of (title || "").split(/[^A-Za-z0-9]+/)) {
    const u = w.toUpperCase();
    if (u.length >= 3 && !/^\d+$/.test(u) && !STOP.has(u)) return u.slice(0, 24);
  }
  return "";
}

/** Damerau–Levenshtein distance ≤ 1 (one typo: GULVERA vs GLUVERA). */
function oneTypo(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  // One letter more in the longer word.
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0, j = 0, skipped = false;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) { i++; j++; continue; }
    if (skipped) return false;
    skipped = true;
    j++;
  }
  return true;
}

const nickKey = (s: string | null | undefined) => (s ?? "").normalize("NFKC").trim().toLowerCase();

/**
 * Account → "Produk" learned from its LIVE sales: the account's latest day with LIVE GMV (last 7 days),
 * each product named by its title word (typos folded into the brand's bigger spelling), labels ≥ 25% of
 * that day's GMV, biggest first ("KIYORA" / "KIYORA + GLUVERA"). Keyed by the account's display name
 * (what the AI Report returns; the shop LIVE list's creator_nickname).
 */
export async function accountProducts(bid: number): Promise<Map<string, string>> {
  const rows = await db
    .prepare(
      `SELECT author_name, product_name, to_char(stat_date, 'YYYY-MM-DD') AS day, gmv::float8 AS gmv
         FROM tiktok_shop_creator_products
        WHERE brand_user_id = ? AND stat_date >= CURRENT_DATE - ${DAYS_BACK + 1} AND gmv > 0`
    )
    .all<{ author_name: string | null; product_name: string | null; day: string; gmv: number }>(bid);
  // Brand-wide weight of each word, to fold a typo into the bigger spelling.
  const weight = new Map<string, number>();
  for (const r of rows) { const w = productWord(r.product_name ?? ""); if (w) weight.set(w, (weight.get(w) ?? 0) + r.gmv); }
  const byWeight = [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
  const canon = new Map<string, string>();
  // Letters only (SKIN1004 / SKIN1005 are different lines, not a typo).
  const foldable = (x: string) => x.length >= 5 && /^[A-Z]+$/.test(x);
  for (const w of byWeight) canon.set(w, byWeight.find((x) => foldable(x) && foldable(w) && oneTypo(x, w)) ?? w);
  // A few words = sub-brands (KIYORA / GLUVERA). Many = each title starts with a design name (HARIKA: MARYSA,
  // MAHSURI, LUVITA…): not a "Produk", so the fixed text stays.
  if (new Set(canon.values()).size > MAX_LABELS) return new Map();
  // Latest day per account, then that day's labels.
  const latest = new Map<string, string>();
  for (const r of rows) { const k = nickKey(r.author_name); if (k && (latest.get(k) ?? "") < r.day) latest.set(k, r.day); }
  const sums = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const k = nickKey(r.author_name);
    if (!k || latest.get(k) !== r.day) continue;
    const w = canon.get(productWord(r.product_name ?? "")) ?? "";
    if (!w) continue;
    const m = sums.get(k) ?? new Map<string, number>();
    m.set(w, (m.get(w) ?? 0) + r.gmv);
    sums.set(k, m);
  }
  const out = new Map<string, string>();
  for (const [k, m] of sums) {
    const total = [...m.values()].reduce((s, v) => s + v, 0);
    const labels = [...m.entries()].filter(([, v]) => v >= total * 0.25).sort((a, b) => b[1] - a[1]).map(([w]) => w);
    if (labels.length) out.set(k, labels.slice(0, 3).join(" + "));
  }
  return out;
}

export const accountNickKey = nickKey;
