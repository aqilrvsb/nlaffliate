-- Brand MCP usage log v2 (28 Dec 2026): what each AI call asked for, so the team can see what brands
-- ask their AI to do and which requests no tool covers yet.
--   args          the tool arguments as sent (user_request removed; capped at ~2 KB in the app)
--   user_request  the user's own words, as the AI passed them in the optional user_request argument
--   result_rows   rows in the answer (sum of top-level arrays), result_bytes = answer size
--   client        the caller's User-Agent (e.g. "claude-code/…"), capped at 120 characters
-- Brands are told in the MCP card that calls are recorded to improve the system.
ALTER TABLE brand_mcp_calls ADD COLUMN IF NOT EXISTS args jsonb;
ALTER TABLE brand_mcp_calls ADD COLUMN IF NOT EXISTS user_request text;
ALTER TABLE brand_mcp_calls ADD COLUMN IF NOT EXISTS result_rows integer;
ALTER TABLE brand_mcp_calls ADD COLUMN IF NOT EXISTS result_bytes integer;
ALTER TABLE brand_mcp_calls ADD COLUMN IF NOT EXISTS client text;
CREATE INDEX IF NOT EXISTS brand_mcp_calls_brand_time ON brand_mcp_calls (brand_user_id, created_at DESC);
