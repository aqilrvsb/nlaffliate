-- MCP sign-in (29 Dec 2026): claude.ai, ChatGPT, Cursor… connect with a login instead of a pasted key (OAuth 2.1 + PKCE).
-- One row per approval: a one-time code (only its SHA-256), valid 5 minutes. The token it buys is a brand_mcp_tokens row.
CREATE TABLE IF NOT EXISTS brand_mcp_codes (
  code_hash      text PRIMARY KEY,
  brand_user_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_hash    text NOT NULL,
  client_name    text NOT NULL,
  redirect_uri   text NOT NULL,
  challenge      text NOT NULL,
  scope          text NOT NULL CHECK (scope IN ('read', 'propose')),
  created_by     bigint,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);
ALTER TABLE brand_mcp_codes ENABLE ROW LEVEL SECURITY;
-- The app that signed in (hash of its client_id); NULL = a key made by hand. A new sign-in replaces that app's old token.
ALTER TABLE brand_mcp_tokens ADD COLUMN IF NOT EXISTS client_hash text;
