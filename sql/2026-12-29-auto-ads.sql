-- Auto Ads (29 Dec 2026): the bot that runs each LIVE GMV Max campaign's budget and ROI target while the LIVE is on air.
-- settings = one row per brand (switch + rules); state = one row per LIVE; log = every decision the bot acted on.
CREATE TABLE IF NOT EXISTS auto_ads_settings (
  brand_user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled       boolean NOT NULL DEFAULT false,
  config        jsonb NOT NULL,
  enabled_by    bigint,
  enabled_name  text,
  enabled_at    timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  runner_until  timestamptz,
  note          text
);
CREATE TABLE IF NOT EXISTS auto_ads_state (
  brand_user_id bigint NOT NULL,
  campaign_id   text NOT NULL,
  room_id       text NOT NULL,
  advertiser_id text NOT NULL,
  account       text,
  done          jsonb NOT NULL DEFAULT '{}'::jsonb,
  pending       jsonb,
  sim           jsonb,
  tries         integer NOT NULL DEFAULT 0,
  retry_at      timestamptz,
  note          text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, campaign_id, room_id)
);
CREATE TABLE IF NOT EXISTS auto_ads_log (
  id            bigserial PRIMARY KEY,
  brand_user_id bigint NOT NULL,
  at            timestamptz NOT NULL DEFAULT now(),
  campaign_id   text NOT NULL,
  room_id       text NOT NULL,
  account       text,
  step          text NOT NULL,
  pass          boolean,
  data          jsonb NOT NULL,
  status        text NOT NULL,
  message       text,
  audit_id      bigint
);
CREATE INDEX IF NOT EXISTS auto_ads_log_brand ON auto_ads_log (brand_user_id, at DESC);
ALTER TABLE auto_ads_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE auto_ads_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE auto_ads_log ENABLE ROW LEVEL SECURITY;
