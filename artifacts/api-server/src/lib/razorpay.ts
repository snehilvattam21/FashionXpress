import crypto from "node:crypto";

export type RazorpayMode = "live" | "test" | "mock";

export function getRazorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "";

  let mode: RazorpayMode = "mock";
  if (keyId && keySecret) {
    mode = keyId.startsWith("rzp_live_") ? "live" : "test";
  }

  return { keyId, keySecret, webhookSecret, mode };
}

export async function createRazorpayOrder(params: {
  amountInPaise: number;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<{ id: string; amount: number; currency: string; mode: RazorpayMode }> {
  const { keyId, keySecret, mode } = getRazorpayConfig();

  if (mode === "mock") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Razorpay keys are not configured in production.");
    }
    const mockId = `mock_order_${crypto.randomBytes(8).toString("hex")}`;
    return {
      id: mockId,
      amount: params.amountInPaise,
      currency: "INR",
      mode: "mock",
    };
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: params.amountInPaise,
      currency: "INR",
      receipt: params.receipt.slice(0, 40),
      notes: params.notes || {},
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Razorpay order creation failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { id: string; amount: number; currency: string };
  return {
    id: data.id,
    amount: data.amount,
    currency: data.currency || "INR",
    mode,
  };
}

export function verifyRazorpaySignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
}): boolean {
  const { keySecret, mode } = getRazorpayConfig();

  if (mode === "mock") {
    if (process.env.NODE_ENV === "production") return false;
    return (
      params.orderId.startsWith("mock_order_") &&
      params.paymentId.startsWith("mock_pay_") &&
      params.signature === "mock_verified"
    );
  }

  if (!keySecret || !params.orderId || !params.paymentId || !params.signature) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(params.signature, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function verifyRazorpayWebhookSignature(
  rawBody: string | Buffer,
  signature: string | undefined,
): boolean {
  const { webhookSecret } = getRazorpayConfig();
  if (!webhookSecret || !signature) return false;
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signature, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export async function createRazorpayRefund(params: {
  paymentId: string;
  amountInPaise: number;
  notes?: Record<string, string>;
}): Promise<{ id: string; status: string; amount: number; mode: RazorpayMode }> {
  const { keyId, keySecret, mode } = getRazorpayConfig();

  if (mode === "mock" || params.paymentId.startsWith("mock_pay_")) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Razorpay keys are required for refunds in production.");
    }
    return {
      id: `mock_rfnd_${crypto.randomBytes(6).toString("hex")}`,
      status: "processed",
      amount: params.amountInPaise,
      mode: "mock",
    };
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: params.amountInPaise,
        speed: "normal",
        notes: params.notes || {},
      }),
    },
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Razorpay refund failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { id: string; status: string; amount: number };
  return {
    id: data.id,
    status: data.status || "processed",
    amount: data.amount,
    mode,
  };
}

// --- Trial-order hold/capture helpers (integrated) ---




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

/** Non-refundable Try & Buy fee. Owner-set ₹100; env TRIAL_FEE_INR overrides. */
export function trialFeeInr(): number {
  return envInr("TRIAL_FEE_INR", 100);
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

export async function createTrialRazorpayOrder(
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
