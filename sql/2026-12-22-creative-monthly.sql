-- Data diet step 3 (22 Dec 2026): monthly per-creative roll-up of tiktok_gmv_creative_daily.
-- Creative rows only (item_id NOT IN ('-1', '')); product-card rows stay daily. Nothing is deleted by this.
-- Readers use a month from here only when its state row is clean (rolled_at > dirty_at) — lib/creativeMonthly.ts.

CREATE TABLE IF NOT EXISTS public.tiktok_gmv_creative_monthly (
  brand_user_id integer NOT NULL,
  demo boolean NOT NULL DEFAULT false,
  advertiser_id text NOT NULL,
  store_id text NOT NULL DEFAULT '',
  campaign_id text NOT NULL,
  item_group_id text NOT NULL,
  item_id text NOT NULL,
  month date NOT NULL,
  -- Sums over every daily row of the month.
  cost numeric NOT NULL DEFAULT 0,
  gross_revenue numeric NOT NULL DEFAULT 0,
  orders bigint NOT NULL DEFAULT 0,
  product_impressions numeric NOT NULL DEFAULT 0,
  product_clicks numeric NOT NULL DEFAULT 0,
  -- The same sums over the daily rows with cost > 0 (readers that filter "cost > 0" per day).
  cost_pos numeric NOT NULL DEFAULT 0,
  gross_pos numeric NOT NULL DEFAULT 0,
  orders_pos bigint NOT NULL DEFAULT 0,
  impressions_pos numeric NOT NULL DEFAULT 0,
  clicks_pos numeric NOT NULL DEFAULT 0,
  -- Daily rows in the month, and which days (bit d-1 = day d), all rows / rows with cost > 0.
  days smallint NOT NULL DEFAULT 0,
  days_pos smallint NOT NULL DEFAULT 0,
  day_mask integer NOT NULL DEFAULT 0,
  day_mask_pos integer NOT NULL DEFAULT 0,
  first_date date NOT NULL,
  last_date date NOT NULL,
  -- TikTok's per-day rates (percent): sum and count of the days that have one, so a plain day average is exact.
  s_conv numeric, n_conv integer NOT NULL DEFAULT 0,
  s_v2s numeric, n_v2s integer NOT NULL DEFAULT 0,
  s_v6s numeric, n_v6s integer NOT NULL DEFAULT 0,
  s_p25 numeric, n_p25 integer NOT NULL DEFAULT 0,
  s_p50 numeric, n_p50 integer NOT NULL DEFAULT 0,
  s_p75 numeric, n_p75 integer NOT NULL DEFAULT 0,
  s_p100 numeric, n_p100 integer NOT NULL DEFAULT 0,
  currency text,
  rolled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, demo, advertiser_id, store_id, campaign_id, item_group_id, item_id, month)
);
CREATE INDEX IF NOT EXISTS tiktok_gmv_creative_monthly_q ON public.tiktok_gmv_creative_monthly (brand_user_id, month);
ALTER TABLE public.tiktok_gmv_creative_monthly ENABLE ROW LEVEL SECURITY;

-- One row per (brand, demo, month) that has been rolled up or changed since.
-- Clean = rolled_at IS NOT NULL AND (dirty_at IS NULL OR dirty_at < rolled_at).
CREATE TABLE IF NOT EXISTS public.tiktok_gmv_creative_monthly_state (
  brand_user_id integer NOT NULL,
  demo boolean NOT NULL DEFAULT false,
  month date NOT NULL,
  rolled_at timestamptz,
  dirty_at timestamptz,
  rows integer,
  daily_rows integer,
  PRIMARY KEY (brand_user_id, demo, month)
);
ALTER TABLE public.tiktok_gmv_creative_monthly_state ENABLE ROW LEVEL SECURITY;
