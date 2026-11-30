-- 031_work_item_quote_token.sql
-- Add quote token + Stripe deposit infrastructure to work_items.

ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quote_token_hash text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quote_expires_at timestamptz;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quoted_at timestamptz;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quoted_price double precision;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS stripe_customer_id text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS stripe_payment_intent_id text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS deposit_amount double precision;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS deposit_confirmed_at timestamptz;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS customer_accepted_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS idx_work_items_quote_token
  ON work_items(quote_token_hash) WHERE quote_token_hash IS NOT NULL;
