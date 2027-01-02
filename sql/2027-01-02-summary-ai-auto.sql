-- The Summary analysis now runs by itself; the hash of the data sent lets an unchanged scorecard reuse its answer. Additive.
ALTER TABLE brand_summary_ai ADD COLUMN IF NOT EXISTS input_hash text;
