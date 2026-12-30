-- Current LIVE viewers (TikTok Shop creator API, scope creator.data.live.read.public): one row per account that agreed.
-- Tokens are AES-256-GCM encrypted like the shop's own. Test phase: read only, shown on the check page.
CREATE TABLE IF NOT EXISTS tiktok_creator_invites (
  code text PRIMARY KEY,
  brand_user_id integer NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tiktok_creator_tokens (
  brand_user_id integer NOT NULL,
  open_id text NOT NULL,
  name text,
  access_token_enc text NOT NULL,
  refresh_token_enc text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  granted_scopes text,
  app_key text,
  last_error text,
  connected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, open_id)
);
ALTER TABLE tiktok_creator_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiktok_creator_tokens ENABLE ROW LEVEL SECURITY;
-- When the invite was posted to a WhatsApp group (once per invite).
ALTER TABLE tiktok_creator_invites ADD COLUMN IF NOT EXISTS shared_at timestamptz;
