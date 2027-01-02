-- Summary tab (lib/dailySummary.ts). Brand-level numbers only, no buyer data.
-- Target per KPI (lib/summaryKpis.ts). No row = no target: the pillar keeps its provisional colour.
CREATE TABLE IF NOT EXISTS brand_summary_kpis (
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code text NOT NULL,
  target numeric NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, code)
);
-- Numbers TikTok gives no API for, typed in from Seller Center (one value per KPI per day).
CREATE TABLE IF NOT EXISTS brand_summary_manual (
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code text NOT NULL,
  day date NOT NULL,
  value numeric NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, code, day)
);
-- "Analisis AI" answers, kept so the same range is not paid for twice.
CREATE TABLE IF NOT EXISTS brand_summary_ai (
  id bigserial PRIMARY KEY,
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_date date NOT NULL,
  to_date date NOT NULL,
  lang text NOT NULL,
  model text NOT NULL,
  result jsonb,
  cost numeric,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS brand_summary_ai_range ON brand_summary_ai (brand_user_id, from_date, to_date, lang, started_at DESC);
ALTER TABLE brand_summary_kpis ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_summary_manual ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_summary_ai ENABLE ROW LEVEL SECURITY;
