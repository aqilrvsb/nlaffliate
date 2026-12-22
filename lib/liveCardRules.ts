import { lostReasons, protectionHint, type ProtCounts } from "@/lib/roiProtectionRules";

/**
 * LIVE Sekarang card rules (owner 22-12-2026): every threshold the card's top-up buttons, ROI-protection
 * strip, first-hour note and (Deploy B) "Apa yang menghadkan sekarang" label and auto-budget chips use, in one
 * place. Pure (no DB) — the card (browser) runs them on the wall's pacing data. They only decide what the card
 * SHOWS: a top-up just fills the Bajet harian field, "Hidupkan auto bajet" just stages the existing auto_budget
 * action; either change still goes through Sahkan → /api/brand/ads/gmv/action (preview, then commit).
 *
 * Reasons and states come back as codes; the card turns them into fixed BM sentences (i18n keys).
 */

/* ── Top-up buttons (+30% / +50% beside Bajet harian) ─────────────────────────────── */

/** A top-up is offered once today's spend reaches this share of the daily budget (%, as the card rounds it). */
export const TOPUP_MIN_USED_PCT = 60;
/** …and this LIVE's TikTok ROI (never the sales ÷ spend estimate) is at least this share of today's ROI target. */
export const TOPUP_MIN_ROI_SHARE = 0.9;
/** At most this many top-ups (budget increases sent through the app) per campaign per day (ad account time zone). */
export const TOPUP_MAX_PER_DAY = 3;
/** The buttons' steps: new budget = current daily budget × step (rounded to 2 decimals). */
export const TOPUP_STEPS = [1.3, 1.5] as const;

/* ── ROI-protection strip ─────────────────────────────────────────────────────────── */

/** TikTok pays ROI-protection credit only when the campaign has more than this many orders that day. */
export const PROT_MIN_ORDERS = 20;
/** Credit estimate = cost − gross ÷ (today's ROI target × this share). */
export const PROT_CREDIT_SHARE = 0.9;
/** From this many ROI changes today the next one ends protection (TikTok: a LIVE campaign may change 2 a day) → "Berisiko". */
export const PROT_RISK_CHANGES = 2;

/* ── First-hour caution under the card's ROAS ─────────────────────────────────────── */

/** A LIVE younger than this many minutes gets the "awal" note (its ad spend is still catching up). */
export const EARLY_MAX_MIN = 60;
/** …as does a LIVE whose ad spend is still under this (RM). */
export const EARLY_MIN_SPEND = 10;

/* ── "Spend tanpa jualan" chip ────────────────────────────────────────────────────── */

/** The chip needs this LIVE's own ad spend at least this (RM) … */
export const BURN_MIN_SPEND = 10;
/** … and no sales on this LIVE at all: no TikTok gross, no shop GMV, no orders (owner QA 22-12-2026: it sat beside ROAS 3.56). */
export const burnShows = (i: { cost: number; gross: number; gmv: number; orders: number }) =>
  i.cost >= BURN_MIN_SPEND && !(i.gross > 0) && !(i.gmv > 0) && !(i.orders > 0);

/* ── Today's budget line under Bajet harian ───────────────────────────────────────── */

/** The campaign's day total and the sum of today's LIVE rooms further apart than this (RM) don't add up: the
 *  card then shows the campaign figure and no per-LIVE line. */
export const SPEND_MATCH_RM = 5;
/** "LIVE ini: RMx" only when this LIVE's own spend is under this share of today's spend (earlier LIVEs spent most). */
export const LIVE_SHARE_LINE = 0.5;

const cents = (n: number) => Math.round(n * 100) / 100;

/** Today's budget used, % (rounded the way the card prints it); null without a budget. */
export const usedPct = (spend: number, budget: number | null | undefined) =>
  budget != null && budget > 0 ? Math.round((spend / budget) * 100) : null;

export type BudgetLine = { spent: number; budget: number; pct: number; live: number | null };

