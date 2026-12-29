import db from "@/lib/db";
import { campaignState, planGmvAction, verifyCampaign } from "@/lib/adsGmv";
import { runWrite, writeGate, writeKey } from "@/lib/adsWrite";
import { dropCampaignCache } from "@/lib/adsControl";
import { applyReadBack } from "@/lib/livePacing";
import { liveRoas } from "@/lib/liveRoas";
import { dayBoosts, boostsNow } from "@/lib/liveSheet";
import { accountKey, accountOf, cleanProfile, decide, normalSpend, readConfig, type AutoConfig, type Decision, type Facts, type Profile } from "@/lib/autoAdsRules";

/**
 * Auto Ads bot: once a minute (app/api/cron/auto-ads) it looks at every LIVE on air of the brands that switched it on,
 * decides with lib/autoAdsRules.ts and changes ONLY the daily budget / ROI target of that LIVE's GMV Max campaign,
 * through lib/adsWrite.ts runWrite (kill switch, brand switch, scope, limiter, audit; actor role "auto_ads").
 *  - ROI = the LIVE card's own number (lib/liveRoas.ts), from synced data: TikTok's figures run ~30 min late.
 *  - A decision is saved (pending, absolute numbers) before it is sent, so a crash or timeout re-sends the same
 *    numbers instead of adding another +50%.
 *  - One change per LIVE per run. The switch is read again right before each change.
 *  - Built for 30+ LIVEs a brand: one query for the LIVEs, one for their states, decisions in memory, and only LIVEs with
 *    something to change touch TikTok — different ad accounts side by side, one at a time inside an ad account (its write
 *    lock), campaigns about to run out of budget first. What does not fit in this minute goes first in the next.
 */
const PARALLEL = 6;
/** With more changes than this waiting, the read-back after each one is left to the next decision (it reads the campaign again anyway). */
const VERIFY_UP_TO = 6;
const FRESH_MIN = 10;
const MAX_TRIES = 3;
type Settings = { brand_user_id: number; enabled: boolean; config: AutoConfig; enabled_by: number | null; enabled_name: string | null; enabled_at: string | null; note: string | null };
type Pending = { step: string; pass: boolean | null; line: number | null; budget: number | null; target: number | null; facts: Facts };
type State = { note: string | null; done: Record<string, unknown>; pending: Pending | null; sim: { budget: number | null; target: number | null } | null; tries: number; wait: boolean };

const obj = <T,>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

export async function loadSettings(bid: number): Promise<Settings> {
  const r = await db
    .prepare("SELECT brand_user_id, enabled, config, enabled_by, enabled_name, enabled_at::text AS enabled_at, note FROM auto_ads_settings WHERE brand_user_id = ?")
    .get<any>(bid);
  if (!r) return { brand_user_id: bid, enabled: false, config: { accounts: {} }, enabled_by: null, enabled_name: null, enabled_at: null, note: null };
  return { ...r, brand_user_id: bid, config: readConfig(obj(r.config)) };
}

/**
 * Switch and / or rule of one or more accounts (several = "copy to other accounts"). Only the given accounts change, in one
 * statement, so two people saving different accounts never overwrite each other. The brand row's `enabled` = any account on.
 */
