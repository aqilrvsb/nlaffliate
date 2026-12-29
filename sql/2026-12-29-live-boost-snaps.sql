-- Reporting Sheet (29 Dec 2026): Viewer Boost of each LIVE while it runs (V.Boost = budget, C.V.Boost = cost so far).
-- TikTok gives a boost's running total only (v2.0 report, SESSION, bid_type BOOST), so the growth inside a LIVE has to
-- be recorded as it happens: one row per room when budget or cost changed, at most every 5 min. MYR, Malaysia wall time.
CREATE TABLE IF NOT EXISTS tiktok_live_boost_snaps (
  brand_user_id bigint NOT NULL,
  advertiser_id text NOT NULL,
  room_id       text NOT NULL,
  captured_at   timestamp NOT NULL,
  budget        numeric NOT NULL DEFAULT 0,
  cost          numeric NOT NULL DEFAULT 0,
  demo          boolean NOT NULL DEFAULT false,
  PRIMARY KEY (brand_user_id, advertiser_id, room_id, captured_at)
);
ALTER TABLE tiktok_live_boost_snaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiktok_ads_links ADD COLUMN IF NOT EXISTS boost_at timestamptz;