/**
 * "Hari ini: RM{spent} / RM{budget} ({n}%)" (+ "LIVE ini: RM{x}") under Bajet harian — owner 22-12-2026: a bare
 * % read as if this LIVE had used it. null without a budget.
 *  - spendToday: lib/livePacing.ts spend_today (the larger of the two parts below).
 *  - spendCampaign: the campaign's synced daily row for today (null = today's row not synced yet).
 *  - spendRooms: the sum of today's LIVE rooms of the campaign.
 *  - liveSpend: this LIVE's own spend (the card's matched room for this campaign).
 * spent is always spendToday, the larger part: the campaign's report lags ~30 min behind the LIVE rooms, so it can
 * read less than one of today's LIVEs (QA 22-12-2026: RM96.10 beside a LIVE at RM112.41). The two parts more than
 * SPEND_MATCH_RM apart → no "LIVE ini" line (it wouldn't add up). The top-up gate judges the same `spent`.
 */
export function budgetLine(i: {
  budget: number | null; spendToday: number; spendCampaign: number | null | undefined; spendRooms: number | null | undefined; liveSpend: number | null;
}): BudgetLine | null {
  if (!(i.budget != null && i.budget > 0)) return null;
  const mismatch = i.spendCampaign != null && i.spendRooms != null && Math.abs(i.spendCampaign - i.spendRooms) > SPEND_MATCH_RM;
  const spent = i.spendToday;
  const live = !mismatch && i.liveSpend != null && spent > 0 && i.liveSpend < spent * LIVE_SHARE_LINE ? i.liveSpend : null;
  return { spent, budget: i.budget, pct: usedPct(spent, i.budget)!, live };
}

/* ── Top-up ───────────────────────────────────────────────────────────────────────── */

/** Why the buttons are greyed — the first that applies, in this order. */
export type TopUpBlock = "used" | "early" | "estimate" | "roi" | "max";
/**
 * One condition of the top-up, as the card's checklist shows it (owner 22-12-2026: "syarat … kelihatan supaya
 * faham"). The buttons are green exactly when every check is ok.
 *  - roi: value null = not known yet (awal state with no day row, or TikTok's ROI not in); day = the campaign's
 *    ROI today is the one judged (awal state). need = TOPUP_MIN_ROI_SHARE × today's target, at cents.
 */
export type TopUpCheck =
  | { key: "budget"; ok: boolean; used: number; need: number }
  | { key: "roi"; ok: boolean; value: number | null; need: number; day: boolean }
  | { key: "topups"; ok: boolean; n: number; max: number };
export type TopUp = {
  /** Each button: its % and the budget it fills in. */
  steps: { pct: number; budget: number }[];
  ok: boolean;
  block: TopUpBlock | null;
  /** Budget used today, % (for the "used" note). */
  used: number;
  /** The conditions in order: budget used, ROI (not on Max Delivery), top-ups today. */
  checks: TopUpCheck[];
};

/**
 * The top-up buttons for one card, or null when an input is unknown (no budget, no top-up count, or a Target
 * ROI campaign without a target) — then the card shows no buttons at all.
 *  - maxDel (Max Delivery, NO_BID): no ROI target, so the ROI conditions are skipped.
 *  - roiIn: TikTok's own GMV Max ROI has arrived for this LIVE (gross > 0); false while the card shows the
 *    sales ÷ spend estimate (lib/liveRoas.ts) or nothing yet.
 *  - target: today's ROI target (promotion days' adjusted one when it applies, else the base one).
 *  - early: the card's "awal" state (earlyRoas). This LIVE's own ROI isn't judged then; the ROI condition uses
 *    dayRoi (the campaign's ROI today, its synced day gross ÷ day cost) instead, and with no dayRoi the buttons
 *    are greyed "early" (QA 22-12-2026: +30% was live on ROI 78.39 from RM1.99 of spend).
 */
