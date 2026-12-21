import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { addDays, decryptToken, nowMYT, num, reportAll, windows, ymd } from "@/lib/tiktokAds";
import { affiliateReport } from "@/lib/affReport";
import { flushApiCalls, withTtContext } from "@/lib/ttLimit";

/**
 * Daily spend check (admin "Semakan Data"): our stored GMV Max spend against TikTok's own
 * campaign-level cost, read fresh (one report per ad account × campaign type × 30 days).
 *
 *   live_day    Σ tiktok_live_rooms.cost by launch day (MYT)   vs TikTok LIVE cost that day
 *   live_7d     the same over the 7 days ending that day (a LIVE that crosses midnight evens out),
 *               never reaching back before the brand's data start (history_from)
 *   product_day Σ tiktok_gmv_creative_daily.cost (cards + videos) vs TikTok PRODUCT cost that day
 *   total_day   brand: Affiliate tab TOTAL SPEND                vs all GMV Max cost (TikTok)
 *
 * Off = |ours − TikTok| > 2 % of TikTok AND > RM20. Status:
 *   ok   — not off;
 *   warn — off, but explained: a LIVE day whose 7-day window is fine; a brand total whose gap is
 *          the spend the Affiliate tab leaves out on purpose (product cards, spend not matched to an
 *          account) plus day-edge LIVE differences, while every per-account check of that day passes;
 *   bad  — off and not explained (a brand total: some per-account check of that day is red).
 * Rows are kept 30 days after they were checked. Brands never see this.
 */
type Kind = "live_day" | "live_7d" | "product_day" | "total_day";
type Out = {
  advertiser_id: string; store_id: string; stat_date: string; kind: Kind;
  ours: number; tiktok: number; status: "ok" | "warn" | "bad"; detail?: Record<string, number>;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const off = (ours: number, tiktok: number) => Math.abs(ours - tiktok) > 20 && Math.abs(ours - tiktok) > 0.02 * Math.abs(tiktok);

/** TikTok's GMV Max cost per day for one ad account and campaign type (RM). */
async function tiktokCost(
  token: string, adv: string, store: string, type: "LIVE" | "PRODUCT", from: string, to: string, perMyr: number
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [s, e] of windows(from, to, 30)) {
    const list = await reportAll(token, {
      advertiser_id: adv, store_ids: [store], start_date: s, end_date: e,
      dimensions: ["advertiser_id", "stat_time_day"], metrics: ["cost"],
      filtering: { gmv_max_promotion_types: [type] },
    });
    for (const r of list) {
      const d = String(r.dimensions?.stat_time_day ?? "").slice(0, 10);
      if (d) out.set(d, (out.get(d) ?? 0) + num(r.metrics?.cost) / perMyr);
    }
  }
  return out;
}

const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

/**
 * Check one brand for [from, to] (MYT days). Returns the rows written; throws only when the brand
 * cannot be read at all (no token). A rate refusal part-way leaves the days already checked.
 */
