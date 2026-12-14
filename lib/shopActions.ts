import db from "@/lib/db";
import type { TFn } from "@/lib/i18n";

/**
 * "Tindakan Hari Ini" from TikTok Shop (Seller Center) data alone — for a brand
 * whose shop is connected but GMV Max is not. Every rule is a plain fact from
 * the shop's own analytics (no ad data, no guesses):
 *
 *  - LIVE tanpa jualan:  an account LIVE ≥ 2 h in the range with RM0 shop GMV.
 *  - Akaun LIVE terbaik: the best GMV per LIVE hour (≥ 2 LIVEs, ≥ 2 h, GMV ≥ RM300).
 *  - Jam laku tanpa LIVE: a top-selling hour of the day with no LIVE running in it.
 *  - Produk laris:       the top 3 products by shop GMV.
 *  - Video laku:         videos with ≥ RM200 shop GMV (top 5).
 */
export type ShopAction = {
  severity: "tinggi" | "sederhana" | "peluang"; kind: string; date: string; subject: string;
  detail: string; action: string; spend: number;
  /** LIVE-account actions: the TikTok account + the badge shown on its LIVE Sekarang card. */
  acc?: string | null; badge?: string;
};

const rm = (n: number) => `RM${Number(n).toFixed(2)}`;
const ms = (wall: string) => new Date(`${wall.replace(" ", "T").slice(0, 19)}Z`).getTime();
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const accType = (v: string) => v.replace("_ACCOUNTS", "").toLowerCase();