export async function setAccounts(bid: number, names: string[], v: { on?: boolean; profile?: unknown }, who: { id: number; name: string }): Promise<void> {
  const list = [...new Map(names.map((n) => [accountKey(n), String(n).trim().slice(0, 120)] as const)).entries()].filter(([k]) => k).slice(0, 300);
  if (!list.length || (v.on == null && v.profile == null)) throw new Error("Permintaan tidak sah.");
  const profile = v.profile != null ? cleanProfile(v.profile) : null;
  if (v.on && !profile) {
    const c = (await loadSettings(bid)).config;
    if (list.some(([k]) => !c.accounts[k]?.profile)) throw new Error("Isi rule akaun ini dahulu.");
  }
  const patch = Object.fromEntries(list.map(([k, name]) => [k, { name, ...(v.on != null ? { on: v.on } : {}), ...(profile ? { profile } : {}) }]));
  await db.prepare("INSERT INTO auto_ads_settings (brand_user_id, config) VALUES (?, '{\"accounts\":{}}'::jsonb) ON CONFLICT (brand_user_id) DO NOTHING").run(bid);
  await db
    .prepare(
      `UPDATE auto_ads_settings s SET config = jsonb_build_object('accounts', COALESCE(s.config->'accounts', '{}'::jsonb) || (
                SELECT jsonb_object_agg(p.key, COALESCE(s.config->'accounts'->p.key, '{}'::jsonb) || p.value) FROM jsonb_each((?::text)::jsonb) p)),
              enabled_by = ?, enabled_name = ?, enabled_at = now(), updated_at = now(), note = NULL
        WHERE s.brand_user_id = ?`
    )
    .run(JSON.stringify(patch), who.id, who.name, bid);
  await db
    .prepare("UPDATE auto_ads_settings SET enabled = EXISTS (SELECT 1 FROM jsonb_each(config->'accounts') a WHERE a.value->>'on' = 'true') WHERE brand_user_id = ?")
    .run(bid);
  // Off, or a new rule: a change that was waiting to be sent must not go out.
  await db.prepare("UPDATE auto_ads_state SET pending = NULL, tries = 0, retry_at = NULL, note = ? WHERE brand_user_id = ? AND lower(ltrim(trim(account), '@')) = ANY(?::text[])")
    .run(v.on === false ? "off" : null, bid, list.map(([k]) => k));
}

export type AutoLog = {
  id: number; at: string; campaign_id: string; room_id: string; account: string | null; step: string; pass: boolean | null;
  data: { roi: number; cost: number; age: number; used: number | null; line: number | null; from: { budget: number | null; target: number | null }; to: { budget: number | null; target: number | null }; roi_kept?: boolean };
  status: "ok" | "sim" | "dry_run" | "error" | "blocked"; message: string | null;
};

export async function autoAdsView(bid: number) {
  const s = await loadSettings(bid);
  const [log, states, accounts, gate] = await Promise.all([
    db.prepare(
      `SELECT id, to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at, campaign_id, room_id, account, step, pass, data, status, message
         FROM auto_ads_log WHERE brand_user_id = ? ORDER BY auto_ads_log.at DESC LIMIT 200`).all<AutoLog>(bid),
    db.prepare("SELECT campaign_id, room_id, note FROM auto_ads_state WHERE brand_user_id = ? AND updated_at > now() - interval '24 hours'")
      .all<{ campaign_id: string; room_id: string; note: string | null }>(bid),
    db.prepare(
      `SELECT DISTINCT tt_account_name AS name FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND tt_account_name IS NOT NULL AND launched_at > now() - interval '60 days' ORDER BY 1 LIMIT 300`).all<{ name: string }>(bid),
    // A token that can't be checked now must not hide the switches (and "off" always works).
    writeGate(bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action: "budget_roi" }))
      .catch(() => ({ allowed: false, reason: "Token TikTok tidak dapat disemak sekarang — cuba lagi.", mode: "live", demo: false })),
  ]);
  return {
    config: s.config,
    log: log.map((x) => ({ ...x, id: Number(x.id), data: obj<AutoLog["data"]>(x.data) })), states, accounts: accounts.map((x) => x.name),
    gate: { allowed: gate.allowed, reason: gate.reason ?? null, mode: gate.mode, demo: gate.demo },
  };
}

type RoomRow = {
  room_id: string; campaign_id: string; advertiser_id: string; account: string | null; age: number; cost: number; gross: number; sales: number;
  demo: boolean; status: string | null; bid_type: string | null; budget: number | null; target: number | null; spend_today: number;
  /** Boost cost of this LIVE / of the campaign today (lib/liveSheet.ts), inside cost / spend_today. */
  boost?: number; boost_today?: number;
};