export async function runSpendRecon(bid: number, from: string, to: string, budgetMs = 40_000): Promise<{ rows: number; error?: string }> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc, to_char(history_from, 'YYYY-MM-DD') AS data_from FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null; data_from: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return { rows: 0, error: "Tiada sambungan GMV Max" };
  const token = decryptToken(conn.access_token_enc);
  const links = await db
    .prepare(
      `SELECT advertiser_id, store_id, currency FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> '' ORDER BY advertiser_id`
    )
    .all<{ advertiser_id: string; store_id: string; currency: string | null }>(bid);
  const rates = await rateMap(bid);
  // TikTok reads first (up to ~60 % of the budget), then the brand totals from our own tables.
  const hardEnd = Date.now() + budgetMs;
  const tkEnd = hardEnd - Math.min(20_000, Math.round(budgetMs * 0.4));
  const out: Out[] = [];
  let error: string | undefined;
  // From 6 days earlier so the first days' 7-day windows are whole.
  const from7 = addDays(from, -6);
  const span = days(from, to);
  const tkTotal = new Map<string, number>();

  await withTtContext(bid, "sync", tkEnd - Date.now(), async () => {
    for (const l of links) {
      if (Date.now() > tkEnd - 6_000) { error = "masa tamat"; break; }
      const per = !l.currency || l.currency === HOME_CURRENCY ? 1 : rates.get(l.currency);
      if (!per) continue; // no rate for its currency: the sync skips it too
      let tLive: Map<string, number>, tProd: Map<string, number>;
      try {
        tLive = await tiktokCost(token, l.advertiser_id, l.store_id, "LIVE", from7, to, per);
        tProd = await tiktokCost(token, l.advertiser_id, l.store_id, "PRODUCT", from, to, per);
      } catch (e: any) {
        error = String(e?.message || e).slice(0, 200);
        break;
      }
      const rooms = new Map(
        (await db
          .prepare(
            `SELECT to_char(launched_at::date, 'YYYY-MM-DD') AS d, SUM(cost)::float8 AS c FROM tiktok_live_rooms
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo
                AND launched_at >= ?::date AND launched_at < ?::date + 1 GROUP BY 1`
          )
          .all<{ d: string; c: number }>(bid, l.advertiser_id, l.store_id, from7, to)).map((r) => [r.d, Number(r.c) || 0])
      );
      const cre = new Map(
        (await db
          .prepare(
            `SELECT to_char(stat_date, 'YYYY-MM-DD') AS d, SUM(cost)::float8 AS c FROM tiktok_gmv_creative_daily
              WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ? AND NOT demo
                AND stat_date BETWEEN ?::date AND ?::date GROUP BY 1`
          )
          .all<{ d: string; c: number }>(bid, l.advertiser_id, l.store_id, from, to)).map((r) => [r.d, Number(r.c) || 0])
      );
      const base = { advertiser_id: l.advertiser_id, store_id: l.store_id };
      for (const d of span) {
        const liveOurs = rooms.get(d) ?? 0, liveTk = tLive.get(d) ?? 0;
        let w7o = 0, w7t = 0;
        // Days before the brand's data starts (history_from) are left out on BOTH sides: we never
        // pulled them, so counting TikTok's cost there would only flag the first week red.
        for (let k = 0; k < 7; k++) {
          const x = addDays(d, -k);
          if (conn.data_from && x < conn.data_from) break;
          w7o += rooms.get(x) ?? 0; w7t += tLive.get(x) ?? 0;
        }
        const weekOff = off(w7o, w7t);
        const prodOurs = cre.get(d) ?? 0, prodTk = tProd.get(d) ?? 0;
        tkTotal.set(d, (tkTotal.get(d) ?? 0) + liveTk + prodTk);
        // An idle account (nothing on either side) adds no row.
        if (liveOurs || liveTk)
          out.push({ ...base, stat_date: d, kind: "live_day", ours: liveOurs, tiktok: liveTk,
            status: !off(liveOurs, liveTk) ? "ok" : weekOff ? "bad" : "warn" });
        if (w7o || w7t)
          out.push({ ...base, stat_date: d, kind: "live_7d", ours: w7o, tiktok: w7t, status: weekOff ? "bad" : "ok" });
        if (prodOurs || prodTk)
          out.push({ ...base, stat_date: d, kind: "product_day", ours: prodOurs, tiktok: prodTk,
            status: off(prodOurs, prodTk) ? "bad" : "ok" });
      }
    }
  });

  // Brand total vs the Affiliate tab (only when every account was read).
  const shop = await db
    .prepare("SELECT shop_id FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
    .get<{ shop_id: string }>(bid);
  if (!error && shop) {
    const dayBad = new Set(out.filter((o) => o.status === "bad" && o.kind !== "live_day").map((o) => o.stat_date));
    for (const d of span) {
      if (Date.now() > hardEnd - 3_000) { error = "masa tamat (jumlah brand)"; break; }
      const tk = tkTotal.get(d) ?? 0;
      const rep = await affiliateReport(bid, shop.shop_id, d, d, true, false).catch(() => null);
      if (!rep) continue;
      const ours = rep.rows.reduce((a, r) => a + (Number(r.spend) || 0), 0);
      if (!ours && !tk) continue;
      // What the tab leaves out on purpose: product-card spend, video spend with no account,
      // and GMV Max rooms not matched to a Seller Center LIVE.
      const parts = await db
        .prepare(
          `SELECT
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_gmv_creative_daily
               WHERE brand_user_id = ? AND NOT demo AND stat_date = ?::date AND item_id = '-1') AS card,
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_gmv_creative_daily
               WHERE brand_user_id = ? AND NOT demo AND stat_date = ?::date AND item_id <> '-1') AS videos,
             (SELECT COALESCE(SUM(cost), 0)::float8 FROM tiktok_live_rooms
               WHERE brand_user_id = ? AND NOT demo AND launched_at >= ?::date AND launched_at < ?::date + 1) AS rooms`
        )
        .get<{ card: number; videos: number; rooms: number }>(bid, d, bid, d, bid, d, d);
      const card = Number(parts?.card) || 0, videos = Number(parts?.videos) || 0, roomsAll = Number(parts?.rooms) || 0;
      const videoUnmatched = rep.spend_unmatched || 0;
      const liveMatched = Math.max(0, ours - (videos - videoUnmatched));
      const liveUnmatched = Math.max(0, roomsAll - liveMatched);
      // tk − (rooms + creatives): what the per-account LIVE / product rows of the day already show.
      const dataDiff = tk - roomsAll - (card + videos);
      out.push({
        advertiser_id: "", store_id: "", stat_date: d, kind: "total_day", ours, tiktok: tk,
        status: !off(ours, tk) ? "ok" : dayBad.has(d) ? "bad" : "warn",
        detail: {
          product_card: r2(card), video_unmatched: r2(videoUnmatched), live_unmatched: r2(liveUnmatched), data_diff: r2(dataDiff),
        },
      });
    }
  }

  if (out.length) {
    const rows = out.map((o) => ({
      ...o, ours: r2(o.ours), tiktok: r2(o.tiktok), diff: r2(o.ours - o.tiktok),
      pct: o.tiktok ? r2(((o.ours - o.tiktok) / o.tiktok) * 100) : null, detail: o.detail ?? null,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await db
        .prepare(
          `INSERT INTO tiktok_spend_recon
             (brand_user_id, advertiser_id, store_id, stat_date, kind, ours, tiktok, diff, pct, ok, status, detail, checked_at)
           SELECT ?, x.advertiser_id, x.store_id, x.stat_date, x.kind, x.ours, x.tiktok, x.diff, x.pct,
                  x.status <> 'bad', x.status, x.detail, now()
             FROM jsonb_to_recordset((?::text)::jsonb) AS x(advertiser_id text, store_id text, stat_date date, kind text,
                  ours numeric, tiktok numeric, diff numeric, pct numeric, status text, detail jsonb)
           ON CONFLICT (brand_user_id, advertiser_id, store_id, stat_date, kind) DO UPDATE
             SET ours = EXCLUDED.ours, tiktok = EXCLUDED.tiktok, diff = EXCLUDED.diff, pct = EXCLUDED.pct,
                 ok = EXCLUDED.ok, status = EXCLUDED.status, detail = EXCLUDED.detail, checked_at = now()`
        )
        .run(bid, JSON.stringify(rows.slice(i, i + 500)));
    }
  }
  await db
    .prepare(
      `INSERT INTO tiktok_recon_runs (brand_user_id, last_run_on, last_run_at, error) VALUES (?, ?::date, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET last_run_on = EXCLUDED.last_run_on, last_run_at = now(), error = EXCLUDED.error`
    )
    .run(bid, ymd(nowMYT()), error ?? null);
  await db.prepare("DELETE FROM tiktok_spend_recon WHERE checked_at < now() - interval '30 days'").run().catch(() => null);
  await flushApiCalls();
  return { rows: out.length, error };
}

/**
 * Brands due their daily check: from 07:00 MYT, once the day's re-pull has run (last_week_sync_at
 * today — it runs 00:00–07:00), or from 10:00 whatever it did. One run a day per brand. (Was 08:30:
 * moved before the 08:00 LIVE start so it stays off the morning WhatsApp report slots.)
 */
export async function reconDue(): Promise<number[]> {
  const now = nowMYT();
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (mins < 7 * 60) return [];
  const rows = await db
    .prepare(
      `SELECT c.brand_user_id FROM tiktok_ads_connections c
         LEFT JOIN tiktok_recon_runs r USING (brand_user_id)
        WHERE NOT c.demo AND c.access_token_enc IS NOT NULL
          AND (r.last_run_on IS NULL OR r.last_run_on < ?::date)
          AND (? OR (c.last_week_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = ?::date)
        ORDER BY c.brand_user_id`
    )
    .all<{ brand_user_id: number }>(ymd(now), mins >= 600, ymd(now));
  return rows.map((r) => Number(r.brand_user_id));
}

/** Yesterday plus the 7 days before it, MYT. */
export const reconWindow = () => {
  const today = ymd(nowMYT());
  return { from: addDays(today, -8), to: addDays(today, -1) };
};