export function topUpState(i: {
  budget: number | null; spendToday: number; maxDel: boolean; target: number | null;
  roi: number; roiIn: boolean; topups: number | null | undefined; early?: boolean; dayRoi?: number | null;
}): TopUp | null {
  const used = usedPct(i.spendToday, i.budget);
  if (used == null || i.topups == null) return null;
  if (!i.maxDel && !(i.target != null && i.target > 0)) return null;
  const budget = i.budget!;
  const steps = TOPUP_STEPS.map((m) => ({ pct: Math.round((m - 1) * 100), budget: cents(budget * m) }));
  const byDay = !i.maxDel && !!i.early;
  const roiKnown = byDay ? i.dayRoi != null : i.roiIn;
  const roi = !roiKnown ? null : byDay ? i.dayRoi! : i.roi;
  // Compared at cents, as printed, so "ROI 4.50 (perlu ≥4.50)" is always a tick.
  const need = i.maxDel ? null : cents(i.target! * TOPUP_MIN_ROI_SHARE);
  const budgetOk = used >= TOPUP_MIN_USED_PCT;
  const roiOk = need == null || (roi != null && cents(roi) >= need);
  const topOk = i.topups < TOPUP_MAX_PER_DAY;
  const checks: TopUpCheck[] = [
    { key: "budget", ok: budgetOk, used, need: TOPUP_MIN_USED_PCT },
    ...(need == null ? [] : [{ key: "roi" as const, ok: roiOk, value: roi, need, day: byDay }]),
    { key: "topups", ok: topOk, n: i.topups, max: TOPUP_MAX_PER_DAY },
  ];
  const block: TopUpBlock | null =
    !budgetOk ? "used"
    : need != null && roi == null ? (byDay ? "early" : "estimate")
    : !roiOk ? "roi"
    : !topOk ? "max"
    : null;
  return { steps, ok: block == null, block, used, checks };
}

/* ── ROI protection ───────────────────────────────────────────────────────────────── */

export type ProtStripState = "ok" | "risk" | "lost" | "none";
export type ProtStrip = {
  state: ProtStripState;
  /** Fixed BM sentence from lib/roiProtectionRules.ts (an i18n key): why lost, or what to avoid next. */
  reason: string | null;
  /** Today's orders from the campaign's synced daily row; null when today's row isn't synced yet. */
  orders: number | null;
  /** Estimated credit (RM): only when today's orders are above PROT_MIN_ORDERS and the estimate is above RM0; else null. */
  credit: number | null;
  /** Today's orders above PROT_MIN_ORDERS (credit can be due); false = "Belum layak kredit"; null = orders unknown. */
  eligible: boolean | null;
};

/**
 * The strip for one LIVE campaign: state "none" when TikTok's campaign info says ROI protection is off; null =
 * show nothing when it is unknown (not in the answer), Max Delivery (not covered), today's counters unknown, or the campaign is paused from an
 * earlier day (not running, nothing to protect).
 *  - counts: today's ROI changes / pause / delete (lib/roiProtection.ts protectionDays — our audit + TikTok's log).
 *  - target: today's ROI target (promotion days' adjusted one when it applies).
 *  - day: the campaign's synced daily row for today (cost, gross, orders); null when not synced yet.
 */
export function protStrip(i: {
  enabled: boolean | null | undefined; bidType: string | null; status: string | null;
  counts: ProtCounts | null | undefined; target: number | null;
  day: { cost: number; gross: number; orders: number } | null | undefined;
}): ProtStrip | null {
  // TikTok says it is off: say so (the owner asks which campaigns have it). Unknown (null / missing) stays silent.
  if (i.enabled === false && i.bidType !== "NO_BID") return { state: "none", reason: null, orders: null, credit: null, eligible: null };
  if (i.enabled !== true || i.bidType === "NO_BID" || !i.counts) return null;
  const lost = lostReasons("LIVE", i.counts);
  const day = i.day ?? null;
  const orders = day ? day.orders : null;
  if (lost.length) return { state: "lost", reason: lost[0], orders, credit: null, eligible: null };
  if (i.status !== "ENABLE") return null;
  const state: ProtStripState = i.counts.changes >= PROT_RISK_CHANGES ? "risk" : "ok";
  // TikTok pays nothing at or below PROT_MIN_ORDERS orders: no credit figure until then (QA 22-12-2026: "3 / 20 ·
  // Kredit RM79.41" promised money that isn't due), and none at RM0 (ROI at or above the credit line).
  const eligible = orders == null ? null : orders > PROT_MIN_ORDERS;
  let credit: number | null = null;
  const tg = i.target;
  if (eligible && day && tg != null && tg > 0 && day.cost > 0) {
    const c = cents(day.cost - day.gross / (tg * PROT_CREDIT_SHARE));
    if (c > 0) credit = c;
  }
  return { state, reason: protectionHint("LIVE", i.counts), orders, credit, eligible };
}

