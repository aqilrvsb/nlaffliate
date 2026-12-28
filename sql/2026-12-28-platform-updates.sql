-- Daily TikTok platform watchlog (28 Dec 2026): every official API change, one row per entry (lib/platformUpdates.ts).
-- Not to be confused with ads_tt_changelog, which is the change log of the brands' own campaigns.
CREATE TABLE IF NOT EXISTS platform_updates (
  id bigserial PRIMARY KEY,
  source text NOT NULL,              -- breaking | marketing | mcp | shop
  entry_key text NOT NULL UNIQUE,    -- hash of source + date + text, so an edited entry shows up again
  entry_date date,
  deadline date,                     -- when it takes effect: breaking changes, and shop notices that name a future date
  category text,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  action text,                       -- "What you need to do" (breaking changes only)
  url text,
  relevant boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'todo', 'done', 'skip', 'old')),
  note text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_updates_status ON platform_updates (status, entry_date DESC);
CREATE TABLE IF NOT EXISTS platform_update_sources (
  source text PRIMARY KEY,
  last_try_at timestamptz,
  last_ok_at timestamptz,
  entries integer,
  added integer,
  error text
);
ALTER TABLE platform_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_update_sources ENABLE ROW LEVEL SECURITY;
