-- 031_work_item_quote_token.sql
-- Add quote token infrastructure to work_items so quotes can be sent via a secure link.

ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quote_token_hash text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quote_expires_at timestamptz;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quoted_at timestamptz;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS quoted_price double precision;

CREATE UNIQUE INDEX IF NOT EXISTS idx_work_items_quote_token
  ON work_items(quote_token_hash) WHERE quote_token_hash IS NOT NULL;
