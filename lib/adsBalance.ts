import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { TikTokError, decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { getConn, smartAccounts } from "@/lib/adsSmart";
import { demoBalance } from "@/lib/adsControl";
import { notify, postWebhook } from "@/lib/adsRuleEngine";

/**
 * WP-01 Amaran baki rendah (AdRate SOL-LOWBAL): per ad account (GMV Max and TTAM-only alike) the brand turns an
 * alert on in Sambungan with a threshold in RM, or in days of spend left (7-day average). The ads cron reads the
 * balances once an hour (only while an alert is on) and the page's "Semak sekarang" reads them on demand.
 *
 * Balance: /advertiser/info/ `balance` (the account's own currency → RM with the brand's rate). An account that
 * shows 0 but still spends is funded by its Business Center: /advertiser/balance/get/ (its BC budget left) or the
 * BC's shared pool, /bc/balance/get/ — one alert per pool. Read only: nothing here writes to TikTok.
 *
 * One alert per drop: state ok → low (or → error when the balance can't be read) sends one bell item
 * (brand_notifications) and one webhook line; it alerts again only after the balance recovers and drops again.
 * No WhatsApp.
 */

export type BalMode = "rm" | "days";
export type BalState = "ok" | "low" | "error";
export type BalSource = "account" | "bc_budget" | "bc_pool" | "demo";
export type BalRow = {
  advertiser_id: string; advertiser_name: string; currency: string;
  enabled: boolean; mode: BalMode; threshold: number; state: BalState;
  balance: number | null; balance_rm: number | null; avg7_rm: number; days_left: number | null;
  source: BalSource | null; pool_id: string | null; pool_name: string | null; last_error: string | null;
  checked_at: string | null; alerted_at: string | null;
  /** Below the threshold now (shown even while the alert is off). */
  low_now: boolean;
  billing_url: string;
};

export const BAL_LIMITS = { rmMax: 1_000_000, daysMax: 60, defaultRm: 100, defaultDays: 3 };
/** TikTok Ads Manager → Payment for one ad account ("Tambah baki"). */
export const billingUrl = (adv: string) => `https://ads.tiktok.com/i18n/account/payment?aadvid=${encodeURIComponent(adv)}`;
/** How often the cron re-reads an account with an alert on. */
export const BAL_EVERY_MIN = 55;

const mytToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);

type Setting = {
  advertiser_id: string; enabled: boolean; mode: BalMode; threshold: number; state: BalState;
  balance: number | null; currency: string | null; balance_rm: number | null; avg7_rm: number | null; days_left: number | null;
  source: BalSource | null; pool_id: string | null; pool_name: string | null; last_error: string | null;
  checked_at: string | null; alerted_at: string | null;
};

async function settings(bid: number): Promise<Map<string, Setting>> {
  const rows = await db
    .prepare(
      `SELECT advertiser_id, enabled, mode, threshold::float8 AS threshold, state, balance::float8 AS balance, currency,
              balance_rm::float8 AS balance_rm, avg7_rm::float8 AS avg7_rm, days_left::float8 AS days_left, source, pool_id,
              pool_name, last_error,
              to_char(checked_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS checked_at,
              to_char(alerted_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS alerted_at
         FROM ads_balance_alerts WHERE brand_user_id = ?`
    )
    .all<Setting>(bid);
  return new Map(rows.map((r) => [r.advertiser_id, r]));
}

/** 7-day average daily spend (RM, synced data: GMV Max campaigns + TTAM-only accounts), yesterday back. */
async function avg7(bid: number, demo: boolean): Promise<Map<string, number>> {
  const today = mytToday();
  const rows = await db
    .prepare(
      `SELECT advertiser_id, SUM(c)::float8 AS cost FROM (
         SELECT advertiser_id, cost AS c FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date - 7 AND stat_date < ?::date
         UNION ALL
         SELECT advertiser_id, spend AS c FROM tiktok_ttam_daily
          WHERE brand_user_id = ? AND demo = ? AND stat_date >= ?::date - 7 AND stat_date < ?::date
       ) x GROUP BY 1`
    )
    .all<{ advertiser_id: string; cost: number }>(bid, demo, today, today, bid, demo, today, today);
  return new Map(rows.map((r) => [r.advertiser_id, (Number(r.cost) || 0) / 7]));
}

