import crypto from "crypto";

/**
 * Razorpay via REST (no SDK dependency). Keys come ONLY from env:
 *   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
 * Test keys (rzp_test_...) work unchanged. When keys are absent every
 * function reports not-configured; callers must never mark an order paid.
 *
 * Hold model: orders are created with payment_capture=0, so the customer's
 * full amount is authorised (held), not captured. After the trial we
 * capture only the kept amount (+ trial fee if nothing kept); Razorpay
 * releases the uncaptured remainder automatically. If a payment was
 * already captured in full (e.g. UPI flows that do not support manual
 * capture), we fall back to refunding the remainder.
 */

export function razorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function razorpayKeyId(): string | null {
  return process.env.RAZORPAY_KEY_ID ?? null;
}

function envInr(name: string, fallback: number): number {
  const v = parseFloat(process.env[name] ?? "");
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** Non-refundable Try & Buy fee. Default is a starting point, owner-set. */
export function trialFeeInr(): number {
  return envInr("TRIAL_FEE_INR", 99);
}

/** Regular delivery fee; higher small-order fee below the threshold. */
export function regularDeliveryFeeInr(subtotalInr: number): number {
  const threshold = envInr("REGULAR_SMALL_ORDER_THRESHOLD_INR", 300);
  return subtotalInr < threshold
    ? envInr("REGULAR_SMALL_ORDER_FEE_INR", 100)
    : envInr("REGULAR_DELIVERY_FEE_INR", 40);
}

export function checkoutConfig() {
  return {
    trialFeeInr: trialFeeInr(),
    trialMinutes: trialMinutes(),
    regularDeliveryFeeInr: envInr("REGULAR_DELIVERY_FEE_INR", 40),
    regularSmallOrderFeeInr: envInr("REGULAR_SMALL_ORDER_FEE_INR", 100),
    regularSmallOrderThresholdInr: envInr("REGULAR_SMALL_ORDER_THRESHOLD_INR", 300),
    returnWindowDays: 7,
  };
}

export function trialMinutes(): number {
  const v = parseInt(process.env.TRIAL_MINUTES ?? "30", 10);
  return Number.isFinite(v) ? Math.min(30, Math.max(15, v)) : 30;
}

async function rzp(path: string, body: Record<string, unknown>): Promise<any> {
  const auth = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
  ).toString("base64");
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.error?.description || `Razorpay error ${res.status} on ${path}`,
    );
  }
  return data;
}

export async function createRazorpayOrder(
  amountInr: number,
  receipt: string,
  autoCapture = false,
): Promise<{ id: string; amount: number; currency: string }> {
  return rzp("/orders", {
    amount: Math.round(amountInr * 100),
    currency: "INR",
    receipt,
    // Try & Buy: 0 = hold only. Regular: 1 = capture in full at payment.
    payment_capture: autoCapture ? 1 : 0,
  });
}

export function verifyPaymentSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Capture `amountInr` of an authorised payment; remainder auto-releases. */
export async function capturePayment(
  paymentId: string,
  amountInr: number,
): Promise<any> {
  return rzp(`/payments/${paymentId}/capture`, {
    amount: Math.round(amountInr * 100),
    currency: "INR",
  });
}

/** Refund `amountInr` of a captured payment (fallback path). */
export async function refundPayment(
  paymentId: string,
  amountInr: number,
): Promise<any> {
  return rzp(`/payments/${paymentId}/refund`, {
    amount: Math.round(amountInr * 100),
    speed: "normal",
  });
}

export function generateOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function otpMatches(expected: string | null, given: unknown): boolean {
  if (!expected || typeof given !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given.trim());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