/** The campaigns with a LIVE on air (fresh data only), one row per campaign: its newest LIVE. */
async function onAir(bid: number): Promise<RoomRow[]> {
  const [rows, boosts] = await Promise.all([rowsOnAir(bid), boostsNow(bid).catch(() => null)]);
  if (boosts?.list.length) {
    const tot = dayBoosts(boosts.list, (id) => rows.find((r) => r.campaign_id === id)?.bid_type === "NO_BID");
    for (const r of rows) {
      r.boost = boosts.list.filter((x) => x.room_id === r.room_id).reduce((a, x) => a + x.cost, 0);
      r.boost_today = tot.get(r.campaign_id)?.cost ?? 0;
    }
  }
  return rows;
}
async function rowsOnAir(bid: number): Promise<RoomRow[]> {
  return db
    .prepare(
      `WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur') AS t)
       SELECT DISTINCT ON (r.advertiser_id, r.campaign_id) r.room_id, r.campaign_id, r.advertiser_id, r.tt_account_name AS account,
              (EXTRACT(EPOCH FROM ((SELECT t FROM d) - r.launched_at)) / 60)::float8 AS age, r.cost::float8 AS cost, r.gross_revenue::float8 AS gross,
              COALESCE(sl.gmv, 0)::float8 AS sales, r.demo, c.operation_status AS status, c.bid_type, c.budget, c.target,
              GREATEST(COALESCE(c.cost_today, 0), COALESCE(td.cost, 0), 0)::float8 AS spend_today
         FROM tiktok_live_rooms r
         LEFT JOIN LATERAL (
           SELECT x.operation_status, x.bid_type, x.target_roi_budget::float8 AS budget, x.roas_bid::float8 AS target,
                  CASE WHEN x.stat_date = (SELECT t::date FROM d) THEN x.cost END AS cost_today
             FROM tiktok_gmv_campaign_daily x
            WHERE x.brand_user_id = r.brand_user_id AND x.advertiser_id = r.advertiser_id AND x.campaign_id = r.campaign_id
              AND x.promotion_type = 'LIVE' AND x.stat_date >= (SELECT t::date FROM d) - 1
            ORDER BY x.stat_date DESC LIMIT 1) c ON true
         LEFT JOIN LATERAL (
           SELECT SUM(y.cost) AS cost FROM tiktok_live_rooms y
            WHERE y.brand_user_id = r.brand_user_id AND y.advertiser_id = r.advertiser_id AND y.campaign_id = r.campaign_id
              AND y.launched_at >= (SELECT t::date FROM d)) td ON true
         LEFT JOIN LATERAL (
           SELECT MAX(s.gmv) AS gmv FROM tiktok_shop_lives s
            WHERE s.brand_user_id = r.brand_user_id AND s.live_id = r.room_id AND s.ended_at IS NULL) sl ON true
        WHERE r.brand_user_id = ? AND r.live_status = 'ONGOING' AND r.ended_at IS NULL AND r.room_id IS NOT NULL AND r.launched_at IS NOT NULL
          AND r.synced_at > now() - make_interval(mins => ?::int)
        ORDER BY r.advertiser_id, r.campaign_id, r.launched_at DESC`
    )
    .all<RoomRow>(bid, FRESH_MIN);
}

const stateKey = (r: { campaign_id: string; room_id: string }) => `${r.campaign_id}|${r.room_id}`;
async function loadStates(bid: number, rooms: RoomRow[]): Promise<Map<string, State>> {
  const rows = await db
    .prepare("SELECT campaign_id, room_id, note, done, pending, sim, tries, COALESCE(retry_at > now(), false) AS wait FROM auto_ads_state WHERE brand_user_id = ? AND room_id = ANY(?::text[])")
    .all<any>(bid, [...new Set(rooms.map((r) => r.room_id))]);
  return new Map(rows.map((s) => [stateKey(s), { note: s.note, done: obj<any>(s.done) ?? {}, pending: obj<any>(s.pending) ?? null, sim: obj<any>(s.sim) ?? null, tries: Number(s.tries), wait: !!s.wait }]));
}

/** LIVEs with nothing to change: finished steps + note, all in one statement. */
async function saveIdle(bid: number, list: { r: RoomRow; s: State; note: string }[]) {
  if (!list.length) return;
  await db
    .prepare(
      `INSERT INTO auto_ads_state (brand_user_id, campaign_id, room_id, advertiser_id, account, done, note, updated_at)
       SELECT ?, x.campaign_id, x.room_id, x.advertiser_id, x.account, x.done, x.note, now()
         FROM jsonb_to_recordset((?::text)::jsonb) AS x(campaign_id text, room_id text, advertiser_id text, account text, done jsonb, note text)
       ON CONFLICT (brand_user_id, campaign_id, room_id) DO UPDATE SET done = EXCLUDED.done, note = EXCLUDED.note, updated_at = now()`
    )
    .run(bid, JSON.stringify(list.map(({ r, s, note }) => ({ campaign_id: r.campaign_id, room_id: r.room_id, advertiser_id: r.advertiser_id, account: r.account, done: s.done, note }))));
}