const lowOf = (mode: BalMode, threshold: number, balanceRm: number | null, daysLeft: number | null) =>
  balanceRm != null && (mode === "rm" ? balanceRm <= threshold : daysLeft != null && daysLeft <= threshold);

/** The page: every ad account of the brand with its alert setting and the last reading. */
export async function listBalances(bid: number): Promise<{ demo: boolean; connected: boolean; rows: BalRow[] }> {
  const conn = await getConn(bid);
  if (!conn) return { demo: false, connected: false, rows: [] };
  const demo = !!conn.demo;
  const [accounts, set, avg] = await Promise.all([smartAccounts(bid, demo), settings(bid), avg7(bid, demo)]);
  return {
    demo, connected: true,
    rows: accounts.map((a) => {
      const s = set.get(a.advertiser_id);
      const mode: BalMode = s?.mode ?? "rm";
      const threshold = s?.threshold ?? BAL_LIMITS.defaultRm;
      const balanceRm = s?.balance_rm ?? null;
      const daysLeft = s?.days_left ?? null;
      return {
        advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name, currency: s?.currency || a.currency || HOME_CURRENCY,
        enabled: !!s?.enabled, mode, threshold, state: s?.enabled ? s.state : "ok",
        balance: s?.balance ?? null, balance_rm: balanceRm, avg7_rm: r2(avg.get(a.advertiser_id) ?? s?.avg7_rm ?? 0) ?? 0,
        days_left: daysLeft, source: s?.source ?? null, pool_id: s?.pool_id ?? null, pool_name: s?.pool_name ?? null,
        last_error: s?.last_error ?? null, checked_at: s?.checked_at ?? null, alerted_at: s?.alerted_at ?? null,
        low_now: lowOf(mode, threshold, balanceRm, daysLeft), billing_url: billingUrl(a.advertiser_id),
      };
    }),
  };
}

