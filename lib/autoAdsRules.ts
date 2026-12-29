/**
 * Auto Ads (owner, 29 Dec 2026): the bot that runs a LIVE GMV Max campaign's daily budget and ROI target while the
 * LIVE is on air. This file is the pure part (types, defaults, validation, the decision) — safe on client and server.
 *   setup   at the start of a LIVE: budget + ROI target
 *   checks  once each, N minutes after the LIVE started: ROI at or above / below the line → budget +x%, ROI target
 *   loop    all through the LIVE: x% of the budget used and ROI at or above the line → budget +y%, again and again
 * Every number is the brand's own; an account can have its own copy.
 */
export type Branch = { budget_pct: number; target: number | null };
export type Check = { min: number; roi: number; hi: Branch; lo: Branch };
export type Profile = {
  setup: { on: boolean; budget: number; roi: number };
  checks: Check[];
  loop: { on: boolean; used_pct: number; roi: number; budget_pct: number };
  /** Highest daily budget the bot may set. */
  max_budget: number;
};
export type AutoConfig = {
  base: Profile;
  /** Key = TikTok account name in lower case. profile null = uses base. */
  accounts: Record<string, { name: string; on: boolean; profile: Profile | null }>;
  /** Ad spend a LIVE needs before its ROI is judged. */
  min_spend: number;
  /** Never make the ROI change that would lose TikTok's ROI protection that day (more than 2 a day). */
  protect: boolean;
  /** Practice: decisions are recorded, nothing is sent to TikTok. */
  sim: boolean;
};

export const DEFAULT_PROFILE: Profile = {
  setup: { on: true, budget: 100, roi: 1.8 },
  checks: [
    { min: 15, roi: 5, hi: { budget_pct: 50, target: null }, lo: { budget_pct: 0, target: 5 } },
    { min: 30, roi: 5, hi: { budget_pct: 50, target: 3 }, lo: { budget_pct: 0, target: 5 } },
  ],
  loop: { on: true, used_pct: 80, roi: 4, budget_pct: 30 },
  max_budget: 1000,
};
export const DEFAULT_CONFIG: AutoConfig = { base: DEFAULT_PROFILE, accounts: {}, min_spend: 5, protect: true, sim: false };
export const MAX_CHECKS = 8;

