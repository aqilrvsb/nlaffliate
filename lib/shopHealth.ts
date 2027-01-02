import db from "@/lib/db";
import { MarketError, cached, friendly, shopCtx } from "@/lib/marketInsight";
import { readViolations } from "@/lib/shopViolations";
import { shopFetch } from "@/lib/tiktokShop";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Shop health, stock and TikTok charges for the Summary tab (permissions added to our Partner Center app 2 Jan 2027).
 * READ only: the "Product Basic" permission could also edit products; nothing here or elsewhere does.
 *   seller.account_health.read  /account_health/202612/seller…  score 0-1000. MY rules (read 2 Jan 2027): 200+ Healthy,
 *                               151-199 Needs attention, 150 and below = penalties on affiliate and campaigns.
 *   seller.product.basic        /product/202502/products/search  status + stock per SKU
 *   seller.finance.info         /finance/202309/statements       daily settlement totals; order ids are never read
 * A shop that has not reconnected since lacks these permissions: its numbers stay typed in by hand.
 */
export const HEALTH_SCOPE = "seller.account_health.read", PRODUCT_SCOPE = "seller.product.basic", FINANCE_SCOPE = "seller.finance.info";
export const HEALTHY_FROM = 200, LOW_STOCK = 10;
const KEY = "sum:health2", FEE_DAYS = 90;

export type ShopHealth = {
  score: number | null; status: string | null;
  /** Penalties in force now, from the violation records of the last 180 days, newest first. Most take no points (null). null = not read. */
  violations: { day: string; reason: string; points: number | null }[] | null;
  enforcements: { title: string; day: string; status: string }[] | null;
  /** Points earned by perfect orders, oldest first (they expire and are replaced about once a week). */
  awards: { day: string; points: number }[];
  products: { live: number; frozen: string[]; low: { title: string; sku: string; qty: number }[]; partial: boolean } | null;
  /**
   * What TikTok really kept in the last 90 days, as % of settled revenue: commission, transaction fee, affiliate commission,
   * programme fees and the shop's share of shipping. null = no permission, too little settled, or an implausible rate.
   */
  fees: { pct: number; from: string; to: string } | null;
  at: string;
};

const MYT = 8 * 3600_000;
const myt = (iso: unknown) => { const t = Date.parse(String(iso)); return Number.isFinite(t) ? new Date(t + MYT).toISOString().slice(0, 10) : ""; };
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const s = (v: unknown, n: number) => String(v ?? "").slice(0, n);

type Call = (path: string, query: Record<string, unknown>, body?: unknown) => Promise<any>;

/** Every page of a list, up to `max` pages; partial = more pages were left. */
async function pages(call: Call, path: string, query: Record<string, unknown>, key: string, max: number, body?: unknown) {
  const out: any[] = [];
  let token = "", partial = false;
  for (let i = 0; i < max; i++) {
    const d = await call(path, { ...query, ...(token ? { page_token: token } : {}) }, body);
    out.push(...arr(d?.[key]));
    token = s(d?.next_page_token, 2000);
    if (!token) return { out, partial };
    partial = i === max - 1;
  }
  return { out, partial };
}

async function readHealth(call: Call) {
  const now = Date.now(), from = iso(now - 180 * 86400_000), to = iso(now), H = "/account_health/202612/seller";
  const [r, enf, chg, rec] = await Promise.all([
    call(H, {}),
    pages(call, `${H}/enforcements`, { create_time_ge: from, create_time_le: to, page_size: 20 }, "enforcements", 3),
    pages(call, `${H}/score_changes`, { change_time_ge: from, change_time_le: to, page_size: 20 }, "score_changes", 8),
    readViolations((path, query) => call(path, query), 180, 3).catch((e) => { console.error("[shop health] violations", String(e?.message || e).slice(0, 200)); return null; }),
  ]);
  // A violation that was cancelled or has run out comes back as a later event pointing at the first one.
  const undone = new Set(chg.out.filter((c) => Number(c?.score_change) > 0 && c?.original_record_id).map((c) => String(c.original_record_id)));
  const score = Number(r?.score);
  return {
    score: r?.score != null && Number.isFinite(score) ? score : null, status: r?.health_status ? s(r.health_status, 60) : null,
    violations: rec ? rec.records.filter((v) => v.running).map((v) => ({ day: v.at.slice(0, 10), reason: [v.actions[0]?.title, v.reason].filter(Boolean).join(": "), points: null })) : chg.out.filter((c) => Number(c?.score_change) < 0 && c?.violation_ticket_id && !undone.has(String(c.record_id)))
      .map((c) => ({ day: myt(c.change_time), reason: s(c.reason, 160), points: Number(c.score_change) })),
    enforcements: enf.out.filter((e) => e?.status !== "CANCELED").flatMap((e) =>
      arr(e?.enforcement_actions).filter((a) => a?.status === "IN_PROGRESS" || a?.status === "PENDING").map((a) => ({ title: s(a.action_title || a.action_detail, 160), day: myt(a.start_time ?? e.create_time), status: s(a.status, 20) }))),
    awards: chg.out.filter((c) => Number(c?.score_change) > 0 && !c?.original_record_id && !c?.violation_ticket_id).map((c) => ({ day: myt(c.change_time), points: Number(c.score_change) })).reverse().slice(-8),
  };
}

