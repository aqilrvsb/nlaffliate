import db from "@/lib/db";
import { createContext, listIdentities, listStores, newRequestId, recommendNew, type IdentityOpt, type StoreOpt } from "@/lib/adsCreate";
import { writeGate, type Gate } from "@/lib/adsWrite";
import { getInfos } from "@/lib/campInfo";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { breakEvenRoi } from "@/lib/margin";
import { getMargin, liveAov } from "@/lib/marginStore";
import { CARD_BUDGET_FLOOR_RM, cardPromoOn } from "@/lib/liveCardSpec";

/**
 * "Cipta kempen" on a LIVE Sekarang card (owner 22-12-2026). READS only — the create itself goes through
 * POST /api/brand/ads/gmv/create (planCreate → createCreateJob → runJob → lib/adsWrite.ts), the follow-ups
 * through /api/brand/ads/gmv/action (auto_budget, promotion_days), exactly like GMV Max → Cipta.
 *
 *  cardCheck(bid, usernames)   per on-air host without ads: may a LIVE GMV Max campaign be created now,
 *                              and if not, why (plain Malay) — or which campaign already exists for it.
 *  cardDefaults(bid, …)        the agreed defaults for one host: ROI, budget, promotion days, balance, name.
 *
 * TikTok reads are cached in ads_account_cache: each ad account's shop list 30 min, the shop's identities
 * 3 min (a create drops it), so the LIVE wall costs at most a few calls every few minutes.
 */

/** A message for the person (Malay, translated by the route); anything else is a TikTok / network failure. */
export class CardError extends Error {}

export type CardState = "ok" | "paused" | "running" | "elsewhere" | "unauthorized" | "no_identity" | "no_account" | "locked";
export type CardOption = { advertiser_id: string; advertiser_name: string; store_id: string; identity_id: string; currency: string };
export type CardVerdict = {
  state: CardState; reason: string | null;
  options: CardOption[];
  /** An existing campaign for this host (paused → "Hidupkan semula"; running → "Kawal iklan"). */
  campaign: { advertiser_id: string; campaign_id: string; name: string } | null;
};

const STORES_MIN = 30;
const IDS_MIN = 1;
const U_RX = /^[\w.-]{1,64}$/;
const lc = (s: string | null | undefined) => String(s ?? "").trim().replace(/^@/, "").toLowerCase();
/** A display name as GMV Max rows store it (tt_account_name), compared case-insensitively. */
const nm = (s: string | null | undefined) => String(s ?? "").trim().toLowerCase();
/** Postgres text[] literal (display names may hold quotes, commas or braces). */
const pgArr = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

async function cacheGet<T>(bid: number, key: string, maxMin: number): Promise<T | null> {
  const r = await db
    .prepare(`SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ? AND fetched_at > now() - make_interval(mins => ?)`)
    .get<{ data: any }>(bid, key, maxMin);
  if (!r) return null;
  return (typeof r.data === "string" ? JSON.parse(r.data) : r.data) as T;
}
async function cachePut(bid: number, key: string, data: unknown): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, key, JSON.stringify(data));
}
const idsKey = (adv: string, store: string) => `${adv}:lcc:ids:${store}`;

/** After a create (or its failure): the next check reads the shop's identities fresh. */
export async function dropCardIdentities(bid: number, adv: string, store: string): Promise<void> {
  await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, idsKey(adv, store)).catch(() => null);
}

type Pair = { adv: string; adv_name: string; currency: string; store: StoreOpt; ids: IdentityOpt[] };

/** Every (ad account, shop) of the brand where this account holds the shop's exclusive GMV Max authorisation. */
async function usablePairs(bid: number, fresh: { adv: string; store: string } | null = null): Promise<Pair[]> {
  const links = await db
    .prepare(
      `SELECT advertiser_id, MAX(advertiser_name) AS advertiser_name FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> '' GROUP BY advertiser_id ORDER BY advertiser_id`
    )
    .all<{ advertiser_id: string; advertiser_name: string | null }>(bid);
  const out: Pair[] = [];
  for (const l of links) {
    const got = await createContext(bid, l.advertiser_id);
    if (!got || got.ctx.source === "none") continue;
    const sKey = `${l.advertiser_id}:lcc:stores`;
    let stores = got.conn.demo ? null : await cacheGet<StoreOpt[]>(bid, sKey, STORES_MIN);
    if (!stores) {
      stores = await listStores(bid, l.advertiser_id, got.conn, got.link).catch(() => null);
      if (!stores) continue;
      if (!got.conn.demo) await cachePut(bid, sKey, stores);
    }
    for (const s of stores.filter((x) => x.usable)) {
      const k = idsKey(l.advertiser_id, s.store_id);
      const want = fresh && fresh.adv === l.advertiser_id && fresh.store === s.store_id;
      let ids = got.conn.demo || want ? null : await cacheGet<IdentityOpt[]>(bid, k, IDS_MIN);
      if (!ids) {
        ids = await listIdentities(bid, l.advertiser_id, got.conn, s).catch(() => null);
        if (!ids) continue;
        if (!got.conn.demo) await cachePut(bid, k, ids);
      }
      out.push({ adv: l.advertiser_id, adv_name: got.ctx.advertiser_name || l.advertiser_name || l.advertiser_id, currency: got.ctx.currency, store: s, ids });
    }
  }
  return out;
}

