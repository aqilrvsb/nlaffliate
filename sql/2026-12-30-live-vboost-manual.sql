-- Reporting Sheet LIVE: V.Boost typed by hand (owner, 29 Dec 2026). One row per LIVE and 15-minute slot (minute = slot start).
CREATE TABLE IF NOT EXISTS live_sheet_vboost (
  brand_user_id bigint NOT NULL,
  live_key      text NOT NULL,
  minute        integer NOT NULL,
  budget        numeric(12,2) NOT NULL,
  updated_by    bigint,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, live_key, minute)
);
ALTER TABLE live_sheet_vboost ENABLE ROW LEVEL SECURITY;
