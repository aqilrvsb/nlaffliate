/**
 * How long creative-level rows are kept (owner-approved 22 Dec 2026). The one place for both windows:
 * the night clean-up (lib/retention.ts) and the date pickers' caps and notes (app/brand) read these.
 * Client-safe: no imports.
 */
export const KEEP_DAYS = {
  /** tiktok_gmv_creative_daily (stat_date): product cards, videos, creators, shop ad cost. */
  creative: 180,
  /** tiktok_gmv_creative_status_daily (snap_date): the Data Quality status history. */
  status: 35,
} as const;