type Known = { advertiser_id: string; campaign_id: string; name: string; status: string };

/**
 * GMV Max rows (campaigns, LIVE rooms) name a host by TikTok DISPLAY name ("Cikgu Alim"); the card goes by username
 * ("cikgu_alim"). Names per username: itself, its GMV Max identity's display name, and the Seller Center nickname of
 * its LIVEs (last 60 days). A name two hosts share is dropped (it can't tell them apart).
 */
async function hostNames(bid: number, demo: boolean, users: string[], pairs: Pair[]): Promise<Map<string, Set<string>>> {
  const add: [string, string][] = [];
  for (const p of pairs) for (const i of p.ids) if (users.includes(lc(i.user_name)) && nm(i.display_name)) add.push([lc(i.user_name), nm(i.display_name)]);
  if (users.length) {
    const rows = await db
      .prepare(
        `SELECT DISTINCT lower(ltrim(creator_username, '@')) AS u, creator_nickname AS n FROM tiktok_shop_lives
          WHERE brand_user_id = ? AND demo = ? AND creator_nickname IS NOT NULL AND lower(ltrim(creator_username, '@')) = ANY(?::text[])
            AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 60`
      )
      .all<{ u: string; n: string }>(bid, demo, pgArr(users));
    for (const r of rows) if (nm(r.n)) add.push([lc(r.u), nm(r.n)]);
  }
  const by = new Map<string, Set<string>>();
  for (const [u, n] of add) by.set(n, (by.get(n) ?? new Set()).add(u));
  const out = new Map(users.map((u) => [u, new Set([u])]));
  for (const [n, us] of by) if (us.size === 1) out.get([...us][0])?.add(n);
  return out;
}

/**
 * The brand's own LIVE campaigns per host (lower-case username): synced rows of the last 30 days, plus
 * campaigns created through the app in the last 2 days (not synced yet). Deleted ones are left out.
 */
async function knownCampaigns(bid: number, demo: boolean, names: Map<string, Set<string>>): Promise<Map<string, Known[]>> {
  const out = new Map<string, Known[]>();
  if (!names.size) return out;
  const owner = new Map<string, string>();
  for (const [u, set] of names) for (const n of set) owner.set(n, u);
  // Every LIVE campaign of the last 30 days (latest row each), matched to a host in code: the row carries the
  // host's display name, which only the alias map ties to a username.
  const all = await db
    .prepare(
      `SELECT DISTINCT ON (campaign_id) campaign_id, advertiser_id, campaign_name, operation_status, tt_account_name
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo = ? AND promotion_type = 'LIVE' AND tt_account_name IS NOT NULL
          AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 30
        ORDER BY campaign_id, stat_date DESC`
    )
    .all<{ campaign_id: string; advertiser_id: string; campaign_name: string | null; operation_status: string | null; tt_account_name: string }>(bid, demo);
  const rows = all.map((r) => ({ ...r, u: owner.get(nm(r.tt_account_name)) ?? "" })).filter((r) => r.u);
  const gone = new Set(
    (await db
      .prepare(`SELECT object_id FROM ads_write_audit WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'delete' AND status = 'ok'
                  AND at > now() - interval '45 days'`)
      .all<{ object_id: string }>(bid)).map((r) => String(r.object_id)),
  );
  for (const r of rows) {
    if (gone.has(String(r.campaign_id)) || !["ENABLE", "DISABLE"].includes(String(r.operation_status))) continue;
    const list = out.get(r.u) ?? [];
    list.push({ advertiser_id: r.advertiser_id, campaign_id: String(r.campaign_id), name: r.campaign_name ?? String(r.campaign_id), status: String(r.operation_status) });
    out.set(r.u, list);
  }
  return out;
}