/* ── First hour ───────────────────────────────────────────────────────────────────── */

/** "awal — belanja iklan masih menyusul" under the ROAS: the LIVE is young or its ad spend is still small. */
export const earlyRoas = (ageMin: number, spend: number) => ageMin < EARLY_MAX_MIN || spend < EARLY_MIN_SPEND;

/* ── "Apa yang menghadkan sekarang" (Deploy B, owner 22-12-2026) ──────────────────── */

/** No limiter label while the LIVE is younger than this many minutes (first hour: spend and ROI still settle). */
export const LIMIT_MIN_AGE_MIN = 60;
/** "Bajet": this LIVE's TikTok ROI above this share of today's ROI target … */
export const LIMIT_BUDGET_ROI_SHARE = 1.2;
/** … and today's budget used above this % (the same figure as the "Hari ini" line). */
export const LIMIT_BUDGET_USED_PCT = 90;
/** "Tidak dihantar": the LIVE's ad spend unchanged this many minutes (also the card's "Iklan berhenti" chip). */
export const SPEND_STALL_MIN = 10;
/** Spend is judged only on a LIVE pull made in the last this-many minutes (an older one may just be a slow sync). */
export const SPEND_FRESH_MIN = 8;
/** Today's budget used this much (%) = spent out: a halt is then the budget, not delivery, so no "Tidak dihantar". */
export const LIMIT_SPENT_OUT_PCT = 100;
/** "Bilik": spend flowing and this LIVE's TikTok ROI below this share of today's ROI target. */
export const LIMIT_ROOM_ROI_SHARE = 0.9;
/** "Sasaran ROI": today's budget used under this % while the LIVE sells at ≥ LIMIT_ROOM_ROI_SHARE of the target. */
export const LIMIT_UNDERUSED_PCT = 60;

/**
 * Minutes this LIVE's ad spend has not moved, judged on the room's last pull; null = unknown (no pull, the pull
 * is older than SPEND_FRESH_MIN, the LIVE ended, or spend > 0 with no change time). All inputs in ms.
 *  - changedMs: tiktok_live_rooms.cost_changed_at (a DB trigger sets it when a pull raises the spend, and on insert).
 *  - a room with no change time and no spend yet counts from the LIVE's start.
 */
export function stallMinutes(i: {
  nowMs: number; syncedMs: number | null; changedMs: number | null; startedMs: number; cost: number; ended: boolean;
}): number | null {
  if (i.ended || i.syncedMs == null || !Number.isFinite(i.syncedMs) || i.nowMs - i.syncedMs > SPEND_FRESH_MIN * 60_000) return null;
  if (i.changedMs != null && Number.isFinite(i.changedMs)) return Math.max(0, i.syncedMs - i.changedMs) / 60_000;
  return i.cost > 0 ? null : Math.max(0, i.syncedMs - i.startedMs) / 60_000;
}

/** What limits this LIVE now: Bajet / Tidak dihantar / Bilik / Sasaran ROI. */
export type Limiter = "budget" | "stall" | "room" | "target";