export async function shopActions(bid: number, from: string, to: string, t: TFn): Promise<ShopAction[]> {
  const shop = await db
    .prepare("SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ shop_id: string }>(bid);
  if (!shop) return [];
  const sid = shop.shop_id;
  const out: ShopAction[] = [];

  // LIVE sessions in the range (finished ones carry a duration).
  const lives = await db
    .prepare(
      `SELECT creator_username AS acc, account_type, to_char(stat_date, 'YYYY-MM-DD') AS date,
              to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_at, to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_at,
              gmv::float8 AS gmv, views::float8 AS views
         FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date`
    )
    .all<{ acc: string | null; account_type: string; date: string; started_at: string; ended_at: string | null; gmv: number; views: number }>(bid, sid, from, to);

  const byAcc = new Map<string, { type: string; n: number; secs: number; gmv: number; views: number; last: string }>();
  for (const l of lives) {
    if (!l.acc || !l.ended_at) continue;
    const a = byAcc.get(l.acc) ?? { type: l.account_type, n: 0, secs: 0, gmv: 0, views: 0, last: l.date };
    a.n += 1; a.gmv += l.gmv; a.views += l.views;
    a.secs += Math.max(0, (ms(l.ended_at) - ms(l.started_at)) / 1000);
    if (l.date > a.last) a.last = l.date;
    byAcc.set(l.acc, a);
  }
  const hrs = (s: number) => Math.round((s / 3600) * 10) / 10;

  // 1) LIVE ≥ 2 h with no sales.
  for (const [acc, a] of byAcc) {
    if (a.gmv > 0 || a.secs < 2 * 3600) continue;
    out.push({
      severity: "sederhana", kind: t("LIVE tanpa jualan"), date: a.last, subject: `@${acc}`, acc, badge: "nosale",
      detail: t("{n} LIVE · {h} jam · GMV kedai RM0 · {views} views · akaun {type}", {
        n: a.n, h: hrs(a.secs), views: Math.round(a.views), type: accType(a.type),
      }),
      action: t("LIVE berjalan lama tanpa jualan — semak produk yang dipin, harga/voucher dan skrip host akaun ini."),
      spend: 0,
    });
  }

  // 2) Best account by GMV per LIVE hour.
  const best = [...byAcc]
    .filter(([, a]) => a.n >= 2 && a.secs >= 2 * 3600 && a.gmv >= 300)
    .sort((x, y) => y[1].gmv / y[1].secs - x[1].gmv / x[1].secs)[0];
  if (best) {
    const [acc, a] = best;
    out.push({
      severity: "peluang", kind: t("Akaun LIVE terbaik"), date: a.last, subject: `@${acc}`, acc, badge: "top",
      detail: t("{n} LIVE · {h} jam · GMV kedai {gmv} · {perHour} sejam · akaun {type}", {
        n: a.n, h: hrs(a.secs), gmv: rm(a.gmv), perHour: rm(a.gmv / (a.secs / 3600)), type: accType(a.type),
      }),
      action: t("GMV sejam tertinggi dalam julat — tambah slot LIVE untuk akaun ini atau tiru format LIVE-nya."),
      spend: 0,
    });
  }

  // 3) Top-selling hours of the day with no LIVE running (per-hour shop GMV: last 7 days only).
  const hourly = await db
    .prepare(
      `SELECT to_char(stat_date, 'YYYY-MM-DD') AS date, hour, gmv::float8 AS gmv
         FROM tiktok_shop_hourly
        WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date AND hour BETWEEN 0 AND 23`
    )
    .all<{ date: string; hour: number; gmv: number }>(bid, sid, from, to);
  if (hourly.length) {
    const gmvAt = Array.from({ length: 24 }, () => 0);
    for (const r of hourly) gmvAt[r.hour] += r.gmv;
    const covered = new Set<number>();
    for (const l of lives) {
      const s = ms(l.started_at), e = l.ended_at ? ms(l.ended_at) : s + 3600_000;
      for (let x = Math.floor(s / 3600_000) * 3600_000; x < e; x += 3600_000) covered.add(new Date(x).getUTCHours());
    }
    const days = new Set(hourly.map((r) => r.date)).size;
    const last = hourly.reduce((m, r) => (r.date > m ? r.date : m), from);
    const top = gmvAt.map((g, h) => ({ h, g })).filter((x) => x.g > 0).sort((a, b) => b.g - a.g).slice(0, 6);
    for (const x of top.filter((x) => !covered.has(x.h)).slice(0, 2)) {
      out.push({
        severity: "peluang", kind: t("Jam laku tanpa LIVE"), date: last, subject: `${hh(x.h)}–${hh((x.h + 1) % 24)}`,
        detail: t("GMV kedai {gmv} pada jam ini ({d} hari berdata) · tiada LIVE kedai berjalan pada jam ini dalam julat", {
          gmv: rm(x.g), d: days,
        }),
        action: t("Jam ini antara yang paling laku tanpa sebarang LIVE — jadualkan LIVE pada slot ini."),
        spend: 0,
      });
    }
  }

  // 4) Top products by shop GMV.
  const products = await db
    .prepare(
      `SELECT product_id, MAX(title) AS title, SUM(gmv)::float8 AS gmv, SUM(orders)::int AS orders,
              to_char(MAX(stat_date), 'YYYY-MM-DD') AS last
         FROM tiktok_shop_product_daily
        WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY product_id HAVING SUM(gmv) > 0 ORDER BY SUM(gmv) DESC LIMIT 3`
    )
    .all<{ product_id: string; title: string | null; gmv: number; orders: number; last: string }>(bid, sid, from, to);
  for (const p of products) {
    out.push({
      severity: "peluang", kind: t("Produk laris"), date: p.last, subject: p.title || p.product_id,
      detail: t("GMV kedai {gmv} · {orders} pesanan · ID {id}", { gmv: rm(p.gmv), orders: p.orders, id: p.product_id }),
      action: t("Antara produk paling laku — pastikan stok cukup, pin dalam LIVE dan minta creator buat lebih banyak video."),
      spend: 0,
    });
  }

  // 5) Videos that sell.
  const videos = await db
    .prepare(
      `SELECT video_id, MAX(title) AS title, MAX(creator_username) AS creator, SUM(gmv)::float8 AS gmv,
              SUM(views)::float8 AS views, to_char(MAX(stat_date), 'YYYY-MM-DD') AS last
         FROM tiktok_shop_video_daily
        WHERE brand_user_id = ? AND shop_id = ? AND stat_date BETWEEN ?::date AND ?::date
        GROUP BY video_id HAVING SUM(gmv) >= 200 ORDER BY SUM(gmv) DESC LIMIT 5`
    )
    .all<{ video_id: string; title: string | null; creator: string | null; gmv: number; views: number; last: string }>(bid, sid, from, to);
  for (const v of videos) {
    out.push({
      severity: "peluang", kind: t("Video laku"), date: v.last, subject: v.title?.slice(0, 80) || `Video ${v.video_id}`,
      detail: t("creator @{c} · GMV kedai {gmv} · {views} views · ID {id}", {
        c: v.creator || "—", gmv: rm(v.gmv), views: Math.round(v.views), id: v.video_id,
      }),
      action: t("Video ini menjual — minta creator buat video serupa; selepas GMV Max disambung, ia calon untuk diiklankan."),
      spend: 0,
    });
  }

  const sev = { tinggi: 0, sederhana: 1, peluang: 2 };
  return out.sort((a, b) => sev[a.severity] - sev[b.severity] || b.date.localeCompare(a.date));
}
