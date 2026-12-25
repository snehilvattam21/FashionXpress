-- Trial-order flow migration (run once on deploy, before starting new API).
-- Safe to re-run: every statement is IF NOT EXISTS / guarded.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS merchant_id integer REFERENCES users(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS executive_id integer REFERENCES executives(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_order_id text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_payment_id text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_refund_id text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS held_amount numeric(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kept_amount numeric(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS released_amount numeric(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_fee numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_otp text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS arrival_otp text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS selection_otp text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_otp text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_otp_verified_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS arrival_otp_verified_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS selection_otp_verified_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_otp_verified_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS merchant_confirmed_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS merchant_id integer REFERENCES users(id);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS trial_status text NOT NULL DEFAULT 'pending';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_reserved boolean NOT NULL DEFAULT false;
-- Backfill merchant on existing items/orders from the product's merchant.
UPDATE order_items oi SET merchant_id = p.merchant_id
  FROM products p WHERE p.id = oi.product_id AND oi.merchant_id IS NULL;
UPDATE orders o SET merchant_id = sub.merchant_id FROM (
  SELECT order_id, MIN(merchant_id) AS merchant_id FROM order_items GROUP BY order_id
) sub WHERE sub.order_id = o.id AND o.merchant_id IS NULL;
