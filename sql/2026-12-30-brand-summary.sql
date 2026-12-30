-- WhatsApp summary of several brands to ONE group, a few times a day (lib/brandSummary.ts).
CREATE TABLE IF NOT EXISTS brand_summary_reports (
  id serial PRIMARY KEY,
  group_name text NOT NULL,
  group_jid text,
  -- [{"bid":112,"split":[{"name":"GLUVERA","match":"GLUVERA|GULVERA"},{"name":"KIYORA","match":"KIYORA"}]},{"bid":117}]
  parts jsonb NOT NULL,
  -- Minutes after midnight MYT; 0 = 12 malam, which reports the day that just ended.
  slots int[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  checked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One row per report, slot and message: the claim that stops anything being sent twice.
CREATE TABLE IF NOT EXISTS brand_summary_sends (
  report_id int NOT NULL REFERENCES brand_summary_reports(id) ON DELETE CASCADE,
  slot_at timestamp NOT NULL,
  part text NOT NULL,
  status text NOT NULL, -- work | sending | retry | sent | failed | skipped
  tries int NOT NULL DEFAULT 1,
  detail text,
  body text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  PRIMARY KEY (report_id, slot_at, part)
);
ALTER TABLE brand_summary_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_summary_sends ENABLE ROW LEVEL SECURITY;
