import db from "@/lib/db";
import { prevRange } from "@/lib/brandData";
import { addDays, nowMYT, ymd } from "@/lib/tiktokAds";
import { reportGate } from "@/lib/liveWaReport";
import { getMargin } from "@/lib/marginStore";
import { productPnl } from "@/lib/productCosts";
import { aovOf, breakEvenRoi, estProfit } from "@/lib/margin";
import { HEALTHY_FROM, storedHealth } from "@/lib/shopHealth";
import { KPIS, achieved, ragOf, type KpiRag, type KpiUnit } from "@/lib/summaryKpis";
import type { TFn } from "@/lib/i18n";

/**
 * Summary tab: one brand, one date range, scored on NL Team's 11 pillars (P0–P10, pillar-audit playbook). Database only.
 *
 * Every issue comes from a fixed rule below (RULES) — nothing is guessed or written by an AI. Comparisons use
 * full days only: today is still running, so a range that ends today is compared up to yesterday, and "today"
 * alone compares its finished hours with the same hours yesterday.
 * What TikTok gives no data for (account health, violations…) is listed as not checked, never as fine.
 */

export const RULES = {
  drop_pct: 20, product_drop_pct: 50, product_min_rm: 1000,
  refund_pct: 15, return_pct: 10, dead_live_hours: 2,
  off_min_rm: 300, off_sale_days: 7,
  // Playbook red flags: seller video < 5% of GMV, one account > 60% of a channel, > 50% affiliate LIVEs with no sales.
  seller_video_pct: 5, one_person_pct: 60, empty_live_pct: 50, share_min_rm: 1000, empty_min_lives: 10,
} as const;

export type Sev = "tinggi" | "sederhana" | "peluang";
/** Pillar code; "GMV" = the whole shop, not one pillar. */
export type Area = "P0" | "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7" | "P8" | "P9" | "P10" | "GMV";
/** red/amber = worst issue found; green = data complete and no issue; part = only some of it can be checked, no issue there; none = no data. */
export type Rag = "red" | "amber" | "green" | "part" | "none";
export type Pillar = { code: Area; name: string; rag: Rag; main: string; rows: [string, string][]; missing: string | null; tab: string;
  /** set = at least one KPI has a target and a number, so the colour follows NL Team's rule; otherwise it is provisional. */
  set: boolean; kpis: KpiState[] };
export type KpiState = { code: string; label: string; unit: KpiUnit; lower: boolean; manual: boolean; where: string | null; value: number | null; day: string | null; target: number | null; suggest: number | null; pct: number | null; rag: KpiRag };
export type Issue = { sev: Sev; area: Area; title: string; detail: string; action: string; tab: string };
type Cmp = { cur: number; prev: number } | null;

