-- "Menonton sekarang" on the LIVE cards (lib/creatorLive.ts viewersNow): one reading a minute per account that agreed.
-- username: the account behind a token (TikTok's consent answer has no name) = the first LIVE TikTok answered for.
-- probed: LIVEs TikTok already refused for this token, so each is asked once only.
ALTER TABLE tiktok_creator_tokens ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE tiktok_creator_tokens ADD COLUMN IF NOT EXISTS probed text[] NOT NULL DEFAULT '{}';
ALTER TABLE tiktok_creator_tokens ADD COLUMN IF NOT EXISTS last_read_at timestamptz;
ALTER TABLE tiktok_creator_tokens ADD COLUMN IF NOT EXISTS error_at timestamptz;
CREATE TABLE IF NOT EXISTS tiktok_live_now (
  brand_user_id integer NOT NULL,
  live_id text NOT NULL,
  viewers integer NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, live_id)
);
ALTER TABLE tiktok_live_now ENABLE ROW LEVEL SECURITY;