/** Campaigns created through the app in the last 2 days: identity_id → campaign (not deleted since). */
async function recentCreates(bid: number): Promise<Map<string, Known>> {
  const rows = await db
    .prepare(
      `SELECT a.advertiser_id, a.object_name, a.verified, a.request_body->'identity_list' AS il FROM ads_write_audit a
        WHERE a.brand_user_id = ? AND a.platform = 'gmv_max' AND a.object_type = 'campaign' AND a.action = 'create'
          AND a.status = 'ok' AND a.mode = 'live' AND a.at > now() - interval '2 days'
          AND a.request_body->>'shopping_ads_type' = 'LIVE'
        ORDER BY a.id DESC`
    )
    .all<{ advertiser_id: string; object_name: string | null; verified: any; il: any }>(bid);
  const out = new Map<string, Known>();
  const gone = new Set(
    (await db
      .prepare(`SELECT object_id FROM ads_write_audit WHERE brand_user_id = ? AND platform = 'gmv_max' AND action = 'delete' AND status = 'ok'
                  AND at > now() - interval '2 days'`)
      .all<{ object_id: string }>(bid)).map((r) => String(r.object_id)),
  );
  for (const r of rows) {
    const v = typeof r.verified === "string" ? JSON.parse(r.verified) : r.verified;
    const cid = String(v?.campaign_id ?? v?.id ?? "");
    const il = typeof r.il === "string" ? JSON.parse(r.il) : r.il;
    const id = Array.isArray(il) && il[0]?.identity_id ? String(il[0].identity_id) : "";
    if (!cid || !id || gone.has(cid) || out.has(id)) continue;
    out.set(id, { advertiser_id: r.advertiser_id, campaign_id: cid, name: r.object_name ?? cid, status: String(v?.operation_status ?? "ENABLE") });
  }
  return out;
}

const TAKEN = "TikTok kata akaun ini sedang dipakai. Kemungkinan besar oleh kempen LIVE lain di luar brand ini, contohnya kedai lain yang dia jual. Tanya host ini. Kad dikemas kini sendiri bila akaun dilepaskan.";
const OFF_BUT_TAKEN = "Kempen anda untuk akaun ini dimatikan. TikTok kata akaun ini sedang dipakai. Kemungkinan besar oleh kempen LIVE lain di luar brand ini, contohnya kedai lain yang dia jual. Tanya host ini. Butang hidupkan semula keluar bila akaun dilepaskan.";
const verdict = (state: CardState, reason: string | null, options: CardOption[] = [], campaign: CardVerdict["campaign"] = null): CardVerdict =>
  ({ state, reason, options, campaign });

