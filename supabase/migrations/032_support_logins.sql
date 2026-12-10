-- 032_support_logins.sql
-- Record each time a Rivet owner opens a customer account to troubleshoot.
-- No client policies: only the service role can write or read these rows.

CREATE TABLE IF NOT EXISTS support_logins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_email text NOT NULL,
  target_user_id uuid NOT NULL,
  target_email text NOT NULL,
  business_id uuid NOT NULL REFERENCES businesses(id),
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_logins_created_at ON support_logins (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_logins_business_id ON support_logins (business_id);

ALTER TABLE support_logins ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE support_logins FROM anon, authenticated;
