-- Brand MCP (28 Dec 2026): a brand connects its own AI (Claude Code, Cursor, n8n…) to its data.
-- brand_mcp_tokens: one row per key; only a SHA-256 of the key is stored (the key is shown once).
--   scope 'read'    = read tools only;  'propose' = read + propose changes (the brand approves each one
--   in the Cadangan panel; nothing reaches TikTok without that click).
-- brand_mcp_calls: one row per tool call (audit + the per-key rate limit). Never the arguments' secrets.
-- ads_proposals.mcp_token_id: a proposal sent by an AI key (NULL = marketer / rule).

CREATE TABLE IF NOT EXISTS brand_mcp_tokens (
  id            bigserial PRIMARY KEY,
  brand_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  prefix        text NOT NULL,
  scope         text NOT NULL DEFAULT 'read' CHECK (scope IN ('read', 'propose')),
  created_by    bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX IF NOT EXISTS brand_mcp_tokens_brand ON brand_mcp_tokens (brand_user_id);
ALTER TABLE brand_mcp_tokens ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS brand_mcp_calls (
  id            bigserial PRIMARY KEY,
  token_id      bigint NOT NULL REFERENCES brand_mcp_tokens(id) ON DELETE CASCADE,
  brand_user_id bigint NOT NULL,
  tool          text NOT NULL,
  ok            boolean NOT NULL,
  ms            integer,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_mcp_calls_token_time ON brand_mcp_calls (token_id, created_at DESC);
ALTER TABLE brand_mcp_calls ENABLE ROW LEVEL SECURITY;

ALTER TABLE ads_proposals ADD COLUMN IF NOT EXISTS mcp_token_id bigint;
