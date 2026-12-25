// Server-side schema auto-ensure (idempotent).
// The Neon SQL editor could not connect from the browser, so the API creates
// any missing OTP / trial / serviceable-pincode schema itself on first use.
// Every statement is CREATE/ALTER ... IF NOT EXISTS or INSERT ... ON CONFLICT
// DO NOTHING (mirrors lib/db/migrations/2026-12-25-otp-and-trial-consolidated.sql),
// so re-running is safe and existing data is never dropped or overwritten.
// Cached once per process; a failed attempt clears the cache so the next
// request retries instead of being stuck on a rejected promise.
import { pool } from "@workspace/db";

const OTP_STATEMENTS: string[] = [
  "CREATE TABLE IF NOT EXISTS otp_codes (\n  id serial PRIMARY KEY,\n  phone text NOT NULL,\n  code_hash text NOT NULL,\n  purpose text NOT NULL DEFAULT 'login',\n  booking_id integer,\n  attempts integer NOT NULL DEFAULT 0,\n  verified_at timestamptz,\n  expires_at timestamptz NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now()\n);",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS phone text;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS code_hash text;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'login';",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS booking_id integer;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS verified_at timestamptz;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS expires_at timestamptz;",
  "ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();",
  "CREATE INDEX IF NOT EXISTS otp_codes_phone_purpose_created_idx\n  ON otp_codes (phone, purpose, created_at DESC);",
];

const TRIAL_STATEMENTS: string[] = [
  // Base orders/order_items columns (schema/orders.ts): returning() selects
  // every column, so any missing one 500s create-order (e.g. delivery_mode).
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_id integer;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'express';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_amount numeric(10,2);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_amount numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_charge numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_amount numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'razorpay';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS booking_id integer;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS address_id integer;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address text NOT NULL DEFAULT '';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS special_requirements text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS order_id integer;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS product_id integer;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS quantity integer NOT NULL DEFAULT 1;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS price_at_sale numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '';",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS size text NOT NULL DEFAULT '';",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS item_status text NOT NULL DEFAULT 'pending';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS merchant_id integer REFERENCES users(id);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS executive_id integer REFERENCES executives(id);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_order_id text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_payment_id text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_signature text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_refund_id text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_id text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_reason text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_otp_code text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_otp_verified_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS held_amount numeric(10,2);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS kept_amount numeric(10,2);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS released_amount numeric(10,2);",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_fee numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_otp text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS arrival_otp text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS selection_otp text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_otp text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_otp_verified_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS arrival_otp_verified_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS selection_otp_verified_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_otp_verified_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS merchant_confirmed_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS merchant_id integer REFERENCES users(id);",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS trial_status text NOT NULL DEFAULT 'pending';",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_reserved boolean NOT NULL DEFAULT false;",
  "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded_amount numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type text NOT NULL DEFAULT 'try_and_buy';",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee numeric(10,2) NOT NULL DEFAULT 0;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pincode text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_type text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_reason text;",
  "ALTER TABLE orders ADD COLUMN IF NOT EXISTS return_requested_at timestamptz;",
  "CREATE TABLE IF NOT EXISTS serviceable_pincodes (\n  id serial PRIMARY KEY,\n  pincode text NOT NULL UNIQUE,\n  area text NOT NULL DEFAULT 'Adilabad',\n  city text NOT NULL DEFAULT 'Adilabad',\n  state text NOT NULL DEFAULT 'Telangana',\n  is_active boolean NOT NULL DEFAULT true,\n  created_at timestamptz NOT NULL DEFAULT now()\n);",
  "ALTER TABLE serviceable_pincodes ADD COLUMN IF NOT EXISTS area text NOT NULL DEFAULT 'Adilabad';",
  "ALTER TABLE serviceable_pincodes ADD COLUMN IF NOT EXISTS city text NOT NULL DEFAULT 'Adilabad';",
  "ALTER TABLE serviceable_pincodes ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'Telangana';",
  "ALTER TABLE serviceable_pincodes ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;",
  "ALTER TABLE serviceable_pincodes ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();",
  "INSERT INTO serviceable_pincodes (pincode, area, city, state) VALUES\n  ('504001', 'Adilabad Main', 'Adilabad', 'Telangana'),\n  ('504002', 'Adilabad North', 'Adilabad', 'Telangana'),\n  ('504003', 'Adilabad', 'Adilabad', 'Telangana')\nON CONFLICT (pincode) DO NOTHING;",
  "CREATE TABLE IF NOT EXISTS merchant_pincodes (\n  id serial PRIMARY KEY,\n  merchant_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,\n  pincode text NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now()\n);",
];

let otpReady: Promise<void> | null = null;
let trialReady: Promise<void> | null = null;

/** Critical for login: throws if otp_codes cannot be ensured. */
export function ensureOtpSchema(): Promise<void> {
  if (!otpReady) {
    otpReady = (async () => {
      for (const stmt of OTP_STATEMENTS) {
        await pool.query(stmt);
      }
    })().catch((err) => {
      otpReady = null;
      throw err;
    });
  }
  return otpReady;
}

/**
 * Best-effort: trial columns + serviceable/merchant pincodes.
 * Individual failures are logged, never thrown, so login is not blocked
 * if e.g. a referenced table does not exist yet in this database.
 */
export function ensureTrialSchema(): Promise<void> {
  if (!trialReady) {
    trialReady = (async () => {
      for (const stmt of TRIAL_STATEMENTS) {
        try {
          await pool.query(stmt);
        } catch (err) {
          console.warn("[ensure-schema] statement skipped:", (err as Error)?.message);
        }
      }
    })().catch((err) => {
      trialReady = null;
      console.warn("[ensure-schema] trial schema ensure failed:", err);
    });
  }
  return trialReady;
}

/** Call before any OTP query: OTP schema (critical) + trial schema (best-effort). */
export async function ensureAuthSchema(): Promise<void> {
  await ensureOtpSchema();
  await ensureTrialSchema();
}