async function readProducts(call: Call, sold: Set<string>) {
  const P = "/product/202502/products/search";
  const [live, frozen, off] = await Promise.all(["ACTIVATE", "FREEZE", "PLATFORM_DEACTIVATED"].map((status) => pages(call, P, { page_size: 100 }, "products", status === "ACTIVATE" ? 5 : 1, { status })));
  // Only products that sold in the last 30 days: an old SKU with no stock is not a problem to fix today.
  const low = live.out.filter((p) => sold.has(String(p?.id))).flatMap((p) =>
    arr(p?.skus).filter((k) => !k?.status_info?.status || k.status_info.status === "NORMAL").map((k) => ({
      title: s(p.title, 120), sku: s(k.seller_sku, 60), qty: arr(k.inventory).reduce((a, x) => a + (Number(x?.quantity) || 0), 0), has: arr(k.inventory).length > 0,
    }))).filter((k) => k.has && k.qty <= LOW_STOCK).sort((a, b) => a.qty - b.qty).map(({ has, ...k }) => k);
  return { live: live.out.length, frozen: [...frozen.out, ...off.out].map((p) => s(p?.title, 120)), low, partial: live.partial };
}

/** Above 45% something else (such as ads paid from the balance) is probably inside the fees: then the official rates are used instead. */
async function readFees(bid: number): Promise<ShopHealth["fees"]> {
  const day = (back: number) => new Date(Date.now() + MYT - back * 86400_000).toISOString().slice(0, 10), from = day(FEE_DAYS), to = day(1);
  const f = await shopFinance(bid, from, to);
  if (!f || f.revenue < 500) return null;
  const pct = Math.round((-(f.fee + f.shipping) / f.revenue) * 10_000) / 100;
  return pct > 0 && pct <= 45 ? { pct, from, to } : null;
}

/** Read again when the stored answer is older than `minutes`. null = the shop has not given these permissions. */
export async function shopHealth(bid: number, minutes = 180): Promise<ShopHealth | null> {
  const ctx = await shopCtx(bid);
  if (ctx.demo) return null;
  const have = new Set(ctx.scopes.split(/[\s,]+/)), h = have.has(HEALTH_SCOPE), p = have.has(PRODUCT_SCOPE);
  if (!h && !p) return null;
  return cached(bid, KEY, minutes, false, async () => {
    const sold = new Set((await db.prepare("SELECT DISTINCT product_id::text AS id FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND stat_date >= CURRENT_DATE - 30 AND gmv > 0").all<{ id: string }>(bid)).map((r) => r.id));
    const call: Call = (path, query, body) => shopFetch(path, { token: ctx.token, cipher: ctx.cipher, query, body, timeoutMs: 20_000 });
    return withTtContext(bid, "ui", 40_000, async () => {
      // One half failing must not hide the other; both failing is an error (nothing stored).
      const [a, b, c] = await Promise.allSettled([h ? readHealth(call) : Promise.resolve(null), p ? readProducts(call, sold) : Promise.resolve(null), readFees(bid)]);
      for (const x of [a, b, c]) if (x.status === "rejected") console.error("[shop health]", bid, String(x.reason?.message || x.reason).slice(0, 200));
      const A = a.status === "fulfilled" ? a.value : null, B = b.status === "fulfilled" ? b.value : null;
      if (!A && !B) throw friendly((a as PromiseRejectedResult).reason ?? (b as PromiseRejectedResult).reason);
      return { score: A?.score ?? null, status: A?.status ?? null, violations: A?.violations ?? null, enforcements: A?.enforcements ?? null, awards: A?.awards ?? [], products: B, fees: c.status === "fulfilled" ? c.value : null, at: new Date(Date.now() + MYT).toISOString().replace("T", " ").slice(0, 16) };
    });
  });
}

/** The stored answer only (no TikTok call), at most 3 days old. */
export async function storedHealth(bid: number): Promise<ShopHealth | null> {
  const r = await db.prepare("SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - interval '3 days'").get<{ data: ShopHealth }>(bid, KEY);
  return r?.data ?? null;
}

export type Finance = { from: string; to: string; n: number; revenue: number; fee: number; shipping: number; adjustment: number; settlement: number; partial: boolean };

/** TikTok's daily settlement statements added up, by the day TikTok settled (not the day of the order). null = no permission. */
export async function shopFinance(bid: number, from: string, to: string): Promise<Finance | null> {
  const ctx = await shopCtx(bid);
  if (ctx.demo || !ctx.scopes.includes(FINANCE_SCOPE)) return null;
  return cached(bid, `sum:fin:${from}:${to}`, 180, false, async () => {
    const ge = Date.parse(`${from}T00:00:00+08:00`) / 1000, lt = Date.parse(`${to}T00:00:00+08:00`) / 1000 + 86400;
    try {
      const { out, partial } = await withTtContext(bid, "ui", 40_000, () =>
        pages((path, query) => shopFetch(path, { token: ctx.token, cipher: ctx.cipher, query, timeoutMs: 25_000 }), "/finance/202309/statements",
          { statement_time_ge: ge, statement_time_lt: lt, sort_field: "statement_time", sort_order: "DESC", page_size: 100 }, "statements", 4));
      const sum = (k: string) => Math.round(out.reduce((a, x) => a + (Number(x?.[k]) || 0), 0) * 100) / 100;
      return { from, to, n: out.length, revenue: sum("revenue_amount"), fee: sum("fee_amount"), shipping: sum("shipping_cost_amount"), adjustment: sum("adjustment_amount"), settlement: sum("settlement_amount"), partial };
    } catch (e) {
      throw friendly(e);
    }
  });
}

export { MarketError };
