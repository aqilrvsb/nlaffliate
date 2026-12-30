import db from "@/lib/db";
import { decryptToken, addDays, nowMYT, ymd } from "@/lib/tiktokAds";
import { findGroups, reportGate, sendToGroup } from "@/lib/liveWaReport";
import { DEFAULT_DEVICE_BRAND } from "@/lib/waDefaultDevice";
import { accountNickKey, accountProducts } from "@/lib/shopCreatorProducts";
import { refreshShopDay } from "@/lib/tiktokShopSync";
import { freshenForRule, syncBrand } from "@/lib/tiktokSync";

/**
 * WhatsApp summary of a group of brands to ONE WhatsApp group (owner, 30 Dec 2026: 10:00, 15:00, 18:00,
 * 22:00 and 00:00). Every message covers one brand from 12 midnight to the slot; the 00:00 slot covers the
 * whole day that just ended. A brand with "split" gets one message per product line (QASTCADE → GLUVERA,
 * KIYORA). Runs every minute (app/api/cron/brand-summary): outside a slot it is one small query.
 *
 * Split rules: a LIVE campaign belongs to its host's main product (accountProducts); Product GMV Max by each
 * product's own cost / sales, scaled to the campaign total; GMV, clicks and impressions by product title.
 * What matches no line goes to the first one, so the lines always add up to the brand. Visitors exist only
 * for the whole shop and are labelled so.
 */

export type Line = { name: string; match: string };
type PartCfg = { bid: number; split?: Line[] };
type Report = { id: number; group_name: string; group_jid: string | null; parts: PartCfg[]; slots: number[]; check_due: boolean };
type Money = { spend: number; sales: number };
export type Summary = {
  live: Money; psa: Money; gmv: number; clicks: number; impressions: number; visitors: number;
  /** TikTok accounts behind the sessions listed (one account can run two campaigns). */
  accounts: number;
  sessions: (Money & { name: string; account: string })[];
};

/** A slot is served for this long; later than that the numbers no longer belong to its hour. */
const WINDOW_MIN = 40;
/** A brand whose ads sync is busy is waited for this long, then sent with what is stored. */
const WAIT_MIN = 8;
const MAX_TRIES = 3;

