/**
 * TikTok retires the legacy (non-Search) Manual flow for Sales (PRODUCT_SALES / WEB_CONVERSIONS), App Promotion and
 * Lead Generation on 1 Jan 2027 00:00 MYT: /campaign/create/, /campaign/copy/task/create/, /adgroup/create/,
 * /ad/create/ and /ad/aco/create/ — including new ad groups / ads under existing campaigns of those types.
 * Replacement: /smart_plus/*. Not affected: Search campaigns (is_search_campaign), Traffic, Community, and the
 * Run Iklan TTAM create (VIDEO_VIEWS, lib/adsTtamCreate.ts).
 *
 * Guards: lib/adsWizard.ts planWizard (Cipta Iklan, Batch Cipta and their tasks — re-planned at run time),
 * lib/adsCopy.ts planCopy (Salin Iklan preview) and lib/adsBatch.ts runCopyItem (a copy task started before the date).
 *
 * QA only: a DEMO brand that is not live-write may move its clock forward — env ADS_SUNSET_NOW or the setting
 * ads_sunset_now_demo, as "YYYY-MM-DD" (MYT). It is never applied to a real brand.
 */
import { getSetting } from "@/lib/settings";
import { adsWriteModeFor } from "@/lib/adsWrite";

/** 1 Jan 2027 00:00 Malaysia time. */
export const MANUAL_SUNSET_AT = Date.parse("2027-01-01T00:00:00+08:00");
export const SUNSET_OBJECTIVES = new Set(["PRODUCT_SALES", "WEB_CONVERSIONS", "APP_PROMOTION", "LEAD_GENERATION"]);

export type Sunset = {
  /** TikTok no longer accepts the legacy Manual flow for these objectives. */
  passed: boolean;
  /** Calendar days left (MYT) — 0 once passed. */
  days: number;
  /** The demo QA clock is in use. */
  test: boolean;
};

export const SUNSET_CREATE_MSG = "TikTok tidak lagi menerima kempen Manual untuk objektif Jualan, Aplikasi dan Prospek mulai 1 Jan 2027 — pilih Smart+.";
export const SUNSET_SKIP_MSG = "Dilangkau — TikTok tidak benarkan lagi salin kempen Manual Jualan/Prospek/Aplikasi mulai 1 Jan 2027. Cipta semula sebagai Smart+ di Cipta Iklan.";
export const SUNSET_COPY_MSG = "TikTok tidak benarkan lagi salin/tambah iklan dalam kempen Manual Jualan/Prospek/Aplikasi mulai 1 Jan 2027. Cipta semula sebagai Smart+ di Cipta Iklan.";

const DAY = 86_400_000;
const mytDay = (ms: number) => Math.floor((ms + 8 * 3_600_000) / DAY);

export async function manualSunset(bid: number, demo: boolean): Promise<Sunset> {
  let now = Date.now(), test = false;
  if (now < MANUAL_SUNSET_AT && demo && adsWriteModeFor(bid) !== "live") {
    const raw = String(process.env.ADS_SUNSET_NOW ?? "").trim()
      || String((await getSetting("ads_sunset_now_demo").catch(() => null)) ?? "").trim();
    const at = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00+08:00`) : NaN;
    if (Number.isFinite(at)) { now = at; test = true; }
  }
  const passed = now >= MANUAL_SUNSET_AT;
  return { passed, days: passed ? 0 : Math.max(1, mytDay(MANUAL_SUNSET_AT) - mytDay(now)), test };
}

/** A TikTok (Manual) campaign TikTok retires: Sales / App / Lead, not a Search campaign. */
export function isSunsetCampaign(c: { objective_type?: unknown; is_search_campaign?: unknown } | null | undefined): boolean {
  if (!c) return false;
  const search = c.is_search_campaign === true || String(c.is_search_campaign ?? "").toLowerCase() === "true";
  return SUNSET_OBJECTIVES.has(String(c.objective_type ?? "")) && !search;
}