/** Save one account's alert. A change re-arms it (the next reading may alert at once). */
export async function saveBalanceAlert(bid: number, by: number, adv: string, v: { enabled: boolean; mode: BalMode; threshold: number }) {
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung TikTok dahulu.");
  if (!(await smartAccounts(bid, !!conn.demo)).some((a) => a.advertiser_id === adv)) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const mode: BalMode = v.mode === "days" ? "days" : "rm";
  const t = Number(v.threshold);
  const max = mode === "rm" ? BAL_LIMITS.rmMax : BAL_LIMITS.daysMax;
  if (!Number.isFinite(t) || t < (mode === "rm" ? 0.01 : 0.1) || t > max)
    throw new Error(mode === "rm" ? `Had baki mesti antara RM0.01 dan RM${max.toLocaleString("en-MY")}.` : `Had hari mesti antara 0.1 dan ${max} hari.`);
  await db
    .prepare(
      `INSERT INTO ads_balance_alerts (brand_user_id, advertiser_id, enabled, mode, threshold, state, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, 'ok', now(), ?)
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET enabled = EXCLUDED.enabled, mode = EXCLUDED.mode,
         threshold = EXCLUDED.threshold, state = 'ok', updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(bid, adv, !!v.enabled, mode, Math.round(t * 100) / 100, by);
}

type Read = { balance: number | null; currency: string | null; source: BalSource; pool_id: string | null; pool_name: string | null; error: string | null };

/** A TikTok failure as text the brand can act on: TikTok's message + code + request_id (never a token). */
const why = (e: any) => {
  const m = String(e?.message || e).replace(/\s+/g, " ").slice(0, 140);
  return e instanceof TikTokError ? `${m} (kod ${e.code}${e.requestId ? `, request_id ${e.requestId}` : ""})` : m;
};
const listOf = (d: any): any[] => d?.advertiser_account_list ?? d?.list ?? [];

/** TikTok readings for these accounts (read only). */
async function readLive(token: string, advs: string[], avg: Map<string, number>): Promise<Map<string, Read>> {
  const out = new Map<string, Read>();
  const owner = new Map<string, string>();
  for (let i = 0; i < advs.length; i += 100) {
    const part = advs.slice(i, i + 100);
    try {
      const d = await ttFetch("/advertiser/info/", { token, query: { advertiser_ids: part, fields: ["advertiser_id", "balance", "currency", "status", "owner_bc_id"] } });
      for (const a of d?.list ?? []) {
        out.set(String(a.advertiser_id), { balance: num(a.balance), currency: a.currency ? String(a.currency) : null, source: "account", pool_id: null, pool_name: null, error: null });
        if (a.owner_bc_id) owner.set(String(a.advertiser_id), String(a.owner_bc_id));
      }
    } catch (e: any) {
      for (const a of part) out.set(a, { balance: null, currency: null, source: "account", pool_id: null, pool_name: null, error: why(e) });
    }
    for (const a of part)
      if (!out.has(a)) out.set(a, { balance: null, currency: null, source: "account", pool_id: null, pool_name: null, error: "TikTok tidak memulangkan akaun ini — semak akses." });
  }
  // 0 but still spending → funded by a Business Center: its budget left for the account, or the BC's shared pool.
  const pool = new Set(advs.filter((a) => out.get(a)?.balance === 0 && (avg.get(a) ?? 0) > 0));
  if (!pool.size) return out;
  const found = new Set<string>();
  const reason = new Map<string, string>();

  // The BCs this token can see (names); a failure here is reported, not swallowed.
  let bcs: { id: string; name: string }[] = [];
  let bcErr: string | null = null;
  try {
    bcs = ((await ttFetch("/bc/get/", { token, query: { page_size: 50 } }))?.list ?? [])
      .map((x: any) => ({ id: String(x?.bc_info?.bc_id ?? x?.bc_id ?? ""), name: String(x?.bc_info?.name ?? x?.name ?? "") }))
      .filter((x: { id: string }) => x.id);
  } catch (e: any) {
    bcErr = why(e);
  }
  // The owning BC of each pooled account first (advertiser/info owner_bc_id), then the other visible BCs.
  const ids = [...new Set([...[...pool].map((a) => owner.get(a)).filter((x): x is string => !!x), ...bcs.map((b) => b.id)])].slice(0, 5);

  for (const bcId of ids) {
    if ([...pool].every((a) => found.has(a))) break;
    const name = bcs.find((b) => b.id === bcId)?.name || bcId;
    // TikTok: page_size 1..50.
    const rows: any[] = [];
    let listErr: string | null = null;
    for (let page = 1; page <= 3; page++) {
      try {
        const d = await ttFetch("/advertiser/balance/get/", { token, query: { bc_id: bcId, page, page_size: 50 } });
        rows.push(...listOf(d));
        if (Number(d?.page_info?.total_page ?? 1) <= page) break;
      } catch (e: any) {
        listErr = why(e);
        break;
      }
    }
    if (listErr) {
      for (const a of pool) if (!found.has(a) && (owner.get(a) === bcId || !owner.get(a)))
        reason.set(a, `Baki akaun dalam Business Center ${name} tidak dapat dibaca: ${listErr}`);
      continue;
    }
    const inPool: string[] = [];
    for (const x of rows) {
      const id = String(x?.advertiser_id ?? "");
      if (!pool.has(id) || found.has(id)) continue;
      const cur = x?.currency ? String(x.currency) : out.get(id)?.currency ?? null;
      const mode = String(x?.budget_mode ?? "");
      if (mode && !/UNLIMIT/i.test(mode)) {
        // budget_remaining comes only on request, one account per call (TikTok: page_size 1 with `fields`).
        try {
          const d = await ttFetch("/advertiser/balance/get/", {
            token, query: { bc_id: bcId, page: 1, page_size: 1, fields: ["budget_remaining"], filtering: { keyword: id } },
          });
          const y = listOf(d).find((z: any) => String(z?.advertiser_id) === id);
          const rem = num(y?.budget_remaining);
          if (rem != null) {
            out.set(id, { balance: rem, currency: cur, source: "bc_budget", pool_id: bcId, pool_name: name, error: null });
            found.add(id);
            continue;
          }
        } catch (e: any) {
          reason.set(id, `Bajet Business Center tidak dapat dibaca: ${why(e)}`);
        }
      }
      const own = num(x?.valid_account_balance) ?? num(x?.account_balance);
      if (own != null && own > 0) {
        out.set(id, { balance: own, currency: cur, source: "account", pool_id: null, pool_name: null, error: null });
        found.add(id);
      } else inPool.push(id);
    }
    if (inPool.length) {
      try {
        const b = await ttFetch("/bc/balance/get/", { token, query: { bc_id: bcId } });
        const bal = num(b?.valid_account_balance) ?? num(b?.account_balance) ?? num(b?.cash_balance);
        for (const id of inPool) {
          out.set(id, {
            balance: bal, currency: b?.currency ? String(b.currency) : out.get(id)?.currency ?? null, source: "bc_pool", pool_id: bcId, pool_name: name,
            error: bal == null ? "Baki Business Center tidak dapat dibaca." : null,
          });
          found.add(id);
        }
      } catch (e: any) {
        const msg = /finance/i.test(String(e?.message || ""))
          ? `Pengguna yang menyambung TikTok tiada peranan kewangan dalam Business Center ${name} — minta Admin BC beri peranan Finance Manager atau Finance Analyst, kemudian semak semula.`
          : `Baki Business Center ${name} tidak dapat dibaca: ${why(e)}`;
        for (const id of inPool) reason.set(id, msg);
      }
    }
  }
  for (const id of pool)
    if (!found.has(id))
      out.set(id, {
        ...out.get(id)!, balance: null,
        error: reason.get(id)
          ?? (bcErr ? `Akaun ini dibiayai Business Center — senarai Business Center tidak dapat dibaca: ${bcErr}`
            : ids.length ? "Akaun ini dibiayai Business Center tetapi tiada dalam senarai baki Business Center yang boleh dibaca."
              : "Akaun ini dibiayai Business Center — tiada Business Center yang boleh dibaca dengan sambungan ini."),
      });
  return out;
}

const money = (cur: string, n: number | null) => (n == null ? "—" : `${cur === HOME_CURRENCY ? "RM" : `${cur} `}${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export type BalCheck = { checked: number; alerts: number; errors: number };

/**
 * Read the balances now and alert on a drop. `onlyEnabled`: the cron (accounts with an alert on only);
 * otherwise every account (Semak sekarang — the page shows every balance).
 */
export async function checkBalances(bid: number, o: { onlyEnabled: boolean; lane: "ui" | "sync"; budgetMs: number }): Promise<BalCheck> {
  const conn = await getConn(bid);
  if (!conn) return { checked: 0, alerts: 0, errors: 0 };
  const demo = !!conn.demo;
  const [accounts, set, avg, rates] = await Promise.all([smartAccounts(bid, demo), settings(bid), avg7(bid, demo), rateMap(bid)]);
  const want = accounts.filter((a) => !o.onlyEnabled || set.get(a.advertiser_id)?.enabled);
  if (!want.length) return { checked: 0, alerts: 0, errors: 0 };
  let reads: Map<string, Read>;
  if (demo) {
    reads = new Map(want.map((a) => [a.advertiser_id, { balance: demoBalance(a.advertiser_id, avg.get(a.advertiser_id) ?? 0), currency: a.currency, source: "demo" as BalSource, pool_id: null, pool_name: null, error: null }]));
  } else if (!conn.access_token_enc) {
    reads = new Map(want.map((a) => [a.advertiser_id, { balance: null, currency: null, source: "account" as BalSource, pool_id: null, pool_name: null, error: "Sambungan TikTok tiada token — sambung semula." }]));
  } else {
    const token = decryptToken(conn.access_token_enc);
    reads = await withTtContext(bid, o.lane, o.budgetMs, () => readLive(token, want.map((a) => a.advertiser_id), avg));
  }

  // Pool: days of spend = the pool's balance over every pooled account's spend.
  const poolSpend = new Map<string, number>();
  for (const [id, r] of reads) if (r.source === "bc_pool" && r.pool_id) poolSpend.set(r.pool_id, (poolSpend.get(r.pool_id) ?? 0) + (avg.get(id) ?? 0));

  type Alert = { adv: string; name: string; kind: "low" | "error"; r: Read; balRm: number | null; days: number | null; s: Setting | undefined };
  const alerts: Alert[] = [];
  let errors = 0;
  for (const a of want) {
    const r = reads.get(a.advertiser_id)!;
    const s = set.get(a.advertiser_id);
    const cur = r.currency || a.currency || HOME_CURRENCY;
    const per = cur === HOME_CURRENCY ? 1 : rates.get(cur) ?? null;
    const balRm = r.balance == null || !per ? null : r.balance / per;
    const spend = r.source === "bc_pool" && r.pool_id ? poolSpend.get(r.pool_id) ?? 0 : avg.get(a.advertiser_id) ?? 0;
    const days = balRm != null && spend > 0 ? balRm / spend : null;
    const error = r.error ?? (r.balance != null && !per ? `Tiada kadar tukaran untuk ${cur} — tetapkan di Profil → Tukaran Mata Wang.` : null);
    if (error) errors++;
    const enabled = !!s?.enabled;
    const mode: BalMode = s?.mode ?? "rm";
    const state: BalState = !enabled ? "ok" : error ? "error" : lowOf(mode, s!.threshold, balRm, days) ? "low" : "ok";
    if (enabled && state !== "ok" && s?.state !== state) alerts.push({ adv: a.advertiser_id, name: a.advertiser_name, kind: state, r, balRm, days, s });
    await db
      .prepare(
        `INSERT INTO ads_balance_alerts (brand_user_id, advertiser_id, state, balance, currency, balance_rm, avg7_rm, days_left, source,
                                         pool_id, pool_name, last_error, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now())
         ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET state = EXCLUDED.state, balance = EXCLUDED.balance,
           currency = EXCLUDED.currency, balance_rm = EXCLUDED.balance_rm, avg7_rm = EXCLUDED.avg7_rm, days_left = EXCLUDED.days_left,
           source = EXCLUDED.source, pool_id = EXCLUDED.pool_id, pool_name = EXCLUDED.pool_name, last_error = EXCLUDED.last_error,
           checked_at = now()`
      )
      .run(bid, a.advertiser_id, state, r.balance, cur, r2(balRm), r2(avg.get(a.advertiser_id) ?? 0), days == null ? null : Math.round(days * 10) / 10,
        r.source, r.pool_id, r.pool_name, error);
  }

  // One alert per account — or per Business Center pool.
  const sent = new Set<string>();
  let n = 0;
  for (const x of alerts) {
    const link = "/brand?tab=sambungan#baki";
    if (x.kind === "error") {
      await notify(bid, { kind: "balance_error", title: "Baki akaun iklan {a} tidak dapat dibaca", body: x.r.error ?? null, params: { a: x.name }, link });
      await postWebhook(bid, `⚠ Baki akaun iklan ${x.name} (${x.adv}) tidak dapat dibaca: ${x.r.error ?? "—"}`).catch(() => null);
    } else if (x.r.source === "bc_pool" && x.r.pool_id) {
      if (sent.has(x.r.pool_id)) continue;
      sent.add(x.r.pool_id);
      const names = alerts.filter((y) => y.kind === "low" && y.r.pool_id === x.r.pool_id).map((y) => y.name);
      const bal = money(x.r.currency || HOME_CURRENCY, x.r.balance);
      await notify(bid, {
        kind: "balance_low", title: "Baki Business Center rendah: {bc} — {bal}",
        body: x.days != null ? "Kira-kira {d} hari belanja lagi untuk {list}. Tambah baki sebelum iklan berhenti." : "Untuk {list}. Tambah baki sebelum iklan berhenti.",
        params: { bc: x.r.pool_name ?? x.r.pool_id, bal, d: x.days == null ? "" : x.days.toFixed(1), list: names.join(", ") }, link,
      });
      await postWebhook(bid, `⚠ Baki Business Center ${x.r.pool_name ?? x.r.pool_id} rendah: ${bal}${x.days != null ? ` (~${x.days.toFixed(1)} hari belanja)` : ""} — ${names.join(", ")}. Tambah baki: https://business.tiktok.com/`).catch(() => null);
    } else {
      const bal = money(x.r.currency || HOME_CURRENCY, x.r.balance);
      await notify(bid, {
        kind: "balance_low", title: "Baki rendah: {a} — {bal}",
        body: x.days != null ? "Kira-kira {d} hari belanja lagi. Tambah baki sebelum iklan berhenti." : "Tambah baki sebelum iklan berhenti.",
        params: { a: x.name, bal, d: x.days == null ? "" : x.days.toFixed(1) }, link,
      });
      await postWebhook(bid, `⚠ Baki akaun iklan ${x.name} (${x.adv}) rendah: ${bal}${x.days != null ? ` (~${x.days.toFixed(1)} hari belanja)` : ""}. Tambah baki: ${billingUrl(x.adv)}`).catch(() => null);
    }
    n++;
  }
  if (alerts.length)
    await db.prepare(`UPDATE ads_balance_alerts SET alerted_at = now() WHERE brand_user_id = ? AND advertiser_id = ANY(?::text[])`)
      .run(bid, alerts.map((x) => x.adv));
  return { checked: want.length, alerts: n, errors };
}

/** The cron: brands with an alert on whose last reading is over BAL_EVERY_MIN old, within the time budget. */
export async function runDueBalances(budgetMs: number): Promise<{ bid: number; r: BalCheck | null; error?: string }[]> {
  const t0 = Date.now();
  const due = await db
    .prepare(
      `SELECT brand_user_id::int AS bid FROM ads_balance_alerts WHERE enabled
        GROUP BY 1 HAVING MIN(COALESCE(checked_at, 'epoch'::timestamptz)) < now() - make_interval(mins => ?) ORDER BY MIN(checked_at) NULLS FIRST LIMIT 20`
    )
    .all<{ bid: number }>(BAL_EVERY_MIN);
  const out: { bid: number; r: BalCheck | null; error?: string }[] = [];
  for (const { bid } of due) {
    const left = budgetMs - (Date.now() - t0);
    if (left < 8_000) break;
    try {
      out.push({ bid, r: await checkBalances(bid, { onlyEnabled: true, lane: "sync", budgetMs: Math.min(25_000, left - 3_000) }) });
    } catch (e: any) {
      out.push({ bid, r: null, error: String(e?.message || e).slice(0, 160) });
      // Don't retry a failing brand every minute.
      await db.prepare("UPDATE ads_balance_alerts SET checked_at = now() WHERE brand_user_id = ? AND enabled").run(bid).catch(() => null);
    }
  }
  return out;
}