async function saveState(bid: number, r: RoomRow, s: State, note: string | null, retryMin: number | null = null) {
  await db
    .prepare(
      `INSERT INTO auto_ads_state (brand_user_id, campaign_id, room_id, advertiser_id, account, done, pending, sim, tries, retry_at, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, now() + make_interval(mins => ?::int), ?, now())
       ON CONFLICT (brand_user_id, campaign_id, room_id) DO UPDATE SET done = EXCLUDED.done, pending = EXCLUDED.pending, sim = EXCLUDED.sim,
         tries = EXCLUDED.tries, retry_at = EXCLUDED.retry_at, note = EXCLUDED.note, updated_at = now()`
    )
    .run(bid, r.campaign_id, r.room_id, r.advertiser_id, r.account, JSON.stringify(s.done), s.pending ? JSON.stringify(s.pending) : null,
      s.sim ? JSON.stringify(s.sim) : null, s.tries, retryMin, note);
}

async function log(bid: number, r: RoomRow, p: Pending, status: AutoLog["status"], message: string | null, auditId: number | null, roiKept: boolean) {
  const used = p.facts.budget ? Math.round((normalSpend(p.facts) / p.facts.budget) * 100) : null;
  const data: AutoLog["data"] = {
    roi: Math.round(p.facts.roi * 100) / 100, cost: p.facts.cost, age: Math.floor(p.facts.ageMin), used, line: p.line,
    from: { budget: p.facts.budget, target: p.facts.target }, to: { budget: p.budget, target: roiKept ? null : p.target }, ...(roiKept ? { roi_kept: true } : {}),
  };
  await db
    .prepare("INSERT INTO auto_ads_log (brand_user_id, campaign_id, room_id, account, step, pass, data, status, message, audit_id) VALUES (?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?, ?)")
    .run(bid, r.campaign_id, r.room_id, r.account, p.step, p.pass, JSON.stringify(data), status, message?.slice(0, 300) ?? null, auditId);
}

const finish = (s: State, step: string) => { if (step !== "loop") s.done[step] = new Date().toISOString(); s.pending = null; s.tries = 0; };

type Job = { set: Settings; p: Profile; r: RoomRow; s: State; rank: number };
const factsOf = (r: RoomRow) => ({ ageMin: r.age, cost: r.cost, roi: liveRoas(r.gross, r.sales, r.cost).v, spendToday: r.spend_today, boost: r.boost ?? 0, boostToday: r.boost_today ?? 0 });
const closeAll = (s: State, d: Decision) => { let n = 0; for (const k of d.close) if (!s.done[k]) { s.done[k] = "closed"; n++; } return n > 0; };

/** One brand, in memory: which LIVEs need a change (jobs) and what the others are waiting for. */
async function lookAt(set: Settings, locked: boolean): Promise<{ jobs: Job[]; lives: number; results: Record<string, number> }> {
  const bid = set.brand_user_id, rooms = await onAir(bid), results: Record<string, number> = {}, jobs: Job[] = [];
  if (!rooms.length) return { jobs, lives: 0, results };
  const states = await loadStates(bid, rooms), idle: { r: RoomRow; s: State; note: string }[] = [];
  const count = (k: string) => { results[k] = (results[k] ?? 0) + 1; };
  for (const r of rooms) {
    const a = accountOf(set.config, r.account), p = a?.on ? a.profile : null;
    const s = states.get(stateKey(r)) ?? { note: null, done: {}, pending: null, sim: null, tries: 0, wait: false };
    let note: string, closed = false;
    if (!p) { count("account_off"); continue; }
    if (locked && !p.sim) note = "locked";
    else if (r.bid_type === "NO_BID") note = "max_delivery";
    else if (r.status && r.status !== "ENABLE") note = "paused";
    else if (s.wait) { count("retry_later"); continue; }
    else {
      const v = p.sim ? s.sim : null;
      const d = decide(p, { ...factsOf(r), budget: v?.budget ?? r.budget, target: v?.target ?? r.target }, s.done);
      const step = s.pending?.step ?? d.change?.step;
      if (step) { jobs.push({ set, p, r, s, rank: s.pending ? 0 : step === "loop" ? 1 : step === "setup" ? 2 : 3 }); continue; }
      closed = closeAll(s, d);
      note = d.idle;
    }
    count(note);
    if (closed || s.note !== note) idle.push({ r, s, note });
  }
  await saveIdle(bid, idle);
  return { jobs, lives: rooms.length, results };
}