const n = (v: unknown) => Number(v) || 0;
const rm = (v: number) => `RM ${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const int = (v: number) => Math.round(v).toLocaleString("en-US");
const roas = (m: Money) => (m.spend > 0 ? (m.sales / m.spend).toFixed(2) : "0");
const pad = (x: number) => String(x).padStart(2, "0");

export function slotName(min: number): string {
  if (min === 0) return "12 malam";
  const h = Math.floor(min / 60), m = min % 60;
  const part = h < 12 ? "pagi" : h < 14 ? "tengah hari" : h < 19 ? "petang" : "malam";
  return `${h % 12 || 12}${m ? `.${pad(m)}` : ""} ${part}`;
}

/** The slot being served at `now` (MYT wall clock in the UTC fields), or null. */
export function currentSlot(slots: number[], now: Date): { at: string; day: string; min: number; age: number } | null {
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  const hit = slots.filter((s) => s <= mins && mins - s < WINDOW_MIN).sort((a, b) => b - a)[0];
  if (hit === undefined) return null;
  const today = ymd(now);
  return {
    at: `${today} ${pad(Math.floor(hit / 60))}:${pad(hit % 60)}:00`,
    day: hit === 0 ? addDays(today, -1) : today, min: hit, age: mins - hit,
  };
}

const lineOf = (lines: Line[], text: string): string | null =>
  lines.find((l) => new RegExp(l.match, "i").test(text))?.name ?? null;

/** One brand's numbers for `day`: one entry, or one per line when it is split. Database only. */
export async function brandSummary(bid: number, day: string, lines?: Line[]): Promise<Map<string, Summary>> {
  const names = lines?.length ? lines.map((l) => l.name) : [""];
  const out = new Map<string, Summary>(names.map((k) => [k, {
    live: { spend: 0, sales: 0 }, psa: { spend: 0, sales: 0 }, gmv: 0, clicks: 0, impressions: 0, visitors: 0, accounts: 0, sessions: [],
  }]));
  const first = names[0];
  const camps = await db
    .prepare(
      `SELECT promotion_type AS type, campaign_name AS name, tt_account_name AS account,
              sum(cost)::float8 AS spend, sum(gross_revenue)::float8 AS sales
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND stat_date = ?::date AND NOT demo AND (cost > 0 OR gross_revenue > 0)
        GROUP BY promotion_type, campaign_id, campaign_name, tt_account_name`
    )
    .all<{ type: string; name: string | null; account: string | null; spend: number; sales: number }>(bid, day);
  const hosts = lines?.length ? await accountProducts(bid) : new Map<string, string>();
  const psa: Money = { spend: 0, sales: 0 };
  for (const c of camps) {
    if (c.type !== "LIVE") {
      psa.spend += n(c.spend);
      psa.sales += n(c.sales);
      continue;
    }
    // The host's label lists its products biggest first ("KIYORA + GLUVERA"): the campaign goes to the biggest.
    const label = (hosts.get(accountNickKey(c.account)) ?? "").split(" + ")[0];
    const k = lines?.length ? (label && lineOf(lines, label)) || lineOf(lines, `${c.name ?? ""} ${c.account ?? ""}`) || first : first;
    const s = out.get(k)!;
    s.live.spend += n(c.spend);
    s.live.sales += n(c.sales);
    if (n(c.spend) > 0) s.sessions.push({ name: (c.name || c.account || "LIVE").trim().replace(/\s+/g, " ").toUpperCase(), account: accountNickKey(c.account || c.name), spend: n(c.spend), sales: n(c.sales) });
  }
  const shop = await db
    .prepare(
      `SELECT sum(d.gmv)::float8 AS gmv, sum(d.product_clicks)::float8 AS clicks, sum(d.product_impressions)::float8 AS impressions,
              sum(d.visitors)::float8 AS visitors
         FROM tiktok_shop_daily d JOIN tiktok_shop_shops s ON s.brand_user_id = d.brand_user_id AND s.shop_id = d.shop_id AND s.selected
        WHERE d.brand_user_id = ? AND d.stat_date = ?::date AND NOT d.demo`
    )
    .get<{ gmv: number; clicks: number; impressions: number; visitors: number }>(bid, day);

  if (!lines?.length) {
    const s = out.get(first)!;
    s.psa = psa;
    s.gmv = n(shop?.gmv);
    s.clicks = n(shop?.clicks);
    s.impressions = n(shop?.impressions);
    s.visitors = n(shop?.visitors);
  } else {
    const prods = await db
      .prepare(
        `SELECT product_name AS title, sum(cost)::float8 AS spend, sum(gross_revenue)::float8 AS sales
           FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND stat_date = ?::date AND NOT demo GROUP BY 1`
      )
      .all<{ title: string | null; spend: number; sales: number }>(bid, day);
    const sum = { spend: 0, sales: 0 };
    for (const p of prods) {
      const s = out.get(lineOf(lines, p.title ?? "") ?? first)!;
      s.psa.spend += n(p.spend);
      s.psa.sales += n(p.sales);
      sum.spend += n(p.spend);
      sum.sales += n(p.sales);
    }
    // The product report is read a few minutes apart from the campaign report: scale to the campaign total.
    for (const f of ["spend", "sales"] as const) {
      if (sum[f] > 0) for (const s of out.values()) s.psa[f] *= psa[f] / sum[f];
      else out.get(first)!.psa[f] = psa[f];
    }
    const items = await db
      .prepare(
        `SELECT p.title, sum(p.gmv)::float8 AS gmv, sum(p.clicks)::float8 AS clicks, sum(p.impressions)::float8 AS impressions
           FROM tiktok_shop_product_daily p JOIN tiktok_shop_shops s ON s.brand_user_id = p.brand_user_id AND s.shop_id = p.shop_id AND s.selected
          WHERE p.brand_user_id = ? AND p.stat_date = ?::date AND NOT p.demo GROUP BY 1`
      )
      .all<{ title: string | null; gmv: number; clicks: number; impressions: number }>(bid, day);
    for (const p of items) {
      const s = out.get(lineOf(lines, p.title ?? "") ?? first)!;
      s.gmv += n(p.gmv);
      s.clicks += n(p.clicks);
      s.impressions += n(p.impressions);
    }
    for (const s of out.values()) s.visitors = n(shop?.visitors);
  }
  for (const s of out.values()) {
    s.sessions.sort((a, b) => b.spend - a.spend);
    s.accounts = new Set(s.sessions.map((x) => x.account)).size;
  }
  return out;
}

/** What must be connected (again) before the brand's numbers are complete; null = that side is fine. */
export type Broken = { ads: string | null; shop: string | null };

export async function brokenLinks(bid: number): Promise<Broken> {
  const g = await reportGate(bid);
  // A connection that still exists but whose token TikTok refuses, as Kesihatan Sync records it.
  const refused = g.ads ? null : await db
    .prepare("SELECT 1 AS x FROM sync_health WHERE brand_user_id = ? AND source = 'gmvmax' AND job = 'full' AND consec_fails > 0 AND last_kind = 'token'")
    .get(bid);
  return {
    ads: g.ads === "missing" ? "belum disambung" : g.ads === "paused" ? "sambungan diputuskan, perlu sambung semula" : refused ? "sambungan terputus, perlu sambung semula" : null,
    shop: g.shop === "missing" ? "belum disambung" : g.shop === "reauth" ? "sambungan terputus, perlu sambung semula" : g.shop === "no_shop" ? "kedai belum dipilih" : null,
  };
}

export const isEmpty = (s: Summary) => !(s.live.spend || s.live.sales || s.psa.spend || s.psa.sales || s.gmv);

export function summaryText(title: string, day: string, slotMin: number, s: Summary, o: { shopName?: string; adsAt?: string; broken?: Broken } = {}): string {
  const date = day.split("-").reverse().join("/");
  const rule = "———————————————";
  const all: Money = { spend: s.live.spend + s.psa.spend, sales: s.live.sales + s.psa.sales };
  const warn = [
    o.broken?.ads ? `⚠️ *TikTok Ads (GMV Max)*: ${o.broken.ads}.` : "",
    o.broken?.shop ? `⚠️ *TikTok Shop (Seller Center)*: ${o.broken.shop}.` : "",
  ].filter(Boolean);
  if (warn.length) warn.push("Data di bawah tiada atau tak lengkap. Sila sambung di tab Sambungan.", "");
  // Never RM 0 for a side that is not connected: that would read as a day without sales.
  const noAds = !!o.broken?.ads && !all.spend && !all.sales, noShop = !!o.broken?.shop && !s.gmv && !s.impressions;
  const block = (m: Money) => noAds ? [" Tiada data (TikTok Ads tak bersambung)"] : [` SPEND: ${rm(m.spend)}`, ` SALES: ${rm(m.sales)}`, ` ROAS: ${roas(m)}`];
  const lines = [
    `*${title} ${date}*`, slotName(slotMin), `Total Akaun Live: ${noAds ? "-" : s.accounts}`, "", ...warn,
    "*REPORT LIVE GMAX*", "", ...block(s.live), rule,
    "*REPORT PSA GMAX*", "", ...block(s.psa), rule,
    "*OVERALL REPORTING*", "", ...block(all), "",
    `*BREAKDOWN ${date}*`, "",
    ...(noShop ? [" Tiada data (Seller Center tak bersambung)"] : [
      ` GMV: ${rm(s.gmv)}`, ` PRODUCT CLICK: ${int(s.clicks)}`, ` PRODUCT IMPRESSIONS: ${int(s.impressions)}`,
      ` VISITORS${o.shopName ? ` (SEMUA ${o.shopName})` : ""}: ${int(s.visitors)}`,
    ]),
  ];
  if (s.sessions.length) {
    lines.push("", "------------------------------", "", "*Live session*");
    for (const x of s.sessions) lines.push("", x.name, `Spend : ${rm(x.spend)}`, `Sales : ${x.sales > 0 ? rm(x.sales) : "RM 0"}`, `ROI : ${x.sales > 0 ? roas(x) : "0"}`);
  }
  if (o.adsAt) lines.push("", `Data iklan setakat ${o.adsAt}.`);
  return lines.join("\n");
}

/** Cost per product of a split brand's Product GMV Max campaigns, re-read when older than 8 min (today only). */
async function freshenProducts(bid: number, budgetMs: number) {
  const rows = await db
    .prepare(
      `SELECT advertiser_id AS adv, store_id AS store, array_agg(DISTINCT campaign_id) AS cids FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND stat_date = ?::date AND promotion_type = 'PRODUCT' AND NOT demo AND cost > 0 GROUP BY 1, 2`
    )
    .all<{ adv: string; store: string; cids: string[] }>(bid, ymd(nowMYT()));
  for (const r of rows) await freshenForRule(bid, r.adv, r.store, r.cids, { products: true, creatives: false, hours: null }, budgetMs).catch(() => null);
}

/** Bring one brand up to the slot. false = its sync is busy, try again next minute. */
async function refresh(p: PartCfg, slot: { at: string; day: string; min: number; age: number }): Promise<{ ready: boolean; adsAt?: string }> {
  // 00:00 needs a sync made after midnight (the day's last sales); the others one from the last 5 minutes.
  const slack = slot.min === 0 ? 0 : 5;
  const read = () => db
    .prepare(
      `SELECT last_sync_at >= (?::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - make_interval(mins => ?::int) AS fresh,
              last_sync_at < (?::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '20 minutes' AS old,
              to_char(last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS at
         FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo`
    )
    .get<{ fresh: boolean | null; old: boolean | null; at: string | null }>(slot.at, slack, slot.at, p.bid);
  let c = await read();
  if (c && !c.fresh) {
    const r = await syncBrand(p.bid, 18_000, "full", { light: true }).catch(() => null);
    if (r?.skipped && slot.age < WAIT_MIN) return { ready: false };
    c = await read();
  }
  if (p.split?.length && slot.min !== 0) await freshenProducts(p.bid, 8_000);
  await refreshShopDay(p.bid, slot.day, !!p.split?.length, 10_000).catch(() => false);
  return { ready: true, adsAt: c?.old && c.at ? c.at : undefined };
}

async function device(): Promise<string | null> {
  const r = await db
    .prepare("SELECT device_enc FROM wa_live_reports WHERE brand_user_id = ? AND seq = 1 AND NOT default_device")
    .get<{ device_enc: string | null }>(DEFAULT_DEVICE_BRAND);
  try {
    return r?.device_enc ? decryptToken(r.device_enc) : null;
  } catch {
    return null;
  }
}

const same = (a: string, b: string) => {
  const k = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
  return k(a) === k(b);
};

/** The group by its exact name. Two groups with that name = none is chosen. */
async function resolveGroup(r: Report, dev: string): Promise<string | null> {
  const g = await findGroups(dev, r.group_name.trim());
  const hits = g.groups.filter((x) => x.member && same(x.subject, r.group_name));
  const jid = g.ok && hits.length === 1 ? hits[0].jid : null;
  const error = jid ? null : !g.ok ? g.error ?? "PeningBot gagal" : hits.length ? "Ada lebih satu group dengan nama ini" : "Nombor sistem belum ada dalam group ini";
  await db.prepare("UPDATE brand_summary_reports SET group_jid = ?, checked_at = now(), last_error = ? WHERE id = ?").run(jid, error, r.id);
  return jid;
}

export async function runBrandSummary(budgetMs = 48_000): Promise<{ sent: number; waiting: number; note?: string }> {
  const deadline = Date.now() + budgetMs;
  const res = { sent: 0, waiting: 0 } as { sent: number; waiting: number; note?: string };
  const reports = await db
    .prepare(
      `SELECT id, group_name, group_jid, parts, slots, (checked_at IS NULL OR checked_at < now() - interval '10 minutes') AS check_due
         FROM brand_summary_reports WHERE enabled ORDER BY id`
    )
    .all<Report>();
  for (const r of reports) {
    const now = nowMYT();
    const slot = currentSlot(r.slots, now);
    // Just before midnight: read today's cost per product once more, TikTok's product report is only pulled for today.
    if (!slot && r.slots.includes(0) && now.getUTCHours() === 23 && now.getUTCMinutes() >= 52)
      for (const p of r.parts) if (p.split?.length) await freshenProducts(p.bid, 15_000);
    if (!slot && (r.group_jid || !r.check_due)) continue;
    const dev = await device();
    if (!dev) { res.note = "device"; continue; }
    const jid = r.group_jid ?? (await resolveGroup(r, dev));
    if (!slot) continue;
    if (!jid) { res.note = "group"; continue; }

    const done = new Set((await db
      .prepare("SELECT part FROM brand_summary_sends WHERE report_id = ? AND slot_at = ?::timestamp AND (status IN ('sent','failed','skipped','sending') OR (status = 'work' AND claimed_at > now() - interval '2 minutes'))")
      .all<{ part: string }>(r.id, slot.at)).map((x) => x.part));
    for (const p of r.parts) {
      const keys = (p.split?.length ? p.split.map((l) => l.name) : [""]).map((line) => ({ line, part: line ? `${p.bid}:${line}` : String(p.bid) }));
      const todo = keys.filter((k) => !done.has(k.part));
      if (!todo.length) continue;
      if (deadline - Date.now() < 38_000 && res.sent + res.waiting > 0) return res; // next minute goes on from here
      const mine: typeof todo = [];
      for (const k of todo) {
        const ok = await db
          .prepare(
            `INSERT INTO brand_summary_sends AS s (report_id, slot_at, part, status) VALUES (?, ?::timestamp, ?, 'work')
             ON CONFLICT (report_id, slot_at, part) DO UPDATE SET status = 'work', claimed_at = now(), tries = s.tries + (s.status = 'retry')::int
              WHERE s.status = 'retry' OR (s.status = 'work' AND s.claimed_at < now() - interval '2 minutes')
             RETURNING 1 AS x`
          )
          .get(r.id, slot.at, k.part);
        if (ok) mine.push(k);
      }
      if (!mine.length) continue;
      const set = (part: string, status: string, detail: string | null, body: string | null = null) =>
        db.prepare("UPDATE brand_summary_sends SET status = ?, detail = ?, body = COALESCE(?, body), done_at = now() WHERE report_id = ? AND slot_at = ?::timestamp AND part = ?")
          .run(status, detail, body, r.id, slot.at, part);
      const f = await refresh(p, slot);
      if (!f.ready) {
        // Not a failed send: give the claim back without using up a try.
        for (const k of mine) await db.prepare("DELETE FROM brand_summary_sends WHERE report_id = ? AND slot_at = ?::timestamp AND part = ? AND status = 'work'").run(r.id, slot.at, k.part);
        res.waiting++;
        continue;
      }
      const brand = (await db.prepare("SELECT name FROM users WHERE id = ?").get<{ name: string }>(p.bid))?.name?.trim().toUpperCase() || String(p.bid);
      const sums = await brandSummary(p.bid, slot.day, p.split);
      const broken = await brokenLinks(p.bid);
      for (const k of mine) {
        const s = sums.get(k.line)!;
        if (isEmpty(s) && !broken.ads && !broken.shop) { await set(k.part, "skipped", "tiada data hari ini"); continue; }
        const body = summaryText(k.line || brand, slot.day, slot.min, s, { shopName: k.line ? brand : undefined, adsAt: f.adsAt, broken });
        // "sending" is never picked up again: a crash or timeout here must not post the message twice.
        await set(k.part, "sending", null, body);
        const out = await sendToGroup(dev, jid, body);
        const tries = (await db.prepare("SELECT tries FROM brand_summary_sends WHERE report_id = ? AND slot_at = ?::timestamp AND part = ?").get<{ tries: number }>(r.id, slot.at, k.part))?.tries ?? 1;
        await set(k.part, out.ok ? "sent" : out.retryable && tries < MAX_TRIES ? "retry" : "failed", out.detail);
        if (out.ok) res.sent++;
        else {
          await db.prepare("UPDATE brand_summary_reports SET last_error = ? WHERE id = ?").run(out.detail, r.id);
          res.waiting++;
        }
        await new Promise((ok) => setTimeout(ok, 2500));
      }
    }
  }
  return res;
}
