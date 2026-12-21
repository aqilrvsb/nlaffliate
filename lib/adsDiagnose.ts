import db from "@/lib/db";
import { bidRecommend, campaignState } from "@/lib/adsGmv";
import { demoBalance } from "@/lib/adsControl";
import { whoOf } from "@/lib/adsSelfChange";
import { aovOf, breakEvenRoi } from "@/lib/margin";
import { getMargin } from "@/lib/marginStore";

/**
 * H6 "Kenapa tak spend?" — why a GMV Max campaign spends far below its budget.
 * Rule-based and read only: no AI, no writes. Stored data, plus the one fresh
 * /campaign/gmv_max/info/ read campaignState() already makes (through the TikTok limiter).
 * TikTok's bid recommendation is read from our 6-hour cache only (never fetched here).
 * Texts are BM keys with {vars}; the page translates them.
 */

export type DiagKey = "status" | "program" | "live" | "roi" | "budget" | "creatives" | "learning" | "balance" | "currency";
export type DiagState = "ok" | "bad" | "info" | "unknown";
export type DiagFix = "status" | "budget_roi" | "creatives" | "currency";
export type DiagRow = {
  key: DiagKey; state: DiagState; text: string; vars?: Record<string, string | number>;
  /** A second sentence (same vars). */
  note?: string;
  fix?: DiagFix;
  /** Bajet & ROI opened from this row: start from these values (null = keep). */
  prefill?: { roas_bid: number | null; budget: number | null };
};

export type DiagInput = {
  now: number;
  type: "LIVE" | "PRODUCT";
  status: string;
  /** campaign_id status read live from TikTok just now (false = our stored copy). */
  status_fresh: boolean;
  demo: boolean;
  schedule_start: string | null; schedule_end: string | null;
  bid_type: string | null; roas_bid: number | null;
  /** Budget (and balance, recommendation) in the ad account's own currency. */
  budget: number | null; currency: string;
  /** Spend / GMV are stored in RM — compared with the budget in RM (null: no exchange rate). */
  budget_rm: number | null;
  today_spend: number; d7_spend: number; d7_gmv: number;
  pause: { changelog: boolean; today: { who: "promo" | "auto" | "system"; at: string } | null; brand_today: number };
  live: { handle: string | null; on_air: boolean | null; checked_at: string | null };
  rec: { roas_bid: number | null; budget: number | null } | null;
  creatives: { total: number; active: number; excluded: number } | null;
  learn_until: string | null;
  account: { balance: number | null; zero_spending: boolean; at: string | null } | null;
  no_rate: boolean;
  break_even: number | null;
};

const r1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
export function fmtMoney(n: number, cur: string) {
  const v = n.toLocaleString("en-MY", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return cur === "MYR" ? `RM${v}` : `${cur} ${v}`;
}
/** "YYYY-MM-DD HH:mm:ss" (UTC) or ISO → epoch ms. */
export function utcMs(s: string | null | undefined): number | null {
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) ? `${s.replace(" ", "T")}Z` : s;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}
/** epoch ms → "DD-MM HH:mm" MYT. */
export function mytLabel(ms: number) {
  const d = new Date(ms + 8 * 3600_000).toISOString();
  return `${d.slice(8, 10)}-${d.slice(5, 7)} ${d.slice(11, 16)}`;
}