/** One LIVE with something to change. */
async function runRoom({ set, p, r, s }: Job, verify: boolean): Promise<string> {
  const bid = set.brand_user_id, base = factsOf(r);
  const note = async (n: string) => { await saveState(bid, r, s, n); return n; };
  const virtual = p.sim ? s.sim : null;

  // Something to change: read the campaign as TikTok has it now and decide again on those numbers.
  const c = await campaignState(bid, r.advertiser_id, r.campaign_id);
  if (!c || (c.source === "synced")) return note("unreadable");
  if (c.status !== "ENABLE") return note("paused");
  if (c.bid_type === "NO_BID") return note("max_delivery");
  if (c.currency !== "MYR") return note("currency");
  const facts: Facts = { ...base, budget: virtual?.budget ?? c.budget, target: virtual?.target ?? c.roas_bid };
  if (!s.pending) {
    const d = decide(p, facts, s.done);
    closeAll(s, d);
    if (!d.change) return note(d.idle);
    s.pending = { ...d.change, facts };
  }
  const todo = s.pending;

  if (p.sim) {
    s.sim = { budget: todo.budget ?? facts.budget, target: todo.target ?? facts.target };
    finish(s, todo.step);
    await log(bid, r, todo, "sim", null, null, false);
    return note("acted");
  }

  const live = await db.prepare("SELECT config->'accounts'->(?::text)->>'on' AS x FROM auto_ads_settings WHERE brand_user_id = ?").get<{ x: string | null }>(accountKey(r.account), bid);
  if (live?.x !== "true") return "switched_off";
  await saveState(bid, r, s, "sending");

  // A number that already stands (a re-sent change, or a person just set it) is left out.
  const budget = todo.budget != null && (c.budget == null || Math.abs(c.budget - todo.budget) >= 0.005) ? todo.budget : null;
  let target = todo.target != null && (c.roas_bid == null || Math.round(c.roas_bid * 10) !== Math.round(todo.target * 10)) ? todo.target : null;
  let roiKept = false;
  const make = () => planGmvAction(bid, r.advertiser_id, r.campaign_id, "budget_roi",
    { ...(budget != null ? { budget } : {}), ...(target != null ? { roas_bid: target } : {}) }, c);
  if (budget == null && target == null) { finish(s, todo.step); await log(bid, r, todo, "ok", null, null, false); return note("acted"); }
  let plan = await make();
  if (target != null && p.protect && plan.protection.loses && !plan.protection.already) {
    target = null; roiKept = true;
    if (budget == null) { finish(s, todo.step); await log(bid, r, todo, "ok", null, null, true); return note("roi_kept"); }
    plan = await make();
  }
  const res = await runWrite({
    bid, platform: "gmv_max", actor: { id: set.enabled_by ?? bid, name: "Auto Ads", role: "auto_ads" },
    advertiserId: r.advertiser_id, objectType: "campaign", objectId: r.campaign_id, objectName: plan.objectName, action: "budget_roi",
    before: plan.before, after: plan.after, warnings: plan.warnings, path: plan.path, body: plan.body,
    ...(verify ? { verify: (token: string) => verifyCampaign(token, r.advertiser_id, r.campaign_id, "budget_roi") } : {}),
  });
  if (res.status === "ok" || res.status === "dry_run") {
    finish(s, todo.step);
    await saveState(bid, r, s, "acted");
    await log(bid, r, todo, res.status, null, res.auditId, roiKept);
    if (res.status === "ok") {
      await dropCampaignCache(bid, r.advertiser_id);
      await applyReadBack(bid, r.advertiser_id, r.campaign_id, "budget_roi", verify ? res.verified : plan.after, plan.before as Record<string, unknown>, plan.after as Record<string, unknown>).catch(() => null);
    }
    return "acted";
  }
  // Refused or no answer: the same numbers again after 2 min, three times at most; the loop then rests 15 min.
  s.tries += 1;
  await log(bid, r, todo, res.status, res.message, res.auditId, roiKept);
  if (s.tries >= MAX_TRIES) { finish(s, todo.step); await saveState(bid, r, s, "failed", 15); }
  else await saveState(bid, r, s, "failed", 2);
  return "failed";
}