/** Per username (as given): can the card offer "Cipta kempen", and if not, why. */
export async function cardCheck(bid: number, usernames: string[]): Promise<{ gate: Gate; verdicts: Record<string, CardVerdict> }> {
  const users = [...new Set(usernames.map(lc).filter((u) => U_RX.test(u)))].slice(0, 40);
  const gate = await writeGate(bid, "gmv_max", "gmv_max:campaign:create_live");
  const verdicts: Record<string, CardVerdict> = {};
  if (!users.length) return { gate, verdicts };
  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  const demo = !!conn?.demo;
  const pairs = await usablePairs(bid);
  const known = await knownCampaigns(bid, demo, await hostNames(bid, demo, users, pairs));
  const created = demo ? new Map<string, Known>() : await recentCreates(bid);
  for (const u of users) {
    const matches = pairs.flatMap((p) => p.ids.filter((i) => lc(i.user_name) === u).map((i) => ({ p, i })));
    const ok = matches.filter((m) => m.i.live_ok);
    const occupied = matches.some((m) => m.i.live_reason === "OCCUPIED");
    const camps = known.get(u) ?? [];
    const ref = (k: Known) => ({ advertiser_id: k.advertiser_id, campaign_id: k.campaign_id, name: k.name });
    // A campaign made through the app in the last 2 days (not synced yet): TikTok may still list the account
    // as free for a few minutes, so it decides — never a second create on top of it.
    const mine = matches.map((m) => created.get(m.i.identity_id)).find(Boolean);
    if (mine) {
      verdicts[u] = verdict("running", "Kempen LIVE akaun ini baru dicipta — belanja iklan muncul dalam ~30 min.", [], ref(mine));
      continue;
    }
    const on = camps.find((k) => k.status === "ENABLE");
    const off = camps.find((k) => k.status === "DISABLE");
    // TikTok's own answer wins over our synced rows: a synced "on" campaign only counts while TikTok says the
    // account is taken (it may have ended or been deleted since).
    if (on && (occupied || !matches.length)) {
      verdicts[u] = verdict("running", "Kempen LIVE akaun ini sudah aktif — belum ada belanja iklan dalam LIVE ini.", [], ref(on));
      continue;
    }
    // TikTok says the account is taken and none of the brand's synced campaigns for it is on. A paused campaign
    // usually does not hold an account (QASTCADE 2 Jan 2027: 33 of 48 paused here were free, 39 of 39 running were taken), so
    // an active campaign outside this brand's data most likely does. TikTok does not name it; the card checks again every minute.
    if (occupied && !ok.length) { verdicts[u] = verdict("elsewhere", off ? OFF_BUT_TAKEN : TAKEN); continue; }
    const options = gate.allowed ? ok.map(({ p, i }) => ({
      advertiser_id: p.adv, advertiser_name: p.adv_name, store_id: p.store.store_id, identity_id: i.identity_id, currency: p.currency,
    })) : [];
    if (off) {
      // Paused: switching it back on is offered first (a new campaign stays possible when TikTok allows it).
      verdicts[u] = verdict("paused", "Kempen LIVE akaun ini dihentikan sementara.", options, ref(off));
      continue;
    }
    if (!pairs.length) { verdicts[u] = verdict("no_account", "Tiada akaun iklan dengan kebenaran eksklusif GMV Max untuk kedai ini."); continue; }
    if (!matches.length) { verdicts[u] = verdict("no_identity", "Akaun ini belum dibenarkan untuk iklan LIVE kedai (GMV Max)."); continue; }
    if (ok.length) {
      verdicts[u] = gate.allowed ? verdict("ok", null, options) : verdict("locked", gate.reason ?? "Kawalan iklan dikunci");
      continue;
    }
    if (occupied) { verdicts[u] = verdict("elsewhere", TAKEN); continue; }
    if (matches.some((m) => m.i.live_reason === "UNAUTHORIZED")) { verdicts[u] = verdict("unauthorized", "Akaun TikTok ini belum dibenarkan untuk LIVE GMV Max."); continue; }
    verdicts[u] = verdict("unauthorized", "Akaun TikTok ini tidak tersedia untuk LIVE GMV Max.");
  }
  return { gate, verdicts };
}

/* ── Defaults ───────────────────────────────────────────────────── */

const round1 = (n: number) => Math.round(n * 10) / 10;
const ceil1 = (n: number) => Math.ceil(n * 10 - 1e-9) / 10;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Round an amount in the account's currency up to a tidy step (RM10, IDR 10,000 …). */
const tidyUp = (amount: number, perMyr: number) => {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(10 * perMyr)));
  return Math.ceil(amount / unit - 1e-9) * unit;
};

export type CardDefaults = {
  advertiser_id: string; advertiser_name: string; store_id: string; identity_id: string; username: string;
  currency: string; per_myr: number; name: string; request_id: string;
  budget: number; budget_src: "history" | "tiktok" | "floor";
  roi: number | null; roi_src: "tiktok" | "breakeven" | "host7d" | "median" | null;
  recommend: { roas_bid: number | null; budget: number | null } | null;
  /** Brand break-even ROI; null for a granted marketer (the margin reveals product cost) or without a margin. */
  break_even: number | null;
  /** Promotion days on at the default ROI (off when ROI × 90% falls under break-even). */
  promo_on: boolean;
  /** Balance (RM) at the last reading, when one is recent; null = unknown (nothing shown). */
  balance_rm: number | null;
  shop_ads: boolean;
};