/** The checks, in the owner's order. Pure (unit-tested). */
export function diagnose(x: DiagInput): DiagRow[] {
  const out: DiagRow[] = [];
  const cur = x.currency;

  // 1. Status / schedule.
  const start = utcMs(x.schedule_start);
  const end = utcMs(x.schedule_end);
  if (x.status === "DELETE") out.push({ key: "status", state: "bad", text: "Kempen ini sudah dipadam." });
  else if (x.status === "DISABLE")
    out.push({ key: "status", state: "bad", text: "Kempen dihentikan sementara — iklan tak akan spend sehingga diaktifkan.", fix: "status" });
  else if (start != null && start > x.now)
    out.push({ key: "status", state: "bad", text: "Kempen belum bermula — dijadual mula {d} MYT.", vars: { d: mytLabel(start) } });
  else if (end != null && end < x.now)
    out.push({ key: "status", state: "bad", text: "Kempen sudah tamat pada {d} MYT.", vars: { d: mytLabel(end) } });
  else
    out.push({
      key: "status", state: "ok",
      text: x.demo ? "Kempen aktif." : x.status_fresh ? "Kempen aktif (dibaca terus dari TikTok)." : "Kempen aktif (data simpanan — TikTok tak dapat dibaca sekarang).",
    });

  // 2. Paused by TikTok itself (Growth Reinvestment / promotion programme / automatic rules).
  if (!x.pause.changelog)
    out.push({ key: "program", state: "unknown", text: "Tak dapat semak — log perubahan TikTok belum tersedia untuk akaun ini." });
  else if (x.pause.today) {
    const who = x.pause.today.who === "promo" ? "program hari promosi" : x.pause.today.who === "auto" ? "bajet automatik" : "sistem TikTok (cth. Growth Reinvestment)";
    if (x.status === "DISABLE")
      out.push({ key: "program", state: "bad", text: "TikTok sendiri menghentikan sementara kempen ini hari ini pada {t} ({w}).", vars: { t: x.pause.today.at, w: who }, fix: "status" });
    else
      out.push({ key: "program", state: "info", text: "TikTok menghentikan sementara kempen ini hari ini pada {t} ({w}) — kini aktif semula, jadi spend hari ini lebih rendah.", vars: { t: x.pause.today.at, w: who } });
  } else if (x.pause.brand_today >= 2)
    out.push({ key: "program", state: "info", text: "TikTok menghentikan sementara {n} kempen lain brand ini hari ini — kempen ini tidak terlibat.", vars: { n: x.pause.brand_today } });
  else out.push({ key: "program", state: "ok", text: "Tiada henti sementara oleh TikTok hari ini." });

  // 3. LIVE GMV Max spends only while the account is on air.
  if (x.type === "LIVE") {
    const h = x.live.handle;
    if (!h) out.push({ key: "live", state: "unknown", text: "Tak dapat semak — akaun TikTok kempen ini belum diketahui." });
    else if (x.live.on_air === true) out.push({ key: "live", state: "ok", text: "@{h} sedang LIVE sekarang.", vars: { h } });
    else if (x.live.on_air === false)
      out.push({ key: "live", state: "bad", text: "@{h} tidak LIVE sekarang. Iklan LIVE hanya spend bila LIVE berjalan.", vars: { h } });
    else
      out.push({
        key: "live", state: "unknown", text: x.live.checked_at ? "Tak dapat semak — data LIVE lama (kemas kini terakhir {t} MYT)." : "Tak dapat semak — tiada data LIVE.",
        vars: { h, t: x.live.checked_at ?? "" },
      });
  }

  // 4. ROI target too high.
  const d7roas = x.d7_spend > 0 ? x.d7_gmv / x.d7_spend : null;
  // Enough 7-day spend (half a day's budget) for the achieved ROI to mean something.
  const enough = d7roas != null && x.d7_spend >= Math.max(1, (x.budget_rm ?? 0) * 0.5);
  const recRoi = x.rec?.roas_bid ?? null;
  const beNote = x.break_even != null && recRoi != null && recRoi < x.break_even
    ? "Cadangan TikTok bawah pulang modal (≈{be}) — borang akan naikkan ke paras selamat." : undefined;
  if (x.bid_type === "NO_BID") out.push({ key: "roi", state: "ok", text: "Max Delivery — tiada ROI target yang menyekat spend." });
  else if (x.roas_bid == null) out.push({ key: "roi", state: "unknown", text: "Tak dapat semak ROI target." });
  else {
    const v = r1(x.roas_bid);
    const be = x.break_even != null ? r1(x.break_even) : "";
    if (recRoi != null && x.roas_bid > recRoi * 1.2)
      out.push({
        key: "roi", state: "bad", text: "ROI target {v} lebih tinggi dari cadangan TikTok ({r}). Target terlalu tinggi = TikTok kurang tunjuk iklan.",
        vars: { v, r: r1(recRoi), be }, note: beNote, fix: "budget_roi", prefill: { roas_bid: recRoi, budget: null },
      });
    else if (enough && x.roas_bid > d7roas! * 1.3)
      out.push({
        key: "roi", state: "bad", text: "ROI target {v} jauh atas ROI sebenar 7 hari ({a}). TikTok susah capai target ini, jadi spend perlahan.",
        vars: { v, a: r1(d7roas!), be }, note: beNote, fix: "budget_roi", prefill: recRoi != null ? { roas_bid: recRoi, budget: null } : undefined,
      });
    else if (recRoi == null && !enough)
      out.push({ key: "roi", state: "unknown", text: "Tak dapat semak — tiada cadangan TikTok tersimpan. Buka Bajet & ROI untuk lihat cadangan.", fix: "budget_roi" });
    else if (recRoi != null) out.push({ key: "roi", state: "ok", text: "ROI target {v} munasabah (cadangan TikTok {r}).", vars: { v, r: r1(recRoi) } });
    else out.push({ key: "roi", state: "ok", text: "ROI target {v} munasabah berbanding ROI sebenar 7 hari ({a}).", vars: { v, a: r1(d7roas!) } });
  }

  // 5. Budget too low vs TikTok's recommendation.
  const recB = x.rec?.budget ?? null;
  if (x.budget == null || x.budget <= 0) out.push({ key: "budget", state: "unknown", text: "Tak dapat semak bajet harian." });
  else if (x.budget_rm != null && x.budget_rm > 0 && x.today_spend >= x.budget_rm * 0.9)
    out.push({ key: "budget", state: "ok", text: "Bajet hari ini hampir habis — bajet bukan punca." });
  else if (recB != null && x.budget < recB)
    out.push({
      key: "budget", state: "bad", text: "Bajet {b} bawah cadangan TikTok ({r}). Bajet kecil hadkan spend.",
      vars: { b: fmtMoney(x.budget, cur), r: fmtMoney(recB, cur) }, fix: "budget_roi", prefill: { roas_bid: null, budget: recB },
    });
  else if (recB == null)
    out.push({ key: "budget", state: "unknown", text: "Tak dapat semak — tiada cadangan bajet TikTok tersimpan. Buka Bajet & ROI untuk lihat.", fix: "budget_roi" });
  else out.push({ key: "budget", state: "ok", text: "Bajet {b} cukup (cadangan TikTok {r}).", vars: { b: fmtMoney(x.budget, cur), r: fmtMoney(recB, cur) } });

  // 6. Product GMV Max: videos able to deliver.
  if (x.type === "PRODUCT") {
    const c = x.creatives;
    if (!c) out.push({ key: "creatives", state: "unknown", text: "Tak dapat semak — tiada data video lagi." });
    else if (c.total === 0) out.push({ key: "creatives", state: "bad", text: "Tiada video dalam kempen ini." });
    else if (c.excluded === c.total)
      out.push({ key: "creatives", state: "bad", text: "Semua {n} video telah dibuang dari kempen.", vars: { n: c.total }, fix: "creatives" });
    else if (c.active === 0)
      out.push({ key: "creatives", state: "bad", text: "Tiada video sedang berjalan ({n} video, {x} dibuang).", vars: { n: c.total, x: c.excluded }, fix: "creatives" });
    else
      out.push({
        key: "creatives", state: "ok",
        text: c.excluded ? "{a} daripada {n} video sedang berjalan ({x} dibuang)." : "{a} daripada {n} video sedang berjalan.",
        vars: { a: c.active, n: c.total, x: c.excluded },
      });
  }

  // 7. Learning phase (72 h after create / ROI / budget change).
  const lu = utcMs(x.learn_until);
  if (lu != null && lu > x.now)
    out.push({ key: "learning", state: "info", text: "Fasa belajar sehingga {d} MYT — spend naik turun adalah normal. Tunggu, elak ubah lagi.", vars: { d: mytLabel(lu) } });
  else out.push({ key: "learning", state: "ok", text: "Tidak dalam fasa belajar." });

  // 8. Account balance (only what TikTok returned to our token; never guessed).
  const a = x.account;
  if (!a || a.balance == null)
    out.push({ key: "balance", state: "unknown", text: "Tak dapat semak — baki perlukan peranan Finance di Business Center." });
  else if (a.zero_spending)
    out.push({ key: "balance", state: "unknown", text: "TikTok tunjuk baki 0 tetapi akaun masih spend (kredit / dana Business Center) — tak dapat semak." });
  else if (a.balance <= 0) out.push({ key: "balance", state: "bad", text: "Baki akaun habis — tambah nilai di TikTok Ads Manager." });
  else if (x.budget != null && a.balance < x.budget)
    out.push({
      key: "balance", state: "bad", text: "Baki akaun {b} kurang dari bajet harian {d} — tambah nilai di TikTok Ads Manager.",
      vars: { b: fmtMoney(a.balance, cur), d: fmtMoney(x.budget, cur) },
    });
  else
    out.push({
      key: "balance", state: "ok", text: a.at ? "Baki akaun {b} (setakat {t} MYT)." : "Baki akaun {b}.",
      vars: { b: fmtMoney(a.balance, cur), t: a.at ?? "" },
    });

  // 9. Currency without an exchange rate: spend is not counted in RM.
  if (x.no_rate)
    out.push({ key: "currency", state: "bad", text: "Akaun ini guna {c} tanpa kadar tukaran — spend tak dikira dalam RM.", vars: { c: cur }, fix: "currency" });
  else out.push({ key: "currency", state: "ok", text: cur === "MYR" ? "Mata wang MYR." : "Mata wang {c} — kadar tukaran ada.", vars: { c: cur } });

  return out;
}

const mytToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

export type DiagResult = {
  campaign: { name: string; type: "LIVE" | "PRODUCT" };
  rows: DiagRow[];
  /** Latest stored campaign numbers, "HH:mm" MYT. */
  data_at: string | null;
  status_fresh: boolean; demo: boolean;
};

/** Gather the inputs for one campaign (null = not one of this brand's campaigns). */
export async function runDiagnosis(bid: number, adv: string, cid: string, withMargin: boolean): Promise<DiagResult | null> {
  // The one fresh TikTok read (campaign info) — through the limiter inside campaignState.
  const s = await campaignState(bid, adv, cid);
  if (!s) return null;
  const demo = s.source === "demo";
  const today = mytToday();

  const m = await db
    .prepare(
      `SELECT COALESCE(SUM(cost) FILTER (WHERE stat_date = ?::date), 0)::float8 AS today,
              COALESCE(SUM(cost) FILTER (WHERE stat_date >= ?::date - 6), 0)::float8 AS d7,
              COALESCE(SUM(gross_revenue) FILTER (WHERE stat_date >= ?::date - 6), 0)::float8 AS d7g,
              COALESCE(SUM(orders) FILTER (WHERE stat_date >= ?::date - 6), 0)::float8 AS d7o,
              COALESCE(SUM(cost) FILTER (WHERE stat_date < ?::date), 0)::float8 AS prev7,
              to_char(MAX(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS synced,
              (ARRAY_AGG(CASE WHEN bid_type = 'NO_BID' THEN max_delivery_budget ELSE target_roi_budget END ORDER BY stat_date DESC))[1]::float8 AS b_rm,
              (ARRAY_AGG(CASE WHEN bid_type = 'NO_BID' THEN (raw->>'max_delivery_budget')::float8 ELSE (raw->>'target_roi_budget')::float8 END
                         ORDER BY stat_date DESC))[1]::float8 AS b_raw,
              (ARRAY_AGG(tt_account_name ORDER BY stat_date DESC) FILTER (WHERE tt_account_name IS NOT NULL))[1] AS handle
         FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND demo = ? AND stat_date >= ?::date - 7`
    )
    .get<{ today: number; d7: number; d7g: number; d7o: number; prev7: number; synced: string | null; handle: string | null; b_rm: number | null; b_raw: number | null }>(
      today, today, today, today, today, bid, adv, cid, demo, today);

  // 2. TikTok's own pauses today (change log), and whether the change log is available at all.
  const changelog = demo
    ? true
    : !!(await db
        .prepare(
          `SELECT 1 AS x FROM ads_tt_changelog_tasks
            WHERE brand_user_id = ? AND advertiser_id = ? AND status = 'SUCCESS' AND done_at > now() - interval '24 hours'`
        )
        .get(bid, adv)
        .catch(() => null));
  let pauseToday: DiagInput["pause"]["today"] = null;
  let brandToday = 0;
  if (changelog) {
    const ps = await db
      .prepare(
        `SELECT COALESCE(campaign_id, object_id) AS cid, operator, source, section, field,
                to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS hm
           FROM ads_tt_changelog
          WHERE brand_user_id = ? AND NOT ours AND kind = 'pause'
            AND (at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = ?::date
          ORDER BY at DESC LIMIT 500`
      )
      .all<{ cid: string | null; operator: string | null; source: string | null; section: string | null; field: string | null; hm: string }>(bid, today)
      .catch(() => []);
    const others = new Set<string>();
    for (const p of ps) {
      const who = whoOf(p);
      if (who === "person") continue;
      if (p.cid === cid) pauseToday ??= { who, at: p.hm };
      else if (p.cid) others.add(p.cid);
    }
    brandToday = others.size;
  }

  // 3. LIVE: is the campaign's TikTok account on air (same rule as LIVE Sekarang)?
  let live: DiagInput["live"] = { handle: m?.handle ?? null, on_air: null, checked_at: null };
  if (s.type === "LIVE") {
    const h = m?.handle ?? "";
    const r = await db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM tiktok_live_rooms
                         WHERE brand_user_id = ? AND demo = ? AND live_status = 'ONGOING' AND synced_at > now() - interval '45 minutes'
                           AND (campaign_id = ? OR lower(tt_account_name) = lower(?))) AS room,
                EXISTS (SELECT 1 FROM tiktok_shop_lives
                         WHERE brand_user_id = ? AND NOT demo AND ? = false AND ended_at IS NULL
                           AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1
                           AND synced_at > now() - interval '45 minutes' AND lower(creator_username) = lower(?)) AS shop,
                (SELECT MAX(synced_at) FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo = ?) AS rooms_at,
                GREATEST((SELECT pulled_at FROM brand_live_pulls WHERE brand_user_id = ?),
                         (SELECT last_sync_at FROM tiktok_ads_connections WHERE brand_user_id = ?),
                         (SELECT last_sync_at FROM tiktok_shop_connections WHERE brand_user_id = ?)) AS pulled_at`
      )
      .get<{ room: boolean; shop: boolean; rooms_at: string | null; pulled_at: string | null }>(
        bid, demo, cid, h, bid, demo, h, bid, demo, bid, bid, bid);
    const lastMs = Math.max(r?.pulled_at ? Date.parse(String(r.pulled_at)) : 0, r?.rooms_at ? Date.parse(String(r.rooms_at)) : 0);
    const fresh = lastMs > Date.now() - 45 * 60_000;
    live = {
      handle: m?.handle ?? null,
      on_air: r?.room || r?.shop ? true : fresh ? false : null,
      checked_at: lastMs ? mytLabel(lastMs).slice(6) : null,
    };
  }

  // 4–5. TikTok's recommendation: demo suggestion, or our cached answer only (no TikTok call here).
  let rec: DiagInput["rec"] = null;
  if (demo) rec = await bidRecommend(bid, s, null);
  else {
    const hit = await db
      .prepare(
        `SELECT data FROM ads_account_cache
          WHERE brand_user_id = ? AND advertiser_id LIKE ? AND fetched_at > now() - interval '6 hours'
          ORDER BY fetched_at DESC LIMIT 1`
      )
      .get<{ data: any }>(bid, `${adv}:bidrec:${cid}:%`)
      .catch(() => null);
    if (hit?.data) {
      const v = typeof hit.data === "string" ? JSON.parse(hit.data) : hit.data;
      rec = { roas_bid: v.roas_bid ?? null, budget: v.budget ?? null };
    }
  }

  // 6. Videos of a Product campaign.
  let creatives: DiagInput["creatives"] = null;
  if (s.type === "PRODUCT") {
    const c = await db
      .prepare(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE delivery_status IN ('DELIVERING', 'LEARNING'))::int AS active,
                COUNT(*) FILTER (WHERE delivery_status = 'EXCLUDED')::int AS excluded
           FROM tiktok_gmv_creatives
          WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND demo = ? AND item_id NOT IN ('', '-1')`
      )
      .get<{ total: number; active: number; excluded: number }>(bid, adv, cid, demo);
    creatives = c && c.total > 0 ? c : null;
  }

  // 7. Learning phase — same rule as the campaign list (lib/adsControl.ts).
  const lr = await db
    .prepare(
      `SELECT to_char((MAX(at) + interval '72 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS until
         FROM (
           SELECT at FROM ads_tt_changelog
            WHERE brand_user_id = ? AND COALESCE(campaign_id, object_id) = ? AND at > now() - interval '72 hours'
              AND kind IN ('create', 'roi', 'budget') AND COALESCE(source, '') NOT ILIKE 'promotion day%'
           UNION ALL
           SELECT at FROM ads_write_audit
            WHERE brand_user_id = ? AND platform = 'gmv_max' AND object_id = ? AND at > now() - interval '72 hours'
              AND action IN ('create', 'budget_roi')
              AND ((status = 'ok' AND mode = 'live') OR (? AND status = 'dry_run'))
         ) x`
    )
    .get<{ until: string | null }>(bid, cid, bid, cid, demo)
    .catch(() => null);

  // 8. Balance: what advertiser/info last returned (cache, any age) — never a new call here.
  let account: DiagInput["account"] = null;
  const avg7 = (m?.prev7 ?? 0) / 7;
  if (demo) account = { balance: demoBalance(adv, avg7), zero_spending: false, at: null };
  else {
    const a = await db
      .prepare(
        `SELECT data, to_char(fetched_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'DD-MM HH24:MI') AS at
           FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?`
      )
      .get<{ data: any; at: string }>(bid, adv)
      .catch(() => null);
    const d = a?.data ? (typeof a.data === "string" ? JSON.parse(a.data) : a.data) : null;
    const bal = d && d.balance != null ? Number(d.balance) : null;
    account = bal == null ? null : { balance: bal, zero_spending: bal === 0 && avg7 > 0, at: a!.at };
  }

  // 9. Currency without an exchange rate.
  const link = demo
    ? null
    : await db
        .prepare("SELECT link_status FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected LIMIT 1")
        .get<{ link_status: string | null }>(bid, adv)
        .catch(() => null);

  // The budget in RM: the account's own budget × the RM rate of the latest stored row.
  const perUnit = s.currency === "MYR" ? 1 : m?.b_rm && m?.b_raw ? m.b_rm / m.b_raw : null;
  const budgetRm = s.budget != null && perUnit != null && link?.link_status !== "no_rate" ? s.budget * perUnit : null;

  const margin = withMargin ? await getMargin(bid) : null;
  const be = margin ? breakEvenRoi(margin, aovOf(m?.d7g ?? 0, m?.d7o ?? 0)) : null;

  const rows = diagnose({
    now: Date.now(), type: s.type, status: s.status, status_fresh: s.source === "tiktok", demo,
    schedule_start: s.schedule_start ?? null, schedule_end: s.schedule_end ?? null,
    bid_type: s.bid_type, roas_bid: s.roas_bid, budget: s.budget, currency: s.currency, budget_rm: budgetRm,
    today_spend: m?.today ?? 0, d7_spend: m?.d7 ?? 0, d7_gmv: m?.d7g ?? 0,
    pause: { changelog, today: pauseToday, brand_today: brandToday },
    live, rec, creatives, learn_until: lr?.until ?? null, account,
    no_rate: link?.link_status === "no_rate", break_even: be,
  });
  return { campaign: { name: s.name, type: s.type }, rows, data_at: m?.synced ?? null, status_fresh: s.source === "tiktok", demo };
}