export const accountKey = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Validates what the form sends. Throws Error(message) for the user. */
export function cleanConfig(v: any): AutoConfig {
  const num = (x: unknown, lo: number, hi: number, label: string) => {
    const n = typeof x === "string" ? Number(x.trim() || NaN) : typeof x === "number" ? x : NaN;
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${label} mesti ${lo}–${hi}.`);
    return n;
  };
  const target = (x: unknown) => (x == null || x === "" ? null : r1(num(x, 0.1, 100, "ROI target")));
  const branch = (b: any): Branch => ({ budget_pct: r2(num(b?.budget_pct ?? 0, 0, 300, "Kenaikan bajet (%)")), target: target(b?.target) });
  const profile = (p: any): Profile => {
    const list = Array.isArray(p?.checks) ? p.checks : [];
    if (list.length > MAX_CHECKS) throw new Error("Terlalu banyak semakan.");
    const checks = list
      .map((c: any): Check => ({ min: Math.round(num(c?.min, 1, 1440, "Minit")), roi: r2(num(c?.roi, 0.1, 1000, "ROI")), hi: branch(c?.hi), lo: branch(c?.lo) }))
      .sort((a: Check, b: Check) => a.min - b.min);
    if (new Set(checks.map((c: Check) => c.min)).size !== checks.length) throw new Error("Dua semakan tidak boleh pada minit yang sama.");
    const out: Profile = {
      setup: { on: p?.setup?.on !== false, budget: r2(num(p?.setup?.budget, 1, 1_000_000, "Bajet")), roi: r1(num(p?.setup?.roi, 0.1, 100, "ROI target")) },
      checks,
      loop: { on: p?.loop?.on !== false, used_pct: r2(num(p?.loop?.used_pct, 10, 100, "Bajet digunakan (%)")), roi: r2(num(p?.loop?.roi, 0.1, 1000, "ROI")),
        budget_pct: r2(num(p?.loop?.budget_pct, 1, 300, "Kenaikan bajet (%)")) },
      max_budget: r2(num(p?.max_budget, 1, 1_000_000, "Bajet maksimum")),
    };
    if (out.setup.on && out.max_budget < out.setup.budget) throw new Error("Bajet maksimum mesti sekurang-kurangnya bajet permulaan.");
    return out;
  };
  const accounts: AutoConfig["accounts"] = {};
  for (const [k, a] of Object.entries((v?.accounts ?? {}) as Record<string, any>).slice(0, 300)) {
    const key = accountKey(k);
    if (!key) continue;
    const on = a?.on !== false, p = a?.profile ? profile(a.profile) : null;
    if (on && !p) continue; // same as "no entry"
    accounts[key] = { name: String(a?.name ?? k).slice(0, 120), on, profile: p };
  }
  return { base: profile(v?.base), accounts, min_spend: r2(num(v?.min_spend, 0, 10_000, "Belanja minimum")), protect: v?.protect !== false, sim: !!v?.sim };
}

export const profileFor = (c: AutoConfig, account: string | null): { on: boolean; p: Profile } => {
  const a = c.accounts[accountKey(account)];
  return { on: a ? a.on : true, p: a?.profile ?? c.base };
};

export type Facts = {
  ageMin: number;
  /** This LIVE's own ad spend and ROI. */
  cost: number; roi: number;
  /** The campaign today: daily budget, spend (earlier LIVEs included), base ROI target. */
  budget: number | null; spendToday: number; target: number | null;
  /** Boost cost inside cost / inside spendToday. Boosts have their own budget: left out of "% of the budget used"; ROI keeps them. */
  boost?: number; boostToday?: number;
};
/** Today's spend from the campaign's normal budget. */
export const normalSpend = (f: Facts) => Math.max(0, f.spendToday - (f.boostToday ?? 0));
/** Why nothing changes right now (shown on the card). */
export type Idle = "wait_time" | "wait_data" | "stop_roi" | "cap" | "watch";
export type Decision = {
  /** Steps finished without (or before) this change. */
  close: string[];
  change: { step: string; pass: boolean | null; line: number | null; budget: number | null; target: number | null } | null;
  idle: Idle;
};
export const checkKey = (c: { min: number }) => `m${c.min}`;

/** What the bot does now. `done` = steps already finished for this LIVE. One change at a time. */
export function decide(p: Profile, minSpend: number, f: Facts, done: Record<string, unknown>): Decision {
  const close: string[] = [];
  const raise = (pct: number): number | null => {
    if (!(pct > 0) || f.budget == null || f.budget >= p.max_budget) return null;
    return Math.min(p.max_budget, r2(f.budget * (1 + pct / 100)));
  };
  const newTarget = (t: number | null) => (t != null && (f.target == null || r1(f.target) !== r1(t)) ? r1(t) : null);

  if (!done.setup) {
    // Switched on in the middle of a LIVE: start from the campaign as it is, don't reset it.
    const first = p.checks[0]?.min ?? 15;
    if (p.setup.on && f.ageMin < first) {
      // A daily budget covers every LIVE of the day: earlier LIVEs' spend comes on top of the starting budget.
      const want = Math.min(p.max_budget, r2(p.setup.budget + Math.max(0, normalSpend(f) - Math.max(0, f.cost - (f.boost ?? 0)))));
      const budget = f.budget == null || Math.abs(want - f.budget) >= 0.005 ? want : null;
      const target = newTarget(p.setup.roi);
      if (budget != null || target != null) return { close, change: { step: "setup", pass: null, line: null, budget, target }, idle: "watch" };
    }
    close.push("setup");
  }

  const due = p.checks.filter((c) => f.ageMin >= c.min && !done[checkKey(c)]);
  const enough = f.cost > 0 && f.cost >= minSpend;
  if (due.length) {
    const c = due[due.length - 1];
    close.push(...due.slice(0, -1).map(checkKey)); // an older check that never had data: the newer one replaces it
    if (!enough) return { close, change: null, idle: "wait_data" };
    const pass = f.roi >= c.roi, b = pass ? c.hi : c.lo;
    const budget = raise(b.budget_pct), target = newTarget(b.target);
    if (budget != null || target != null) return { close, change: { step: checkKey(c), pass, line: c.roi, budget, target }, idle: "watch" };
    close.push(checkKey(c));
  }

  if (p.loop.on && f.budget != null && f.budget > 0 && (normalSpend(f) / f.budget) * 100 >= p.loop.used_pct) {
    if (!enough) return { close, change: null, idle: "wait_data" };
    if (f.roi < p.loop.roi) return { close, change: null, idle: "stop_roi" };
    const budget = raise(p.loop.budget_pct);
    if (budget == null) return { close, change: null, idle: "cap" };
    return { close, change: { step: "loop", pass: true, line: p.loop.roi, budget, target: null }, idle: "watch" };
  }
  return { close, change: null, idle: p.checks.some((c) => f.ageMin < c.min) ? "wait_time" : "watch" };
}