/** LIVE spend per MYT day (RM) of this host over the last 14 days, days with spend only. */
async function hostDays(bid: number, demo: boolean, names: string[]): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT (launched_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS d, SUM(cost)::float8 AS c FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND demo = ? AND lower(tt_account_name) = ANY(?::text[]) AND launched_at > now() - interval '14 days'
        GROUP BY 1 HAVING SUM(cost) > 0`
    )
    .all<{ d: string; c: number }>(bid, demo, pgArr(names));
  return rows.map((r) => Number(r.c)).filter((c) => c > 0);
}

/** The host's LIVE ROI over 7 days (GMV Max room gross ÷ room cost), or null. */
async function hostRoi7(bid: number, demo: boolean, names: string[]): Promise<number | null> {
  const r = await db
    .prepare(
      `SELECT SUM(gross_revenue)::float8 AS g, SUM(cost)::float8 AS c FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND demo = ? AND lower(tt_account_name) = ANY(?::text[]) AND launched_at > now() - interval '7 days'`
    )
    .get<{ g: number | null; c: number | null }>(bid, demo, pgArr(names));
  return r?.c && r.c > 0 && r.g && r.g > 0 ? r.g / r.c : null;
}

/** Median ROI target of the brand's LIVE campaigns that are on (base target where known). */
async function brandMedianRoi(bid: number, demo: boolean): Promise<number | null> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (campaign_id) campaign_id, advertiser_id, roas_bid::float8 AS roas_bid, operation_status FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo = ? AND promotion_type = 'LIVE' AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 7
        ORDER BY campaign_id, stat_date DESC`
    )
    .all<{ campaign_id: string; advertiser_id: string; roas_bid: number | null; operation_status: string | null }>(bid, demo);
  const live = rows.filter((r) => r.operation_status === "ENABLE");
  const infos = await getInfos(bid, live.map((r) => ({ campaign_id: String(r.campaign_id), advertiser_id: r.advertiser_id })), 7 * 24 * 60);
  const xs = live.map((r) => infos.get(String(r.campaign_id))?.base ?? r.roas_bid).filter((x): x is number => x != null && x > 0);
  return xs.length ? median(xs) : null;
}