/**
 * The one limiter label for an on-air LIVE card, or null (nothing to say). Checked in this order, first match wins:
 *  1. budget — TikTok ROI > LIMIT_BUDGET_ROI_SHARE × target AND budget used > LIMIT_BUDGET_USED_PCT %.
 *  2. stall  — spend unchanged ≥ SPEND_STALL_MIN min (campaign on, LIVE on air), budget not spent out.
 *  3. room   — spend flowing AND TikTok ROI < LIMIT_ROOM_ROI_SHARE × target.
 *  4. target — spend flowing, the LIVE selling, TikTok ROI ≥ LIMIT_ROOM_ROI_SHARE × target, budget used < LIMIT_UNDERUSED_PCT %.
 * null in the LIVE's first LIMIT_MIN_AGE_MIN minutes and when the campaign is not on. Max Delivery (no ROI target)
 * can only get "stall". ROI rules use TikTok's own ROI (roiKnown), never the sales ÷ spend estimate.
 *  - used: today's budget used, % (budgetLine's pct); null = no budget.
 *  - target: today's ROI target (promotion days' adjusted one when it applies).
 *  - roiKnown: TikTok's ROI is in, or there is nothing to estimate (no gross, no sales → ROI 0 is real).
 *  - liveSpend: this LIVE's own ad spend; stallMin: stallMinutes() (null = unknown → judged as flowing when it spends).
 *  - selling: the LIVE has sales or orders (Seller Center, else GMV Max).
 */
export function limiter(i: {
  ageMin: number; status: string | null; maxDel: boolean; used: number | null; target: number | null;
  roi: number; roiKnown: boolean; liveSpend: number | null; stallMin: number | null; selling: boolean;
}): Limiter | null {
  if (!(i.ageMin >= LIMIT_MIN_AGE_MIN) || i.status !== "ENABLE") return null;
  const tg = !i.maxDel && i.target != null && i.target > 0 ? i.target : null;
  const roiOk = tg != null && i.roiKnown;
  if (roiOk && i.used != null && i.roi > tg * LIMIT_BUDGET_ROI_SHARE && i.used > LIMIT_BUDGET_USED_PCT) return "budget";
  const stalled = i.stallMin != null && i.stallMin >= SPEND_STALL_MIN;
  if (stalled && !(i.used != null && i.used >= LIMIT_SPENT_OUT_PCT)) return "stall";
  const flowing = !stalled && (i.liveSpend ?? 0) > 0;
  if (flowing && roiOk && i.roi < tg * LIMIT_ROOM_ROI_SHARE) return "room";
  if (flowing && roiOk && i.selling && i.used != null && i.used < LIMIT_UNDERUSED_PCT) return "target";
  return null;
}

/* ── Auto bajet / Hari promosi chips ──────────────────────────────────────────────── */

export type AutoChips = {
  /** Auto budget on / off; null = unknown (campaign info not read) → no chip. */
  auto: { on: boolean; pct: number | null; limit: number | null } | null;
  /** Promotion days on / off; null = unknown or Max Delivery (TikTok has none there) → no chip. */
  promo: boolean | null;
  /** "boleh naik hingga RMx hari ini": TikTok's maximum_budget while auto budget is on; null = not in the info → hidden. */
  max: number | null;
  /** "Hidupkan auto bajet" (CARD_AUTO, 50% × 3): only when TikTok's info says auto budget is off. */
  offerAuto: boolean;
};

/** The chips from the campaign info the wall already reads (lib/campInfo.ts); never guessed. */
export function autoChips(i: {
  maxDel: boolean;
  auto: { enabled: boolean; pct: number | null; limit: number | null } | null | undefined;
  promo: { enabled: boolean } | null | undefined;
  maxBudget: number | null | undefined;
}): AutoChips {
  const auto = i.auto ? { on: !!i.auto.enabled, pct: i.auto.pct, limit: i.auto.limit } : null;
  const max = auto?.on && i.maxBudget != null && i.maxBudget > 0 ? i.maxBudget : null;
  return { auto, promo: i.maxDel || !i.promo ? null : !!i.promo.enabled, max, offerAuto: auto != null && !auto.on };
}
