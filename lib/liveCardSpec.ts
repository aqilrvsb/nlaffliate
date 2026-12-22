/**
 * "Cipta kempen" from a LIVE Sekarang card (owner 22-12-2026): the agreed defaults and the exact value the
 * card sends to POST /api/brand/ads/gmv/create. Shared by the card (client) and the unit check, so the
 * create request is the same one GMV Max → Cipta sends for the same choices (planCreate builds both).
 */

/** Auto budget after create: +50% per step, 3 steps a day (worst case base × 2.5). */
export const CARD_AUTO = { pct: 50, limit: 3 } as const;
/** Promotion days after create: TikTok's calendar, ROI target 90%, budget +50% × 3. */
export const CARD_PROMO = { mult: 90, pct: 50, limit: 3 } as const;
/** Lowest default daily budget, in RM (converted for other currencies). */
export const CARD_BUDGET_FLOOR_RM = 100;

/** The most auto budget can raise today's spend to: base + 3 steps of +50% of the base. */
export const cardMaxToday = (budget: number) => Math.round(budget * (1 + (CARD_AUTO.pct / 100) * CARD_AUTO.limit) * 100) / 100;

/** Promotion days stay off when TikTok's lowered target (ROI × 90%) would sit under the brand's break-even. */
export const cardPromoOn = (roi: number, breakEven: number | null | undefined) =>
  !(breakEven && breakEven > 0 && roi * (CARD_PROMO.mult / 100) < breakEven);

export type CardChoice = {
  advertiser_id: string; store_id: string; identity_id: string; campaign_name: string;
  budget: number; roas_bid: number; request_id: string;
};

/**
 * The create value. Same keys and meaning as the create page's value() for a LIVE campaign that starts now,
 * has no end time, stays on, and has promotion days off at create (they are set by the follow-up step).
 */
export const cardCreateValue = (c: CardChoice) => ({
  advertiser_id: c.advertiser_id, store_id: c.store_id, type: "LIVE" as const, campaign_name: c.campaign_name,
  budget: c.budget, roas_bid: c.roas_bid, identity_ids: [c.identity_id],
  schedule: "continuous" as const, start_local: "", end_local: "", status_after: "ENABLE" as const,
  promotion_days: { is_enabled: false },
  request_id: c.request_id,
});

/** The two follow-up updates, through the proven gmv_max actions (lib/adsGmv.ts planGmvAction). */
export const cardAutoBudgetValue = () => ({ auto_budget_enabled: true, budget_increase_percentage: CARD_AUTO.pct, increase_limit: CARD_AUTO.limit });
export const cardPromoValue = () => ({
  is_enabled: true, auto_schedule_enabled: true, roas_bid_multiplier: CARD_PROMO.mult,
  budget_increase_percentage: CARD_PROMO.pct, increase_limit: CARD_PROMO.limit, custom: [],
});