const n = (v: unknown) => Number(v) || 0;
const rm = (v: number) => `RM${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: number) => Math.round(n(v)).toLocaleString("en-US");
const dm = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
/** % change, or null when there is nothing to compare with. */
export const change = (c: Cmp) => (c && c.prev > 0 ? ((c.cur - c.prev) / c.prev) * 100 : null);

const SHOP = "(SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1)";

async function shopTotals(bid: number, from: string, to: string) {
  const r = await db
    .prepare(
      `SELECT COUNT(*)::int AS days, SUM(gmv)::float8 AS gmv, SUM(orders)::float8 AS orders, SUM(customers)::float8 AS customers,
              SUM(visitors)::float8 AS visitors, SUM(refunds)::float8 AS refunds, SUM(cancellations_returns)::float8 AS returns,
              SUM(live_gmv)::float8 AS live_gmv, SUM(video_gmv)::float8 AS video_gmv, SUM(card_gmv)::float8 AS card_gmv,
              SUM(creator_live_gmv)::float8 AS aff_live, SUM(creator_video_gmv)::float8 AS aff_video, SUM(affiliate_card_gmv)::float8 AS aff_card, SUM(seller_video_gmv)::float8 AS own_video,
              SUM(product_impressions)::float8 AS impressions, SUM(product_clicks)::float8 AS clicks
         FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date`
    )
    .get<Record<string, number | null>>(bid, bid, from, to);
  const o = Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, n(v)])) as Record<string, number>;
  return { ...o, aff: o.aff_live + o.aff_video + o.aff_card } as Record<
    "days" | "gmv" | "orders" | "customers" | "visitors" | "refunds" | "returns" | "live_gmv" | "video_gmv" | "card_gmv"
    | "own_video" | "aff_live" | "aff_video" | "aff_card" | "impressions" | "clicks" | "aff", number>;
}

async function adTotals(bid: number, from: string, to: string) {
  const rows = await db
    .prepare(
      `SELECT promotion_type AS type, SUM(cost)::float8 AS spend, SUM(gross_revenue)::float8 AS gmv, SUM(orders)::float8 AS orders
         FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1`
    )
    .all<{ type: string; spend: number; gmv: number; orders: number }>(bid, from, to);
  const tt = await db
    .prepare("SELECT SUM(spend)::float8 AS spend, SUM(shop_gross_revenue)::float8 AS gmv FROM tiktok_ttam_daily WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date")
    .get<{ spend: number | null; gmv: number | null }>(bid, from, to);
  const of = (type: string) => { const r = rows.find((x) => x.type === type); return { spend: n(r?.spend), gmv: n(r?.gmv) }; };
  const live = of("LIVE"), product = of("PRODUCT"), ttam = { spend: n(tt?.spend), gmv: n(tt?.gmv) };
  return { live, product, ttam, gmax: { spend: live.spend + product.spend, gmv: live.gmv + product.gmv }, spend: live.spend + product.spend + ttam.spend };
}

/** LIVE sessions started in the range: hours per day summed over every account; one still on air counts up to now. */
async function liveRows(bid: number, from: string, to: string) {
  return db
    .prepare(
      `SELECT to_char(stat_date, 'YYYY-MM-DD') AS day, account_type AS type, COALESCE(creator_username, creator_nickname, '?') AS acc,
              to_char(started_at, 'DD/MM HH24:MI') AS start, gmv::float8 AS gmv,
              GREATEST(0, EXTRACT(EPOCH FROM (CASE WHEN ended_at IS NOT NULL THEN ended_at
                WHEN started_at > (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '24 hours' THEN now() AT TIME ZONE 'Asia/Kuala_Lumpur'
                ELSE started_at END) - started_at) / 3600)::float8 AS hours,
              (ended_at IS NULL) AS open
         FROM tiktok_shop_lives WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date`
    )
    .all<{ day: string; type: string; acc: string; start: string; gmv: number; hours: number; open: boolean }>(bid, bid, from, to);
}

export async function dailySummary(bid: number, from: string, to0: string, t: TFn) {
  const today = ymd(nowMYT()), yest = addDays(today, -1);
  const to = to0 > today ? today : to0;
  const onlyToday = from === today;
  // Full days of the range, and the same number of days just before it.
  const doneTo = to < today ? to : yest;
  const [pf, pt] = prevRange(from, doneTo < from ? from : doneTo);

  const shop = await shopTotals(bid, from, to);
  const done = onlyToday ? null : to < today ? shop : await shopTotals(bid, from, doneTo);
  const prev = onlyToday ? null : await shopTotals(bid, pf, pt);
  // Days missing on either side (history not that far back) = no comparison rather than a false drop.
  const fair = !!done && !!prev && prev.days > 0 && prev.days >= done.days;
  const cmp = (k: "gmv" | "orders" | "visitors" | "aff" | "card_gmv" | "live_gmv" | "video_gmv"): Cmp => (fair ? { cur: done![k], prev: prev![k] } : null);

  let gmvCmp = cmp("gmv"), cmpNote = fair ? t("hari penuh {a}–{b} berbanding {c}–{d}", { a: dm(from), b: dm(doneTo), c: dm(pf), d: dm(pt) }) : "";
  if (onlyToday) {
    const h = await db
      .prepare(
        `WITH x AS (SELECT stat_date, hour, gmv FROM tiktok_shop_hourly WHERE brand_user_id = ? AND shop_id = ${SHOP} AND hour >= 0 AND stat_date IN (?::date, ?::date)),
              m AS (SELECT LEAST((SELECT MAX(hour) FROM x WHERE stat_date = ?::date), ?::int) AS h)
         SELECT (SELECT h FROM m) AS h, SUM(gmv) FILTER (WHERE stat_date = ?::date)::float8 AS cur, SUM(gmv) FILTER (WHERE stat_date = ?::date)::float8 AS prev
           FROM x WHERE hour <= (SELECT h FROM m)`
      )
      .get<{ h: number | null; cur: number | null; prev: number | null }>(bid, bid, today, yest, today, nowMYT().getUTCHours() - 1, today, yest);
    if (h?.h != null && h.h >= 0 && h.cur != null && h.prev != null) {
      gmvCmp = { cur: n(h.cur), prev: n(h.prev) };
      cmpNote = t("sampai jam {h}:00 berbanding semalam pada waktu sama", { h: h.h + 1 });
    }
  }

  const ads = await adTotals(bid, from, to);
  const adsDone = onlyToday || to < today ? ads : await adTotals(bid, from, doneTo);
  const lives = await liveRows(bid, from, to);
  const doneDays = onlyToday ? 0 : Math.round((Date.parse(doneTo) - Date.parse(from)) / 86400_000) + 1;
  const hours = lives.reduce((a, r) => a + n(r.hours), 0);
  const hoursDone = lives.filter((r) => r.day <= doneTo).reduce((a, r) => a + n(r.hours), 0);
  const own = lives.filter((r) => r.type !== "AFFILIATE_ACCOUNTS").reduce((a, r) => a + n(r.hours), 0);
  const dead = lives.filter((r) => !r.open && n(r.hours) >= RULES.dead_live_hours && n(r.gmv) <= 0);

  // Videos: TikTok publishes them days late, so the newest day that exists is part of the answer.
  const vTo = (await db.prepare(`SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ${SHOP}`).get<{ d: string | null }>(bid, bid))?.d ?? null;
  const vEnd = vTo && vTo < doneTo ? vTo : doneTo;
  const video = vTo && vEnd >= from
    ? await db
        .prepare(
          `SELECT COUNT(DISTINCT video_id) FILTER (WHERE posted_at >= ?::date AND posted_at < ?::date + 1)::int AS fresh,
                  COUNT(DISTINCT video_id) FILTER (WHERE gmv > 0)::int AS selling, COUNT(DISTINCT creator_username)::int AS creators, SUM(views)::float8 AS views
             FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date`
        )
        .get<{ fresh: number; selling: number; creators: number; views: number | null }>(from, vEnd, bid, bid, from, vEnd)
    : null;
  const vDays = video ? Math.round((Date.parse(vEnd) - Date.parse(from)) / 86400_000) + 1 : 0;

  const vTop = video
    ? await db
        .prepare(
          `SELECT creator_username AS acc, SUM(gmv)::float8 AS gmv, (SUM(SUM(gmv)) OVER ())::float8 AS total FROM tiktok_shop_video_daily
            WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1 ORDER BY 2 DESC NULLS LAST LIMIT 1`
        )
        .get<{ acc: string | null; gmv: number | null; total: number | null }>(bid, bid, from, vEnd)
    : null;
  const days = await db
    .prepare(`SELECT to_char(stat_date, 'YYYY-MM-DD') AS day, gmv::float8 AS gmv FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date`)
    .all<{ day: string; gmv: number }>(bid, bid, from, doneTo);

  const prods = await db
    .prepare(
      `SELECT product_id AS id, MAX(title) AS title, SUM(gmv) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date)::float8 AS gmv,
              SUM(gmv) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date)::float8 AS done, SUM(gmv) FILTER (WHERE stat_date BETWEEN ?::date AND ?::date)::float8 AS prev
         FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date BETWEEN ?::date AND ?::date AND gmv > 0 GROUP BY 1`
    )
    .all<{ id: string; title: string | null; gmv: number | null; done: number | null; prev: number | null }>(from, to, from, doneTo, pf, pt, bid, bid, pf < from ? pf : from, to);
  const top = prods.filter((p) => n(p.gmv) > 0).sort((a, b) => n(b.gmv) - n(a.gmv)).slice(0, 5).map((p) => ({ title: p.title ?? p.id, gmv: n(p.gmv) }));
  const falling = fair
    ? prods.filter((p) => n(p.prev) >= RULES.product_min_rm && n(p.done) <= n(p.prev) * (1 - RULES.product_drop_pct / 100)).sort((a, b) => n(b.prev) - n(b.done) - (n(a.prev) - n(a.done))).slice(0, 3)
    : [];
  // A product that was selling and whose listing is off now (frozen by TikTok, switched off by the seller, sold out):
  // TikTok's reason is not in this data. Only for a range that reaches today or yesterday: the status is today's.
  const off = to >= yest
    ? await db
        .prepare(
          `WITH p AS (
             SELECT product_id, (array_agg(title ORDER BY stat_date DESC))[1] AS title, (array_agg(listing_status ORDER BY stat_date DESC))[1] AS status,
                    SUM(gmv)::float8 AS gmv, MAX(stat_date) FILTER (WHERE gmv > 0) AS last_sale
               FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND stat_date >= ?::date - 14 GROUP BY 1)
           SELECT title, gmv, to_char(last_sale, 'YYYY-MM-DD') AS last_sale FROM p
            WHERE status = 'INACTIVE' AND gmv >= ? AND last_sale >= ?::date - ?::int ORDER BY gmv DESC LIMIT 10`
        )
        .all<{ title: string | null; gmv: number; last_sale: string }>(bid, bid, today, RULES.off_min_rm, today, RULES.off_sale_days)
    : [];

  const targets = new Map((await db.prepare("SELECT code, target::float8 AS target FROM brand_summary_kpis WHERE brand_user_id = ?").all<{ code: string; target: number }>(bid)).map((r) => [r.code, r.target]));
  const target = { live_hours: targets.get("live_hours") ?? null, new_videos: targets.get("new_videos") ?? null };
  // Typed-in numbers: the newest one not after the range and at most 31 days old.
  const manual = new Map(
    (await db
      .prepare(
        `SELECT DISTINCT ON (code) code, value::float8 AS value, to_char(day, 'YYYY-MM-DD') AS day FROM brand_summary_manual
          WHERE brand_user_id = ? AND day BETWEEN ?::date - 31 AND ?::date ORDER BY code, day DESC`
      )
      .all<{ code: string; value: number; day: string }>(bid, to, to)).map((r) => [r.code, r])
  );
  const ownFollow = await db
    .prepare(`SELECT COUNT(new_followers)::int AS lives, COALESCE(SUM(new_followers), 0)::int AS followers FROM tiktok_shop_lives WHERE brand_user_id = ? AND shop_id = ${SHOP} AND account_type <> 'AFFILIATE_ACCOUNTS' AND stat_date BETWEEN ?::date AND ?::date`)
    .get<{ lives: number; followers: number }>(bid, bid, from, to);
  const gate = await reportGate(bid);
  const margin = await getMargin(bid);
  const aov = aovOf(shop.gmv, shop.orders);
  // Real product costs (Profile → Modal produk) beat the one average margin once they cover the shop's sales.
  // The break-even ROI stays on the margin: GMV Max counts GMV differently from the shop, so it cannot come from shop sales.
  const pnl = shop.days ? await productPnl(bid, from, to, { gmv: shop.gmv, orders: shop.orders }, ads.spend) : null;
  const even = margin ? breakEvenRoi(margin, aov) : null;
  const profit = pnl?.full ? pnl.net : margin && shop.days ? estProfit(margin, shop.gmv, shop.orders, ads.spend) : null;
  const roi = ads.gmax.spend > 0 ? ads.gmax.gmv / ads.gmax.spend : null;

  const issues: Issue[] = [];
  const add = (sev: Sev, area: Area, tab: string, title: string, detail: string, action: string) => issues.push({ sev, area, tab, title, detail, action });
  if (gate.shop) add("tinggi", "P9", "sambungan", t("TikTok Shop (Seller Center) tak bersambung"), t("Angka kedai di bawah tiada atau tak dikemas kini."), t("Sambung di tab Sambungan."));
  if (gate.ads) add("tinggi", "P9", "sambungan", t("TikTok Ads (GMV Max) tak bersambung"), t("Angka iklan di bawah tiada atau tak dikemas kini."), t("Sambung di tab Sambungan."));
  for (const p of off)
    add("tinggi", "P0", "kedai-produk", t("Produk laris kini tak aktif: {p}", { p: p.title ?? "?" }),
      t("Jualan {v} dalam 14 hari, jualan terakhir {d}.", { v: rm(p.gmv), d: dm(p.last_sale) }),
      t("Buka Seller Center → Products dan semak sebabnya: dibekukan TikTok, dimatikan sendiri atau stok habis."));
  // Read from TikTok when the shop has given the permission; the typed-in number is then not used.
  const health = await storedHealth(bid), hDay = health?.at.slice(0, 10) ?? null, hp = health?.products ?? null;
  const fromShop: Record<string, number | null> = {
    health_score: health?.score ?? null, violation: health?.violations ? health.violations.length : null,
    low_stock: hp ? hp.low.length : null, frozen: hp ? hp.frozen.length : null,
  };
  if (health?.violations?.length)
    add("tinggi", "P0", "summary", t("{n} violation aktif", { n: num(health.violations.length) }), health.violations.slice(0, 3).map((v) => `${dm(v.day)}: ${v.reason}${v.points ? ` (${v.points})` : ""}`).join(" · "), t("Selesaikan atau buat rayuan dalam Seller Center → Account Health sebelum tambah iklan dan LIVE."));
  for (const e of health?.enforcements ?? [])
    add("tinggi", "P0", "summary", t("Kedai dikenakan sekatan: {x}", { x: e.title }), t("Bermula {d}.", { d: dm(e.day) }), t("Buka Seller Center → Account Health untuk lihat tempoh dan cara rayuan."));
  if (health?.score != null && health.score < HEALTHY_FROM + 30) {
    const aw = health.awards, sink = aw.length > 1 && aw[aw.length - 1].points < aw[0].points ? ` ${t("Mata ganjaran order turun {a} → {b}.", { a: aw[0].points, b: aw[aw.length - 1].points })}` : "";
    add(health.score < HEALTHY_FROM ? "tinggi" : "sederhana", "P0", "summary", health.score < HEALTHY_FROM ? t("Markah kesihatan akaun rendah: {n}", { n: health.score }) : t("Markah kesihatan akaun hampir jatuh: {n}", { n: health.score }),
      t("Paras sihat TikTok ialah 200. Pada 150 ke bawah, kedai disekat daripada affiliate dan kempen.") + sink, t("Elak violation baru dan pastikan order dihantar cepat tanpa batal atau refund, supaya mata ganjaran naik semula."));
  }
  if (hp?.frozen.length) add("tinggi", "P1", "kedai-produk", t("{n} produk dibekukan atau dimatikan TikTok", { n: num(hp.frozen.length) }), hp.frozen.slice(0, 3).join(" · "), t("Buka Seller Center → Products dan baiki sebab yang TikTok tulis."));
  if (hp?.low.length) add("sederhana", "P1", "kedai-produk", t("{n} SKU hampir habis stok", { n: num(hp.low.length) }), hp.low.slice(0, 4).map((x) => `${x.title.slice(0, 50)}${x.sku ? ` (${x.sku})` : ""}: ${x.qty}`).join(" · "), t("Tambah stok sebelum LIVE dan iklan seterusnya. Kiraan: 10 unit ke bawah, produk yang ada jualan 30 hari ini."));
  const viol = health?.violations ? undefined : manual.get("violation");
  if (viol && viol.value > 0) add("tinggi", "P0", "summary", t("{n} violation aktif", { n: num(viol.value) }), t("Diisi daripada Seller Center pada {d}.", { d: dm(viol.day) }), t("Selesaikan atau buat rayuan dalam Seller Center → Account Health sebelum tambah iklan dan LIVE."));
  const fall = (c: Cmp) => { const p = change(c); return p != null && p <= -RULES.drop_pct ? Math.abs(p).toFixed(0) : null; };
  const g = fall(gmvCmp);
  if (g) add("tinggi", "GMV", "overall", t("GMV kedai turun {p}%", { p: g }), `${rm(gmvCmp!.cur)} ← ${rm(gmvCmp!.prev)} · ${cmpNote}`, t("Lihat bahagian mana yang turun di bawah: LIVE, video, product card atau affiliate."));
  const parts: [Area, string, Cmp, string, string][] = [
    ["P3", "live-organik", cmp("live_gmv"), t("Jualan LIVE"), t("Semak jam LIVE, host dan akaun yang berhenti LIVE.")],
    ["P2", "kedai-video", cmp("video_gmv"), t("Jualan video"), t("Semak video yang dulu laris dan tambah video baru untuk produk itu.")],
    ["P1", "product-card", cmp("card_gmv"), t("Jualan product card"), t("Semak gambar utama, tajuk, harga dan promosi produk teratas.")],
    ["P5", "affiliate-report", cmp("aff"), t("Jualan affiliate"), t("Hubungi affiliate teratas yang berhenti menjual dan semak komisen serta sample.")],
  ];
  for (const [area, tab, c, name, act] of parts) {
    const p = fall(c);
    if (p && c!.prev >= RULES.product_min_rm) add("sederhana", area, tab, t("{n} turun {p}%", { n: name, p }), `${rm(c!.cur)} ← ${rm(c!.prev)} · ${cmpNote}`, act);
  }
  if (target.live_hours && doneDays > 0 && hoursDone / doneDays < target.live_hours)
    add("sederhana", "P3", "live-organik", t("Jam LIVE tak cukup"), t("Purata {a} jam sehari, sasaran {b} jam.", { a: (hoursDone / doneDays).toFixed(1), b: target.live_hours }), t("Tambah slot LIVE atau akaun."));
  // Affiliate LIVEs are judged as a share (many creators, many empty rooms); the brand's own LIVEs one by one.
  const isAff = (r: { type: string }) => r.type === "AFFILIATE_ACCOUNTS";
  const deadText = (rows: typeof lives) => [...rows].sort((a, b) => b.hours - a.hours).slice(0, 4).map((r) => `@${r.acc} ${r.start} (${r.hours.toFixed(1)}j)`).join(" · ");
  const ownDead = dead.filter((r) => !isAff(r)), affDead = dead.filter(isAff);
  const affLives = lives.filter((r) => isAff(r) && !r.open), affEmpty = affLives.filter((r) => n(r.gmv) <= 0);
  const emptyPct = affLives.length >= RULES.empty_min_lives ? (affEmpty.length / affLives.length) * 100 : null;
  if (ownDead.length)
    add("sederhana", "P3", "live-organik", t("{n} LIVE {h} jam ke atas tanpa jualan", { n: ownDead.length, h: RULES.dead_live_hours }), deadText(ownDead), t("Semak host, produk yang dipin dan harga sebelum LIVE seterusnya."));
  if (emptyPct != null && emptyPct > RULES.empty_live_pct)
    add("sederhana", "P5", "live-organik", t("{p}% LIVE affiliate tanpa jualan", { p: emptyPct.toFixed(0) }),
      t("{a} daripada {b} LIVE.", { a: num(affEmpty.length), b: num(affLives.length) }) + (affDead.length ? ` ${t("Paling lama:")} ${deadText(affDead)}` : ""), t("Beri brief dan skrip kepada creator ini, atau kurangkan creator yang tak menjual."));
  // One account carrying a whole channel.
  const byAcc = new Map<string, { gmv: number; hours: number; lives: number }>();
  for (const r of lives) { const x = byAcc.get(r.acc) ?? { gmv: 0, hours: 0, lives: 0 }; x.gmv += n(r.gmv); x.hours += n(r.hours); x.lives++; byAcc.set(r.acc, x); }
  const accs = [...byAcc].map(([acc, x]) => ({ acc, ...x })).sort((a, b) => b.gmv - a.gmv);
  const liveSum = accs.reduce((a, x) => a + x.gmv, 0);
  // Session rows can add up to less than the shop's own LIVE / video total: divide by the larger, so a share is never overstated.
  const liveAll = Math.max(liveSum, shop.live_gmv), videoAll = Math.max(n(vTop?.total), vEnd >= to ? shop.video_gmv : 0);
  const topLive = accs[0] && liveAll >= RULES.share_min_rm ? { acc: accs[0].acc, pct: (accs[0].gmv / liveAll) * 100 } : null;
  const topVideo = vTop?.acc && videoAll >= RULES.share_min_rm ? { acc: vTop.acc, pct: (n(vTop.gmv) / videoAll) * 100 } : null;
  for (const [x, name] of [[topLive, "LIVE"], [topVideo, "video"]] as const)
    if (x && x.pct > RULES.one_person_pct)
      add("sederhana", "P10", x === topLive ? "ranking" : "kedai-video", t("Terlalu bergantung pada satu akaun {c}", { c: name }), t("@{a} bawa {p}% jualan {c}.", { a: x.acc, p: x.pct.toFixed(0), c: name }), t("Latih host atau creator simpanan supaya jualan tak jatuh bila akaun ini berhenti."));
  const ownVideoPct = shop.gmv >= RULES.share_min_rm ? (shop.own_video / shop.gmv) * 100 : null;
  if (ownVideoPct != null && ownVideoPct < RULES.seller_video_pct)
    add("sederhana", "P2", "kedai-video", t("Video akaun sendiri hanya {p}% GMV", { p: ownVideoPct.toFixed(1) }), t("{a} daripada GMV {b}. Penanda playbook: 5% ke atas.", { a: rm(shop.own_video), b: rm(shop.gmv) }), t("Tambah video di akaun brand, bukan harap pada affiliate sahaja."));
  if (target.new_videos && video && video.fresh / vDays < target.new_videos)
    add("sederhana", "P2", "kedai-video", t("Video baru tak cukup"), t("Purata {a} video sehari, sasaran {b}. Data video sampai {d}.", { a: (video.fresh / vDays).toFixed(1), b: target.new_videos, d: dm(vEnd) }), t("Tambah video sendiri atau minta affiliate pos."));
  for (const p of falling)
    add("sederhana", "P1", "kedai-produk", t("Produk turun: {p}", { p: p.title ?? p.id }), `${rm(n(p.done))} ← ${rm(n(p.prev))} · ${cmpNote}`, t("Semak stok, harga, promosi dan video produk ini."));
  if (shop.gmv > 0 && (shop.refunds / shop.gmv) * 100 >= RULES.refund_pct)
    add("sederhana", "P0", "overall", t("Refund tinggi: {p}% daripada GMV", { p: ((shop.refunds / shop.gmv) * 100).toFixed(0) }), t("Refund {a} daripada GMV {b}. Boleh termasuk order batal dan COD gagal.", { a: rm(shop.refunds), b: rm(shop.gmv) }), t("Semak sebab refund dalam Seller Center → Orders → Manage returns."));
  if (shop.orders >= 20 && (shop.returns / shop.orders) * 100 >= RULES.return_pct)
    add("sederhana", "P0", "overall", t("Batal & return tinggi: {p}% daripada order", { p: ((shop.returns / shop.orders) * 100).toFixed(0) }), t("{a} daripada {b} order.", { a: num(shop.returns), b: num(shop.orders) }), t("Semak lambat pos, stok habis dan alasan pembeli dalam Seller Center → Orders."));
  const doneRoi = adsDone.gmax.spend >= 100 ? adsDone.gmax.gmv / adsDone.gmax.spend : null;
  if (even && doneRoi != null && doneRoi < even)
    add("tinggi", "P4", "gmv-reports", t("Iklan GMV Max di bawah pulang modal"), t("ROI {a}, pulang modal anggaran {b}. Spend {c}.", { a: doneRoi.toFixed(2), b: even.toFixed(2), c: rm(adsDone.gmax.spend) }), t("Kurangkan bajet kempen ROI rendah dan semak sasaran ROI."));
  const up = change(gmvCmp);
  if (up != null && up >= RULES.drop_pct) add("peluang", "GMV", "overall", t("GMV kedai naik {p}%", { p: up.toFixed(0) }), `${rm(gmvCmp!.cur)} ← ${rm(gmvCmp!.prev)} · ${cmpNote}`, t("Kekalkan apa yang berjalan; pastikan stok produk teratas cukup."));
  const order = { tinggi: 0, sederhana: 1, peluang: 2 };

  // Campaign days: double dates (1.1 … 12.12) and payday (25th), against the other days of the range.
  const mega = days.filter((d) => d.day.slice(5, 7) === d.day.slice(8, 10) || d.day.slice(8, 10) === "25");
  const rest = days.filter((d) => !mega.includes(d));
  const avg = (x: { gmv: number }[]) => (x.length ? x.reduce((a, d) => a + n(d.gmv), 0) / x.length : 0);
  const lift = mega.length && rest.length >= 3 && avg(rest) > 0 ? (avg(mega) / avg(rest) - 1) * 100 : null;
  if (lift != null && lift <= 0) add("sederhana", "P7", "overall", t("Hari kempen tak naikkan jualan"), t("Purata {a} pada {d}, hari lain {b}.", { a: rm(avg(mega)), b: rm(avg(rest)), d: mega.map((d) => dm(d.day)).join(", ") }), t("Daftar kempen TikTok lebih awal, sediakan voucher dan tambah slot LIVE pada hari itu."));
  if (!margin && !pnl) add("sederhana", "P9", "profile", t("Margin belum diisi"), t("Tanpa margin, sistem tak boleh kira untung dan ROI pulang modal."), t("Isi modal setiap produk di Profil."));
  const losing = (pnl?.lines ?? []).filter((l) => l.before_ads < 0 && l.price >= 1) /* below RM1 = a free gift */.sort((a, b) => a.before_ads - b.before_ads);
  if (losing.length) add("tinggi", "P1", "profile", t("{n} produk rugi walaupun tanpa iklan", { n: num(losing.length) }), losing.slice(0, 3).map((l) => `${l.title.slice(0, 50)}: ${rm(l.before_ads)} (${rm(l.price)} / ${t("modal")} ${rm(l.cost)})`).join(" · "), t("Naikkan harga, tukar bundle atau hentikan iklan untuk produk ini. Semak juga modal yang diisi di Profil."));
  if (pnl?.net != null && pnl.net < 0) add("tinggi", "P4", "gmv-reports", t("Kedai rugi selepas iklan: {v}", { v: rm(pnl.net) }), t("Untung sebelum iklan {a}, kos iklan {b}.", { a: rm(pnl.before_ads), b: rm(pnl.ads) }), t("Kurangkan iklan yang ROI di bawah pulang modal, atau naikkan nilai order."));
  issues.sort((a, b) => order[a.sev] - order[b.sev]);

  const hasShop = shop.days > 0, pc = (v: number, of: number) => (of > 0 ? `${((v / of) * 100).toFixed(1)}%` : "—");
  const h1 = (v: number) => t("{h} jam", { h: v.toFixed(1) });
  const noShop = gate.shop ? t("TikTok Shop (Seller Center) tak bersambung") : t("Tiada data kedai untuk tarikh ini.");
  /** full = every main KPI of the pillar is in our data, so "no issue" may be shown green. */
  const auto: Record<string, number | null> = {
    cancel_rate: shop.orders > 0 ? (shop.returns / shop.orders) * 100 : null, aov, own_video: shop.gmv > 0 ? (shop.own_video / shop.gmv) * 100 : null,
    new_videos: video ? video.fresh / vDays : null, gmv_hour: hours >= 1 ? liveSum / hours : null, live_hours: doneDays ? hoursDone / doneDays : null,
    roi, tacos: shop.gmv > 0 && ads.spend > 0 ? (ads.spend / shop.gmv) * 100 : null, aff_share: shop.gmv > 0 ? (shop.aff / shop.gmv) * 100 : null,
    aff_selling: affLives.length ? (1 - affEmpty.length / affLives.length) * 100 : null, campaign_lift: lift,
    top_share: topLive || topVideo ? Math.max(topLive?.pct ?? 0, topVideo?.pct ?? 0) : null,
  };
  const kpisOf = (code: Area): KpiState[] => KPIS.filter((k) => k.pillar === code).map((k) => {
    const m = manual.get(k.code), own = fromShop[k.code] ?? null, typed = !!k.manual && own == null, value = own ?? (k.manual ? m?.value ?? null : auto[k.code] ?? null), tg = targets.get(k.code) ?? null, pct = achieved(k, value, tg);
    return { code: k.code, label: t(k.label), unit: k.unit, lower: !!k.lower, manual: typed, where: k.where ?? null, value, day: typed ? m?.day ?? null : null, target: tg, suggest: k.suggest ?? null, pct, rag: ragOf(pct) };
  });
  const pillar = (code: Area, name: string, tab: string, has: boolean, full: boolean, rows: [string, string][], missing: string | null, none = noShop): Pillar => {
    const mine = issues.filter((i) => i.area === code && i.sev !== "peluang");
    const kpis = kpisOf(code), scored = kpis.filter((k) => k.rag !== "none");
    // With targets: the worst KPI decides. A warning sign is then only listed, except a serious one (violation,
    // frozen product, broken connection), which is red whatever the numbers.
    const worst = [...scored].sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0))[0];
    const serious = mine.find((i) => i.sev === "tinggi");
    const rag: Rag = serious ? "red" : worst ? (worst.rag as Rag) : mine[0] ? "amber" : !has ? "none" : full ? "green" : "part";
    const main = serious?.title ?? (worst && worst.rag !== "green" ? t("{k}: {p}% daripada target", { k: worst.label, p: Math.round(worst.pct ?? 0) }) : mine[0]?.title)
      ?? (worst ? t("Capai target") : !has ? none : full ? t("Tiada isu dikesan") : t("Tiada isu pada bahagian yang boleh disemak"));
    return { code, name, tab, rag, rows: has ? rows : [], missing, set: scored.length > 0, kpis, main };
  };
  const roiOf = (a: { spend: number; gmv: number }) => (a.spend > 0 ? `${rm(a.spend)} · ROI ${(a.gmv / a.spend).toFixed(2)}` : rm(0));
  const kol = accs.filter((x) => x.hours >= 1 && x.gmv > 0 && lives.some((r) => r.acc === x.acc && isAff(r))).map((x) => ({ ...x, ph: x.gmv / x.hours })).sort((a, b) => b.ph - a.ph).slice(0, 5);
  const pillars: Pillar[] = [
    pillar("P0", "Shop Ops & Health", "overall", hasShop, false, [
      [t("Batal & return"), `${num(shop.returns)} (${pc(shop.returns, shop.orders)})`], ["Refund", `${rm(shop.refunds)} (${pc(shop.refunds, shop.gmv)})`], [t("Produk laris tak aktif"), num(off.length)],
      ...(health?.score != null ? [[t("Markah kesihatan akaun"), `${num(health.score)} / 1,000 · ${health.status ?? ""}`], [t("Violation aktif"), num(health.violations?.length ?? 0)], [t("Sekatan sedang berjalan"), num(health.enforcements?.length ?? 0)]] as [string, string][] : []),
    ], health?.score != null ? t("Data Account Health dibaca {d}. Warning, rating kedai, balasan chat dan kelajuan pos: semak dalam Seller Center.", { d: dm(hDay!) }) : t("Sambung semula TikTok Shop di tab Sambungan supaya markah kesihatan, violation dan stok diisi sendiri. Warning, rating kedai, balasan chat dan kelajuan pos: semak dalam Seller Center.")),
    pillar("P1", "Product & Offer", "kedai-produk", hasShop, false, [
      [t("Purata nilai order"), aov ? rm(aov) : "—"], [t("Jualan product card"), `${rm(shop.card_gmv)} (${pc(shop.card_gmv, shop.gmv)})`], [t("Klik produk"), `${num(shop.clicks)} (CTR ${pc(shop.clicks, shop.impressions)})`],
      ...(pnl ? [[t("Untung sebelum iklan"), `${rm(pnl.before_ads)} (${pc(pnl.before_ads, pnl.gmv)})`], [t("Modal produk"), rm(pnl.cogs)]] as [string, string][] : []),
      ...(hp ? [[t("Produk aktif"), `${num(hp.live)}${hp.partial ? "+" : ""}`], [t("SKU hampir habis stok"), num(hp.low.length)], [t("Produk dibekukan"), num(hp.frozen.length)]] as [string, string][] : []),
      ...top.map((p, i) => [`${i + 1}. ${p.title}`, `${rm(p.gmv)} (${pc(p.gmv, shop.gmv)})`] as [string, string]),
    ], hp ? (pnl ? t("Ladder harga dan claim pada listing belum ada dalam sistem.") : t("Ladder harga, COGS setiap SKU dan claim pada listing belum ada dalam sistem.")) : t("Ladder harga, COGS setiap SKU, baki stok dan claim pada listing belum ada dalam sistem.")),
    pillar("P2", "Content Creative", "kedai-video", hasShop, !!video, [
      [t("Jualan video"), `${rm(shop.video_gmv)} (${pc(shop.video_gmv, shop.gmv)})`], [t("Jualan video akaun sendiri"), `${rm(shop.own_video)} (${pc(shop.own_video, shop.gmv)})`],
      ...(video ? [[t("Video baru"), `${num(video.fresh)} (${t("purata {n} sehari", { n: (video.fresh / vDays).toFixed(1) })})`], [t("Video ada jualan"), num(video.selling)], [t("Tontonan"), num(n(video.views))]] as [string, string][] : []),
    ], !video ? (vTo ? t("Kiraan video belum ada untuk tarikh ini. Data video terkini: {d}.", { d: dm(vTo) }) : t("Belum ada data video.")) : vEnd < to ? t("Kiraan video sampai {d}. TikTok lambat beri data video.", { d: dm(vEnd) }) : null),
    pillar("P3", "LIVE", "live-organik", hasShop, true, [
      [t("Jualan LIVE"), `${rm(shop.live_gmv)} (${pc(shop.live_gmv, shop.gmv)})`], [t("Jumlah jam LIVE"), h1(hours) + (doneDays ? ` (${t("purata {h} jam sehari", { h: (hoursDone / doneDays).toFixed(1) })})` : "")],
      [t("Jam akaun sendiri"), h1(own)], [t("Bilangan LIVE"), `${num(lives.length)} (${t("{n} akaun", { n: num(byAcc.size) })})`], [t("Jualan sejam"), hours >= 1 ? rm(liveSum / hours) : "—"],
      ...accs.slice(0, 3).filter((x) => x.gmv > 0).map((x) => [`@${x.acc}`, `${rm(x.gmv)}${x.hours >= 1 ? ` · ${t("{v} sejam", { v: rm(x.gmv / x.hours) })}` : ""}`] as [string, string]),
    ], null),
    pillar("P4", "Ads", "gmv-reports", ads.spend > 0, !!even, [
      [t("Spend iklan"), rm(ads.spend)], ["GMV Max LIVE", roiOf(ads.live)], ["GMV Max Product", roiOf(ads.product)], ["TTAM", roiOf(ads.ttam)],
      [t("Spend berbanding GMV kedai"), pc(ads.spend, shop.gmv)], [t("ROI pulang modal (anggaran)"), even ? even.toFixed(2) : t("Isi margin dulu")], ...(profit != null ? [[t("Untung anggaran"), rm(profit)] as [string, string]] : []),
    ], even ? null : t("Margin kasar belum diisi di Profil, jadi ROI pulang modal tak boleh dikira."), gate.ads ? t("TikTok Ads (GMV Max) tak bersambung") : t("Tiada spend iklan untuk tarikh ini.")),
    pillar("P5", "Affiliate", "affiliate-report", hasShop, true, [
      [t("Jualan affiliate"), `${rm(shop.aff)} (${pc(shop.aff, shop.gmv)})`], ["LIVE", rm(shop.aff_live)], ["Video", rm(shop.aff_video)], ["Product Card", rm(shop.aff_card)],
      [t("LIVE affiliate tanpa jualan"), affLives.length ? `${num(affEmpty.length)} / ${num(affLives.length)}` : "—"], ...(video ? [[t("Creator dengan video aktif"), num(video.creators)] as [string, string]] : []),
    ], t("Targeted dan open collab serta status sample belum ada dalam sistem.")),
    pillar("P6", "KOL", "ranking", hasShop && kol.length > 0, false, kol.map((x) => [`@${x.acc}`, `${t("{v} sejam", { v: rm(x.ph) })} · ${t("{n} LIVE", { n: num(x.lives) })}`]),
      t("Fee deal dan ROI setiap KOL tiada dalam sistem. Senarai ini ialah LIVE affiliate dengan jualan sejam tertinggi, calon untuk deal KOL."), hasShop ? t("Tiada LIVE affiliate yang menjual untuk tarikh ini.") : noShop),
    pillar("P7", "Campaign & Launch", "overall", lift != null, true, lift == null ? [] : [
      [t("Hari kempen"), mega.map((d) => dm(d.day)).join(", ")], [t("Purata GMV hari kempen"), rm(avg(mega))], [t("Purata GMV hari lain"), rm(avg(rest))], [t("Beza"), `${lift >= 0 ? "+" : ""}${lift.toFixed(0)}%`],
    ], t("Hari kempen = tarikh kembar (1.1 hingga 12.12) dan gaji (25hb)."), hasShop ? t("Tiada hari kempen untuk dibandingkan dalam tarikh ini. Pilih satu bulan.") : noShop),
    pillar("P8", "Retention & Community", "overall", !!ownFollow?.lives, false, [[t("Follower baru dari LIVE akaun sendiri"), num(n(ownFollow?.followers))]], t("Pembeli berulang belum ada dalam sistem: semak Marketing analytics dalam Seller Center. Follower dikira daripada LIVE akaun sendiri sahaja."), t("Tiada data")),
    pillar("P9", "Data & AI", "sambungan", true, true, [
      ["TikTok Shop", gate.shop ? t("Tak bersambung") : t("Bersambung")], ["TikTok Ads", gate.ads ? t("Tak bersambung") : t("Bersambung")], ["Margin", margin ? t("Sudah diisi") : t("Belum diisi")],
      [t("Target KPI"), `${num(KPIS.filter((k) => targets.has(k.code)).length)} / ${num(KPIS.length)}`],
    ], null),
    pillar("P10", "Team & SOP", "ranking", !!(topLive || topVideo), false, [
      ...(topLive ? [[t("Akaun LIVE teratas"), `@${topLive.acc} · ${topLive.pct.toFixed(0)}%`] as [string, string]] : []), ...(topVideo ? [[t("Creator video teratas"), `@${topVideo.acc} · ${topVideo.pct.toFixed(0)}%`] as [string, string]] : []),
    ], t("SOP dan latihan host perlu disemak dengan team."), hasShop ? t("Jualan terlalu sedikit untuk dinilai.") : noShop),
  ];

  const stamp = await db
    .prepare(`SELECT to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at FROM tiktok_shop_daily WHERE brand_user_id = ? AND shop_id = ${SHOP}`)
    .get<{ at: string | null }>(bid, bid);

  return {
    range: { from, to, only_today: onlyToday }, cmp_note: cmpNote, updated: stamp?.at ?? null,
    connected: { shop: !gate.shop, ads: !gate.ads }, has_shop: hasShop,
    kpi: { gmv: shop.gmv, orders: shop.orders, live_pct: shop.gmv > 0 ? (shop.live_gmv / shop.gmv) * 100 : null, video_pct: shop.gmv > 0 ? (shop.video_gmv / shop.gmv) * 100 : null,
      card_pct: shop.gmv > 0 ? (shop.card_gmv / shop.gmv) * 100 : null, spend: ads.spend, roi, break_even: even },
    pnl, cmp: { gmv: gmvCmp, orders: cmp("orders") }, issues, pillars,
    aff_target: { live_hours: targets.get("aff_live_hours") ?? null, videos: targets.get("aff_videos") ?? null },
  };
}

export type AffRow = { acc: string; gmv: number; lives: number; hours: number; live_days: number; videos: number; video_gmv: number; ok_live: number; ok_video: number };
/** P5: what each affiliate actually did — LIVE hours and new videos per day, against the brand's daily commitment. */
export async function affiliateCommitment(bid: number, from: string, to: string) {
  const tg = new Map((await db.prepare("SELECT code, target::float8 AS target FROM brand_summary_kpis WHERE brand_user_id = ? AND code IN ('aff_live_hours', 'aff_videos')").all<{ code: string; target: number }>(bid)).map((r) => [r.code, r.target]));
  const h = tg.get("aff_live_hours") ?? null, v = tg.get("aff_videos") ?? null;
  const rows = await db
    .prepare(
      `WITH l AS (
         SELECT lower(creator_username) AS acc, stat_date AS day, SUM(gmv)::float8 AS gmv, COUNT(*)::int AS lives,
                SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, CASE WHEN started_at > (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '24 hours'
                  THEN now() AT TIME ZONE 'Asia/Kuala_Lumpur' ELSE started_at END) - started_at)) / 3600))::float8 AS hours
           FROM tiktok_shop_lives WHERE brand_user_id = ? AND shop_id = ${SHOP} AND account_type = 'AFFILIATE_ACCOUNTS' AND creator_username IS NOT NULL
            AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1, 2),
       p AS (
         SELECT lower(creator_username) AS acc, posted_at::date AS day, COUNT(DISTINCT video_id)::int AS videos
           FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ${SHOP} AND author_type IS DISTINCT FROM 'OFFICIAL_ACCOUNTS' AND creator_username IS NOT NULL
            AND stat_date BETWEEN ?::date AND ?::date AND posted_at >= ?::date AND posted_at < ?::date + 1 GROUP BY 1, 2),
       g AS (
         SELECT lower(creator_username) AS acc, SUM(gmv)::float8 AS gmv FROM tiktok_shop_video_daily
          WHERE brand_user_id = ? AND shop_id = ${SHOP} AND author_type IS DISTINCT FROM 'OFFICIAL_ACCOUNTS' AND creator_username IS NOT NULL AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1),
       la AS (SELECT acc, SUM(gmv) AS gmv, SUM(lives)::int AS lives, SUM(hours) AS hours, COUNT(*)::int AS live_days, COUNT(*) FILTER (WHERE hours >= ?::float8)::int AS ok_live FROM l GROUP BY 1),
       pa AS (SELECT acc, SUM(videos)::int AS videos, COUNT(*) FILTER (WHERE videos >= ?::float8)::int AS ok_video FROM p GROUP BY 1)
       SELECT acc, COALESCE(la.gmv, 0) + COALESCE(g.gmv, 0) AS gmv, COALESCE(la.lives, 0) AS lives, COALESCE(la.hours, 0) AS hours, COALESCE(la.live_days, 0) AS live_days,
              COALESCE(pa.videos, 0) AS videos, COALESCE(g.gmv, 0) AS video_gmv, COALESCE(la.ok_live, 0) AS ok_live, COALESCE(pa.ok_video, 0) AS ok_video, COUNT(*) OVER ()::int AS total
         FROM la FULL JOIN pa USING (acc) FULL JOIN g USING (acc)
        WHERE COALESCE(la.lives, 0) > 0 OR COALESCE(pa.videos, 0) > 0
        ORDER BY 2 DESC, 4 DESC LIMIT 200`
    )
    .all<AffRow & { total: number }>(bid, bid, from, to, bid, bid, from, to, from, to, bid, bid, from, to, h ?? 1e9, v ?? 1e9);
  const vTo = (await db.prepare(`SELECT to_char(MAX(stat_date), 'YYYY-MM-DD') AS d FROM tiktok_shop_video_daily WHERE brand_user_id = ? AND shop_id = ${SHOP}`).get<{ d: string | null }>(bid, bid))?.d ?? null;
  const today = ymd(nowMYT()), end = to > today ? today : to;
  return { rows, total: rows[0]?.total ?? 0, days: Math.round((Date.parse(end) - Date.parse(from)) / 86400_000) + 1, video_to: vTo, target: { live_hours: h, videos: v } };
}
export type AffCommit = Awaited<ReturnType<typeof affiliateCommitment>>;
export type DailySummary = Awaited<ReturnType<typeof dailySummary>>;
