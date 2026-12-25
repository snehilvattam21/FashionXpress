-- Regular delivery + serviceable pincodes (run once on deploy, after
-- 2026-12-25-trial-orders.sql). Safe to re-run.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type text NOT NULL DEFAULT 'try_and_buy';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pincode text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_type text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_reason text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_requested_at timestamptz;
CREATE TABLE IF NOT EXISTS serviceable_pincodes (
  id serial PRIMARY KEY,
  pincode text NOT NULL UNIQUE,
  area text NOT NULL DEFAULT 'Adilabad',
  city text NOT NULL DEFAULT 'Adilabad',
  state text NOT NULL DEFAULT 'Telangana',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Seed current Adilabad service areas (admin can add/deactivate more).
INSERT INTO serviceable_pincodes (pincode, area, city, state) VALUES
  ('504001', 'Adilabad Main', 'Adilabad', 'Telangana'), ('504002', 'Adilabad North', 'Adilabad', 'Telangana'), ('504003', 'Adilabad', 'Adilabad', 'Telangana')
ON CONFLICT (pincode) DO NOTHING;
