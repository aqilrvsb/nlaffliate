-- Summary tab (lib/dailySummary.ts): the brand's own daily targets. No row / NULL = no target, never judged.
CREATE TABLE IF NOT EXISTS brand_summary_targets (
  brand_user_id int PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  live_hours numeric,
  new_videos int,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE brand_summary_targets ENABLE ROW LEVEL SECURITY;