export type AutoRun = { brand: number; lives: number; results: Record<string, number>; error?: string };

/** All brands with the switch on, within the time given. */
export async function runAutoAds(budgetMs: number, only?: number): Promise<{ ms: number; brands: AutoRun[] }> {
  const t0 = Date.now(), deadline = t0 + budgetMs;
  // Claim every enabled brand that no other run holds, in one statement.
  const brands = await db
    .prepare(
      `UPDATE auto_ads_settings SET runner_until = now() + interval '75 seconds'
        WHERE enabled AND (runner_until IS NULL OR runner_until < now()) AND (?::bigint IS NULL OR brand_user_id = ?::bigint) RETURNING brand_user_id`)
    .all<{ brand_user_id: number }>(only ?? null, only ?? null);
  if (!brands.length) return { ms: Date.now() - t0, brands: [] };
  brands.sort(() => Math.random() - 0.5); // when a minute is too short for every brand, never the same ones left out
  const out: AutoRun[] = [], jobs: Job[] = [];
  const fail = (bid: number, e: any) => { const m = String(e?.message || e).slice(0, 200); console.error("[auto-ads]", bid, m); return m; };
  try {
    await pooled(brands.map((b) => async () => {
      const bid = Number(b.brand_user_id), run: AutoRun = { brand: bid, lives: 0, results: {} };
      out.push(run);
      try {
        const set = await loadSettings(bid);
        if (!set.enabled) return;
        const gate = await writeGate(bid, "gmv_max", writeKey({ platform: "gmv_max", objectType: "campaign", action: "budget_roi" }));
        const why = !gate.allowed ? gate.reason ?? "locked" : null;
        if (set.note !== why) await db.prepare("UPDATE auto_ads_settings SET note = ? WHERE brand_user_id = ?").run(why, bid);
        const x = await lookAt(set, !!why);
        run.lives = x.lives; run.results = x.results;
        jobs.push(...x.jobs);
      } catch (e) { run.error = fail(bid, e); }
    }), 3, deadline);

    // One lane per ad account (its write lock allows one change at a time), most urgent first, lanes side by side.
    const lanes = new Map<string, Job[]>();
    for (const j of jobs.sort((a, b) => a.rank - b.rank || b.r.spend_today - a.r.spend_today)) {
      const k = `${j.set.brand_user_id}|${j.r.advertiser_id}`;
      const l = lanes.get(k); if (l) l.push(j); else lanes.set(k, [j]);
    }
    const count = (bid: number, k: string) => { const run = out.find((x) => x.brand === bid)!; run.results[k] = (run.results[k] ?? 0) + 1; };
    const verify = jobs.length <= VERIFY_UP_TO;
    await pooled([...lanes.values()].map((lane) => async () => {
      for (const j of lane) {
        const bid = j.set.brand_user_id;
        if (Date.now() > deadline) { count(bid, "next_minute"); continue; }
        try { count(bid, await runRoom(j, verify)); } catch (e) { fail(bid, e); count(bid, "error"); }
      }
    }), PARALLEL);
  } finally {
    await db.prepare("UPDATE auto_ads_settings SET runner_until = now() WHERE brand_user_id = ANY(?::bigint[])").run(brands.map((b) => Number(b.brand_user_id))).catch(() => null);
  }
  if (brands.length && new Date().getUTCMinutes() === 7) {
    await db.prepare("DELETE FROM auto_ads_log WHERE at < now() - interval '60 days'").run().catch(() => null);
    await db.prepare("DELETE FROM auto_ads_state WHERE updated_at < now() - interval '7 days'").run().catch(() => null);
  }
  return { ms: Date.now() - t0, brands: out };
}

/** Runs the tasks at most n at a time; none is started after the deadline. */
async function pooled(tasks: (() => Promise<void>)[], n: number, deadline = Infinity) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => { while (i < tasks.length && Date.now() < deadline) await tasks[i++](); }));
}