/** Campaign name: the brand's own pattern when 2+ recent LIVE campaigns share one, else "LIVE – host". */
async function campaignName(bid: number, demo: boolean, host: string, fill: string = host): Promise<string> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (campaign_id) campaign_name, tt_account_name FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND demo = ? AND promotion_type = 'LIVE' AND campaign_name IS NOT NULL AND tt_account_name IS NOT NULL
          AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 30
        ORDER BY campaign_id, stat_date DESC LIMIT 40`
    )
    .all<{ campaign_name: string; tt_account_name: string }>(bid, demo);
  const count = new Map<string, number>();
  for (const r of rows) {
    const name = String(r.campaign_name);
    const acc = String(r.tt_account_name);
    const at = name.toLowerCase().indexOf(acc.toLowerCase());
    if (at < 0 || !acc) continue;
    const tpl = (name.slice(0, at) + "{host}" + name.slice(at + acc.length)).replace(/\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?/g, "{date}");
    count.set(tpl, (count.get(tpl) ?? 0) + 1);
  }
  const best = [...count.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!best) return `LIVE – ${host}`;
  const d = new Date(Date.now() + 8 * 3600_000);
  const ddmm = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return best.replace("{host}", fill).replace(/\{date\}/g, ddmm).slice(0, 512);
}

/**
 * The agreed defaults for one host (owner 22-12-2026):
 *  ROI    TikTok's recommendation for the host, never above it; floor = break-even (1 ÷ margin) when a margin is
 *         set, rounded up to 1 decimal. No recommendation → the host's 7-day LIVE ROI, else the median target
 *         of the brand's LIVE campaigns that are on.
 *  Budget host spent on LIVE on 3+ of the last 14 days → 2 × the median daily spend (rounded up to RM10);
 *         else TikTok's recommended budget. Floor RM100. In the ad account's currency.
 * Re-reads the shop's identities fresh (the button was decided on a cache up to 3 min old).
 */
export async function cardDefaults(bid: number, adv: string, storeId: string, username: string, opts: { marketer?: boolean } = {}): Promise<CardDefaults> {
  const u = lc(username);
  if (!U_RX.test(u)) throw new CardError("Permintaan tidak sah.");
  const got = await createContext(bid, adv);
  if (!got) throw new CardError("Akaun iklan tidak dijumpai untuk brand ini.");
  if (got.ctx.source === "none") throw new CardError("Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max.");
  const pair = (await usablePairs(bid, { adv, store: storeId })).find((p) => p.adv === adv && p.store.store_id === storeId);
  if (!pair) throw new CardError("Akaun iklan ini tiada kebenaran eksklusif GMV Max untuk kedai ini — urus di TikTok Ads Manager.");
  const idn = pair.ids.find((i) => lc(i.user_name) === u);
  if (!idn) throw new CardError("Akaun ini belum dibenarkan untuk iklan LIVE kedai (GMV Max).");
  if (!idn.live_ok)
    throw new CardError(idn.live_reason === "OCCUPIED" ? TAKEN
      : "Akaun TikTok ini belum dibenarkan untuk LIVE GMV Max.");
  const demo = got.conn.demo;
  const currency = got.ctx.currency || HOME_CURRENCY;
  const per = currency === HOME_CURRENCY ? 1 : (await rateMap(bid)).get(currency) ?? 0;
  if (!(per > 0)) throw new CardError("Tiada kadar tukaran untuk mata wang akaun iklan ini — tetapkan di tab Sambungan.");

  const names = [...((await hostNames(bid, demo, [u], [pair])).get(u) ?? [u])];
  const rec = await recommendNew(bid, adv, got.conn, pair.store, "LIVE", idn.identity_id, []);
  const margin = await getMargin(bid);
  const be = margin ? breakEvenRoi(margin, await liveAov(bid)) : null;

  // ROI target
  let roi: number | null = null;
  let roiSrc: CardDefaults["roi_src"] = null;
  if (rec?.roas_bid && rec.roas_bid > 0) {
    roi = round1(rec.roas_bid);
    roiSrc = "tiktok";
  } else {
    const h = await hostRoi7(bid, demo, names);
    if (h) { roi = round1(h); roiSrc = "host7d"; }
    else {
      const m = await brandMedianRoi(bid, demo);
      if (m) { roi = round1(m); roiSrc = "median"; }
    }
  }
  if (be && roi != null && roi < be) {
    const floor = ceil1(be);
    // The card says why: "TikTok's suggestion X is under break-even" (recommend.roas_bid vs this ROI).
    if (roiSrc === "tiktok") roiSrc = "breakeven";
    roi = floor;
  }
  if (roi != null && roi > 100) roi = 100;

  // Daily budget (account currency)
  const days = await hostDays(bid, demo, names);
  let budget: number;
  let budgetSrc: CardDefaults["budget_src"];
  if (days.length >= 3) {
    budget = tidyUp(Math.ceil((2 * median(days)) / 10 - 1e-9) * 10 * per, per);
    budgetSrc = "history";
  } else if (rec?.budget && rec.budget > 0) {
    budget = tidyUp(rec.budget, per);
    budgetSrc = "tiktok";
  } else {
    budget = tidyUp(CARD_BUDGET_FLOOR_RM * per, per);
    budgetSrc = "floor";
  }
  const floor = tidyUp(CARD_BUDGET_FLOOR_RM * per, per);
  if (budget < floor) { budget = floor; budgetSrc = "floor"; }

  // Balance: the last reading (Baki akaun alerts), when it is under a day old. Unknown → nothing shown.
  const bal = demo ? null : await db
    .prepare(`SELECT balance_rm::float8 AS b FROM ads_balance_alerts WHERE brand_user_id = ? AND advertiser_id = ? AND balance_rm IS NOT NULL
                AND checked_at > now() - interval '24 hours'`)
    .get<{ b: number }>(bid, adv);

  return {
    advertiser_id: adv, advertiser_name: pair.adv_name, store_id: storeId, identity_id: idn.identity_id, username: idn.user_name ?? username,
    currency, per_myr: per, name: await campaignName(bid, demo, idn.user_name ?? username, idn.display_name?.trim() || idn.user_name || username), request_id: newRequestId(),
    budget, budget_src: budgetSrc, roi, roi_src: roiSrc, recommend: rec,
    break_even: be && !opts.marketer ? Math.round(be * 100) / 100 : null, promo_on: roi != null && cardPromoOn(roi, be),
    balance_rm: bal?.b ?? null, shop_ads: idn.shop_ads,
  };
}

/* ── One create per host at a time ──────────────────────────────── */

const claimKey = (identityId: string) => `lcc:claim:${identityId}`;

/**
 * Server-side guard (GMV Max → Cipta and the card): a LIVE create for this TikTok account claims it for
 * 10 minutes; a second create for the same account in that time is refused. Released when the create
 * did not happen (error / test mode), so a retry is possible at once.
 */
export async function claimLiveCreate(bid: number, identityId: string): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, '{}'::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()
        WHERE ads_account_cache.fetched_at < now() - interval '10 minutes'
       RETURNING 1 AS ok`
    )
    .get<{ ok: number }>(bid, claimKey(identityId));
  return !!r;
}
export async function releaseLiveCreate(bid: number, identityId: string): Promise<void> {
  await db.prepare("DELETE FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, claimKey(identityId)).catch(() => null);
}
