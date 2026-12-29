-- Margin: TikTok Shop fee category, shop type, BXP and the seller-paid discount share (30 Dec 2026). Additive.
ALTER TABLE brand_margin
  ADD COLUMN IF NOT EXISTS fee_category text,
  ADD COLUMN IF NOT EXISTS shop_type    text NOT NULL DEFAULT 'MARKETPLACE',
  ADD COLUMN IF NOT EXISTS bxp          boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS coupon_pct   numeric NOT NULL DEFAULT 0;
