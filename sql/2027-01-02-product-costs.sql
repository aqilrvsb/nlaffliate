-- Real cost per product and per order, typed in by the brand on Profile (2 Jan 2027). Additive.
CREATE TABLE IF NOT EXISTS brand_product_costs (
  brand_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id    text NOT NULL,
  cost_rm       numeric NOT NULL CHECK (cost_rm >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_user_id, product_id)
);
CREATE TABLE IF NOT EXISTS brand_cost_settings (
  brand_user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  packaging_rm  numeric NOT NULL DEFAULT 0,
  shipping_rm   numeric NOT NULL DEFAULT 0,
  other_rm      numeric NOT NULL DEFAULT 0,
  extra_pct     numeric NOT NULL DEFAULT 0,
  paylater_pct  numeric NOT NULL DEFAULT 0,
  ads_sst       boolean NOT NULL DEFAULT false,
  target_pct    numeric,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE brand_product_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_cost_settings ENABLE ROW LEVEL SECURITY;
