import { ensureTrialSchema } from "../lib/ensure-schema.js";
import { Router, type IRouter, type Response } from "express";
import { eq, and, desc, sql } from "drizzle-orm";
import {
  db,
  ordersTable,
  orderItemsTable,
  productsTable,
  customersTable,
  usersTable,
  cartItemsTable,
  executivesTable,
  notificationsTable,
  serviceablePincodesTable,
} from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/auth.js";
import { getOrCreateCustomer } from "./customers.js";
import {
  razorpayConfigured,
  razorpayKeyId,
  trialFeeInr,
  trialMinutes,
  regularDeliveryFeeInr,
  checkoutConfig,
  createTrialRazorpayOrder,
  verifyPaymentSignature,
  capturePayment,
  refundPayment,
  generateOtp,
  otpMatches,
} from "../lib/razorpay.js";

/**
 * Unified trial-order flow (see lib/db schema/orders.ts for statuses).
 * Customer holds full amount -> merchant verifies -> delivery pickup OTP ->
 * arrival OTP (trial timer) -> kept/return selection + selection OTP ->
 * kept amount captured, remainder released -> return OTP closes order.
 */
const router: IRouter = Router();
router.use(async (_req,_res,next)=>{ await ensureTrialSchema(); next(); });

function generateOrderNumber(): string {
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `TFX-${Date.now().toString().slice(-6)}${random}`;
}

async function notify(userId: number | null, title: string, message: string) {
  if (!userId) return;
  await db.insert(notificationsTable).values({ userId, title, message });
}

/** Strip OTPs the viewer does not own. Delivery never receives any OTP. */
function serialise(order: any, viewer: "customer" | "merchant" | "delivery" | "admin") {
  const o = { ...order };
  if (viewer !== "merchant" && viewer !== "admin") {
    o.pickupOtp = undefined;
    o.returnOtp = undefined;
  }
  if (viewer !== "customer" && viewer !== "admin") {
    o.arrivalOtp = undefined;
    o.selectionOtp = undefined;
  }
  if (viewer === "delivery") {
    o.pickupOtp = o.returnOtp = o.arrivalOtp = o.selectionOtp = undefined;
  }
  return o;
}

async function loadOrder(id: number) {
  const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, id));
  return order ?? null;
}

async function loadItems(orderId: number) {
  return db
    .select({ item: orderItemsTable, product: productsTable })
    .from(orderItemsTable)
    .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
    .where(eq(orderItemsTable.orderId, orderId));
}

async function withItems(order: any, viewer: "customer" | "merchant" | "delivery" | "admin") {
  const rows = await loadItems(order.id);
  const [cust] = await db
    .select({ customer: customersTable, user: usersTable })
    .from(customersTable)
    .innerJoin(usersTable, eq(customersTable.userId, usersTable.id))
    .where(eq(customersTable.id, order.customerId));
  return {
    ...serialise(order, viewer),
    customer: cust
      ? { id: cust.customer.id, name: cust.user.name, email: cust.user.email, phone: cust.user.phone }
      : null,
    items: rows.map((r) => ({ ...r.item, product: r.product })),
  };
}

async function restockReturned(orderId: number) {
  const rows = await loadItems(orderId);
  for (const r of rows) {
    if (r.item.trialStatus === "returned" && r.item.stockReserved) {
      await db
        .update(productsTable)
        .set({ stock: sql`${productsTable.stock} + ${r.item.quantity}` })
        .where(eq(productsTable.id, r.item.productId));
      await db
        .update(orderItemsTable)
        .set({ stockReserved: false })
        .where(eq(orderItemsTable.id, r.item.id));
    }
  }
}

async function releaseAllStock(orderId: number) {
  const rows = await loadItems(orderId);
  for (const r of rows) {
    if (r.item.stockReserved) {
      await db
        .update(productsTable)
        .set({ stock: sql`${productsTable.stock} + ${r.item.quantity}` })
        .where(eq(productsTable.id, r.item.productId));
      await db
        .update(orderItemsTable)
        .set({ stockReserved: false })
        .where(eq(orderItemsTable.id, r.item.id));
    }
  }
}

/**
 * Settle money after selection / rejection / cancellation.
 * captureInr = amount to keep (kept items, or trial fee if none kept,
 * or 0 for full release). Remainder is released (manual capture) or
 * refunded (already-captured fallback).
 */
type PaymentStatus = (typeof ordersTable.$inferSelect)["paymentStatus"];
type SettleResult = {
  paymentStatus: PaymentStatus;
  keptAmount: string;
  releasedAmount: string;
  razorpayRefundId: string | null;
};

async function settle(order: any, captureInr: number): Promise<SettleResult> {
  const held = parseFloat(order.heldAmount ?? order.totalAmount);
  const releaseInr = Math.max(0, held - captureInr);
  if (!order.razorpayPaymentId || !razorpayConfigured()) {
    return {
      paymentStatus: (order.razorpayPaymentId ? "refund_pending" : order.paymentStatus) as PaymentStatus,
      keptAmount: captureInr.toFixed(2),
      releasedAmount: releaseInr.toFixed(2),
      razorpayRefundId: null as string | null,
    };
  }
  try {
    if (captureInr > 0) {
      await capturePayment(order.razorpayPaymentId, captureInr);
      return {
        paymentStatus: releaseInr > 0 ? "partially_captured" : "captured",
        keptAmount: captureInr.toFixed(2),
        releasedAmount: releaseInr.toFixed(2),
        razorpayRefundId: null,
      };
    }
    // Nothing to capture: authorised hold expires/releases on its own.
    // If it was already captured (UPI), refund instead.
    try {
      const refund = await refundPayment(order.razorpayPaymentId, held);
      return {
        paymentStatus: "refunded",
        keptAmount: "0.00",
        releasedAmount: held.toFixed(2),
        razorpayRefundId: refund.id ?? null,
      };
    } catch {
      return {
        paymentStatus: "released",
        keptAmount: "0.00",
        releasedAmount: held.toFixed(2),
        razorpayRefundId: null,
      };
    }
  } catch (e: any) {
    // Capture failed (often: already captured in full) -> refund remainder.
    if (releaseInr > 0) {
      const refund = await refundPayment(order.razorpayPaymentId, releaseInr);
      return {
        paymentStatus: "refunded",
        keptAmount: captureInr.toFixed(2),
        releasedAmount: releaseInr.toFixed(2),
        razorpayRefundId: refund.id ?? null,
      };
    }
    throw e;
  }
}

// --- Serviceable area: browsing everywhere, ordering only here ---
async function serviceable(pincode: string) {
  const [row] = await db
    .select()
    .from(serviceablePincodesTable)
    .where(and(eq(serviceablePincodesTable.pincode, pincode), eq(serviceablePincodesTable.isActive, true)));
  return row ?? null;
}

router.get("/serviceable", async (req, res) => {
  const pincode = String(req.query.pincode ?? "").trim();
  if (!/^\d{6}$/.test(pincode)) {
    res.status(400).json({ serviceable: false, error: "Enter a valid 6-digit pincode." });
    return;
  }
  const row = await serviceable(pincode);
  res.json({
    serviceable: Boolean(row),
    pincode,
    areaName: row?.area ?? null,
    message: row
      ? `We deliver to ${row.area} (${pincode}).`
      : `Unserviceable Area: we do not deliver to ${pincode} yet. You can keep browsing; ordering opens when we reach your area.`,
    config: checkoutConfig(),
  });
});

router.get("/checkout-config", async (_req, res) => {
  const areas = await db
    .select()
    .from(serviceablePincodesTable)
    .where(eq(serviceablePincodesTable.isActive, true));
  res.json({ ...checkoutConfig(), serviceablePincodes: areas });
});

// Admin: manage serviceable pincodes.
router.get("/admin/pincodes", requireAuth("admin"), async (_req, res) => {
  res.json(await db.select().from(serviceablePincodesTable).orderBy(serviceablePincodesTable.pincode));
});
router.post("/admin/pincodes", requireAuth("admin"), async (req: AuthedRequest, res: Response) => {
  const pincode = String(req.body?.pincode ?? "").trim();
  const areaName = String(req.body?.areaName ?? "").trim();
  if (!/^\d{6}$/.test(pincode) || !areaName)
    return void res.status(400).json({ error: "Valid 6-digit pincode and area name required" });
  const [row] = await db
    .insert(serviceablePincodesTable)
    .values({ pincode, area: areaName, city: String(req.body?.city ?? 'Adilabad'), state: String(req.body?.state ?? 'Telangana'), isActive: req.body?.isActive !== false })
    .onConflictDoUpdate({
      target: serviceablePincodesTable.pincode,
      set: { area: areaName, isActive: req.body?.isActive !== false },
    })
    .returning();
  res.status(201).json(row);
});

// --- Customer checkout: unlimited pieces, one merchant per order ---
router.post(
  "/trial-orders/checkout",
  requireAuth("customer", "admin"),
  async (req: AuthedRequest, res: Response): Promise<void> => {
    try {
      const customer = await getOrCreateCustomer(req.auth!.userId);
      const { shippingAddress, specialRequirements } = req.body ?? {};
      const deliveryType = req.body?.deliveryType === "regular" ? "regular" : "try_and_buy";
      const pincode = String(req.body?.pincode ?? "").trim();
      if (!/^\d{6}$/.test(pincode) || !(await serviceable(pincode))) {
        res.status(400).json({
          error: `Unserviceable Area: we do not deliver to ${pincode || "that pincode"} yet. Browsing is open, but ordering is available only in our serviceable pincodes.`,
          serviceable: false,
        });
        return;
      }
      if (!shippingAddress || String(shippingAddress).trim().length < 8) {
        res.status(400).json({ error: "Please add your full delivery address for the home trial." });
        return;
      }
      const cart = await db
        .select({ item: cartItemsTable, product: productsTable })
        .from(cartItemsTable)
        .innerJoin(productsTable, eq(cartItemsTable.productId, productsTable.id))
        .where(eq(cartItemsTable.customerId, customer.id));
      if (cart.length === 0) {
        res.status(400).json({ error: "Your trial bag is empty." });
        return;
      }
      const merchantIds = Array.from(new Set(cart.map((c) => c.product.merchantId)));
      if (merchantIds.length > 1 || merchantIds[0] == null) {
        res.status(400).json({
          error:
            "One trial order is from one shop at a time (pickup and return happen at that shop). Please keep pieces from a single shop in your trial bag, or place separate trial orders.",
        });
        return;
      }
      for (const c of cart) {
        if (c.product.stock < c.item.quantity) {
          res.status(409).json({
            error: `"${c.product.name}" has only ${c.product.stock} piece(s) in stock at the shop.`,
          });
          return;
        }
      }
      const itemsTotal = cart.reduce(
        (s, c) => s + parseFloat(c.product.sellingPrice) * c.item.quantity,
        0,
      );
      // Try & Buy: hold items + non-refundable trial fee.
      // Regular: capture items + delivery fee in full at payment.
      const fee = deliveryType === "regular" ? regularDeliveryFeeInr(itemsTotal) : trialFeeInr();
      const total = itemsTotal + fee;
      const [order] = await db
        .insert(ordersTable)
        .values({
          orderNumber: generateOrderNumber(),
          customerId: customer.id,
          merchantId: merchantIds[0],
          status: "payment_pending",
          deliveryType,
          pincode,
          deliveryFee: deliveryType === "regular" ? fee.toFixed(2) : "0",
          totalAmount: itemsTotal.toFixed(2),
          heldAmount: total.toFixed(2),
          trialFee: deliveryType === "try_and_buy" ? fee.toFixed(2) : "0",
          shippingAddress: String(shippingAddress).trim(),
          specialRequirements: specialRequirements ?? null,
          paymentStatus: razorpayConfigured() ? "unpaid" : "not_configured",
          arrivalOtp: generateOtp(),
          selectionOtp: generateOtp(),
        })
        .returning();
      for (const c of cart) {
        await db.insert(orderItemsTable).values({
          orderId: order!.id,
          productId: c.item.productId,
          merchantId: merchantIds[0],
          quantity: c.item.quantity,
          priceAtSale: c.product.sellingPrice,
          color: c.product.color,
          size: c.item.size,
          stockReserved: true,
        });
        await db
          .update(productsTable)
          .set({ stock: sql`${productsTable.stock} - ${c.item.quantity}` })
          .where(eq(productsTable.id, c.item.productId));
      }
      if (!razorpayConfigured()) {
        res.status(201).json({
          order: await withItems(order, "customer"),
          paymentsConfigured: false,
          message:
            "Payments are not configured yet, so this trial order is saved as payment pending and is NOT confirmed. It will confirm only after the hold payment succeeds.",
        });
        return;
      }
      const rzpOrder = await createTrialRazorpayOrder(total, order!.orderNumber, deliveryType === "regular");
      const [updated] = await db
        .update(ordersTable)
        .set({ razorpayOrderId: rzpOrder.id })
        .where(eq(ordersTable.id, order!.id))
        .returning();
      res.status(201).json({
        order: await withItems(updated, "customer"),
        paymentsConfigured: true,
        razorpay: {
          keyId: razorpayKeyId(),
          orderId: rzpOrder.id,
          amount: rzpOrder.amount,
          currency: rzpOrder.currency,
        },
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  },
);

// --- Payment verification: only now is the order confirmed ---
router.post(
  "/trial-orders/:id/payment/verify",
  requireAuth("customer", "admin"),
  async (req: AuthedRequest, res: Response): Promise<void> => {
    try {
      const order = await loadOrder(parseInt(req.params.id as string, 10));
      if (!order) return void res.status(404).json({ error: "Order not found" });
      const { razorpay_payment_id, razorpay_signature } = req.body ?? {};
      if (
        !order.razorpayOrderId ||
        !verifyPaymentSignature(order.razorpayOrderId, razorpay_payment_id, razorpay_signature)
      ) {
        await db
          .update(ordersTable)
          .set({ status: "payment_failed", paymentStatus: "failed" })
          .where(eq(ordersTable.id, order.id));
        await releaseAllStock(order.id);
        res.status(400).json({ error: "Payment verification failed. Order not confirmed." });
        return;
      }
      const [updated] = await db
        .update(ordersTable)
        .set({
          status: "merchant_verification",
          paymentStatus: order.deliveryType === "regular" ? "captured" : "authorised",
          razorpayPaymentId: razorpay_payment_id,
        })
        .where(eq(ordersTable.id, order.id))
        .returning();
      const customer = await getOrCreateCustomer(req.auth!.userId);
      await db.delete(cartItemsTable).where(eq(cartItemsTable.customerId, customer.id));
      await notify(
        order.merchantId,
        "New order to verify",
        `Order ${order.orderNumber}: please verify the pieces and confirm pickup readiness.`,
      );
      res.json({ order: await withItems(updated, "customer") });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  },
);

// --- Lists per role ---
router.get("/trial-orders/mine", requireAuth("customer", "admin"), async (req: AuthedRequest, res: Response) => {
  const customer = await getOrCreateCustomer(req.auth!.userId);
  const orders = await db
    .select()
    .from(ordersTable)
    .where(eq(ordersTable.customerId, customer.id))
    .orderBy(desc(ordersTable.createdAt));
  res.json(await Promise.all(orders.map((o) => withItems(o, "customer"))));
});

router.get("/trial-orders/merchant", requireAuth("merchant"), async (req: AuthedRequest, res: Response) => {
  const orders = await db
    .select()
    .from(ordersTable)
    .where(eq(ordersTable.merchantId, req.auth!.userId))
    .orderBy(desc(ordersTable.createdAt));
  res.json(await Promise.all(orders.map((o) => withItems(o, "merchant"))));
});

router.get("/trial-orders/delivery", requireAuth("executive"), async (req: AuthedRequest, res: Response) => {
  const [exec] = await db
    .select()
    .from(executivesTable)
    .where(eq(executivesTable.userId, req.auth!.userId));
  if (!exec) return void res.json([]);
  const orders = await db
    .select()
    .from(ordersTable)
    .where(eq(ordersTable.executiveId, exec.id))
    .orderBy(desc(ordersTable.createdAt));
  res.json(await Promise.all(orders.map((o) => withItems(o, "delivery"))));
});

router.get("/trial-orders/admin", requireAuth("admin"), async (_req: AuthedRequest, res: Response) => {
  const orders = await db.select().from(ordersTable).orderBy(desc(ordersTable.createdAt));
  res.json(await Promise.all(orders.map((o) => withItems(o, "admin"))));
});

// --- Merchant verify / confirm or reject ---
router.post(
  "/trial-orders/:id/merchant/confirm",
  requireAuth("merchant"),
  async (req: AuthedRequest, res: Response): Promise<void> => {
    try {
      const order = await loadOrder(parseInt(req.params.id as string, 10));
      if (!order) return void res.status(404).json({ error: "Order not found" });
      if (order.merchantId !== req.auth!.userId)
        return void res.status(403).json({ error: "Not your order" });
      if (order.status !== "merchant_verification")
        return void res.status(409).json({ error: `Order is ${order.status}, not awaiting verification` });
      const accept = req.body?.accept !== false;
      if (!accept) {
        const settled = await settle(order, 0);
        const [updated] = await db
          .update(ordersTable)
          .set({ status: "merchant_rejected", ...settled })
          .where(eq(ordersTable.id, order.id))
          .returning();
        await releaseAllStock(order.id);
        res.json({ order: await withItems(updated, "merchant") });
        return;
      }
      // Auto-assign the first available executive; admin can reassign.
      const [exec] = await db.select().from(executivesTable).limit(1);
      const [updated] = await db
        .update(ordersTable)
        .set({
          status: exec ? "delivery_assigned" : "ready_for_pickup",
          executiveId: exec?.id ?? null,
          merchantConfirmedAt: new Date(),
          pickupOtp: generateOtp(),
          returnOtp: generateOtp(),
        })
        .where(eq(ordersTable.id, order.id))
        .returning();
      if (exec) {
        await notify(
          exec.userId,
          "Trial pickup assigned",
          `Order ${order.orderNumber} is ready at the merchant shop. Collect with the merchant pickup OTP.`,
        );
      }
      res.json({ order: await withItems(updated, "merchant") });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  },
);

// --- Admin assign / reassign delivery ---
router.post(
  "/trial-orders/:id/assign",
  requireAuth("admin"),
  async (req: AuthedRequest, res: Response): Promise<void> => {
    const order = await loadOrder(parseInt(req.params.id as string, 10));
    if (!order) return void res.status(404).json({ error: "Order not found" });
    const executiveId = parseInt(req.body?.executiveId, 10);
    const [exec] = await db.select().from(executivesTable).where(eq(executivesTable.id, executiveId));
    if (!exec) return void res.status(400).json({ error: "Executive not found" });
    const [updated] = await db
      .update(ordersTable)
      .set({
        executiveId,
        status: order.status === "ready_for_pickup" ? "delivery_assigned" : order.status,
      })
      .where(eq(ordersTable.id, order.id))
      .returning();
    await notify(exec.userId, "Trial order assigned", `Order ${order.orderNumber} assigned to you.`);
    res.json({ order: await withItems(updated, "admin") });
  },
);

async function deliveryOrder(req: AuthedRequest, res: Response) {
  const order = await loadOrder(parseInt(req.params.id as string, 10));
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return null;
  }
  const [exec] = await db
    .select()
    .from(executivesTable)
    .where(eq(executivesTable.userId, req.auth!.userId));
  if (!exec || order.executiveId !== exec.id) {
    res.status(403).json({ error: "This order is not assigned to you" });
    return null;
  }
  return order;
}

// --- Delivery: pickup OTP (merchant) ---
router.post("/trial-orders/:id/delivery/pickup", requireAuth("executive"), async (req: AuthedRequest, res: Response) => {
  const order = await deliveryOrder(req, res);
  if (!order) return;
  if (order.status !== "delivery_assigned")
    return void res.status(409).json({ error: `Order is ${order.status}, not ready for pickup` });
  if (!otpMatches(order.pickupOtp, req.body?.otp))
    return void res.status(400).json({ error: "Wrong pickup OTP. Ask the merchant for the OTP shown in their app." });
  const [updated] = await db
    .update(ordersTable)
    .set({ status: "picked_up", pickupOtpVerifiedAt: new Date() })
    .where(eq(ordersTable.id, order.id))
    .returning();
  res.json({ order: await withItems(updated, "delivery") });
});

// --- Delivery: arrival OTP (customer) starts the trial timer ---
router.post("/trial-orders/:id/delivery/arrive", requireAuth("executive"), async (req: AuthedRequest, res: Response) => {
  const order = await deliveryOrder(req, res);
  if (!order) return;
  if (order.status !== "picked_up")
    return void res.status(409).json({ error: `Order is ${order.status}, not picked up` });
  if (!otpMatches(order.arrivalOtp, req.body?.otp))
    return void res.status(400).json({ error: "Wrong delivery OTP. Ask the customer for the OTP shown in their app." });
  const now = new Date();
  if (order.deliveryType === "regular") {
    const rows = await loadItems(order.id);
    for (const r of rows) {
      await db.update(orderItemsTable)
        .set({ trialStatus: "kept", stockReserved: false })
        .where(eq(orderItemsTable.id, r.item.id));
    }
    const [done] = await db
      .update(ordersTable)
      .set({ status: "delivered", arrivalOtpVerifiedAt: now, deliveredAt: now, completedAt: now, keptAmount: order.heldAmount, releasedAmount: "0" })
      .where(eq(ordersTable.id, order.id))
      .returning();
    res.json({ order: await withItems(done, "delivery"), returnWindowDays: 7 });
    return;
  }
  const [updated] = await db
    .update(ordersTable)
    .set({
      status: "trial_in_progress",
      arrivalOtpVerifiedAt: now,
      trialStartedAt: now,
      trialEndsAt: new Date(now.getTime() + trialMinutes() * 60_000),
    })
    .where(eq(ordersTable.id, order.id))
    .returning();
  res.json({ order: await withItems(updated, "delivery"), trialMinutes: trialMinutes() });
});

// --- Delivery: kept/return selection + selection OTP (customer) ---
router.post("/trial-orders/:id/delivery/selection", requireAuth("executive"), async (req: AuthedRequest, res: Response) => {
  try {
    const order = await deliveryOrder(req, res);
    if (!order) return;
    if (order.deliveryType === "regular")
      return void res.status(409).json({ error: "Regular orders have no home-trial selection; customer can request return/exchange within 7 days." });
    if (order.status !== "trial_in_progress")
      return void res.status(409).json({ error: `Order is ${order.status}, trial not in progress` });
    if (!otpMatches(order.selectionOtp, req.body?.otp))
      return void res.status(400).json({ error: "Wrong selection OTP. Customer confirms the kept/return selection with their OTP." });
    const keptIds: number[] = Array.isArray(req.body?.keptItemIds) ? req.body.keptItemIds : [];
    const rows = await loadItems(order.id);
    let keptTotal = 0;
    let hasReturns = false;
    for (const r of rows) {
      const kept = keptIds.includes(r.item.id);
      if (kept) keptTotal += parseFloat(r.item.priceAtSale) * r.item.quantity;
      else hasReturns = true;
      await db
        .update(orderItemsTable)
        .set({ trialStatus: kept ? "kept" : "returned" })
        .where(eq(orderItemsTable.id, r.item.id));
    }
    const fee = parseFloat(order.trialFee ?? "0");
    // Trial fee is non-refundable: captured with kept amount, or alone.
    const captureInr = Math.min(keptTotal + fee, parseFloat(order.heldAmount ?? order.totalAmount));
    const settled = await settle(order, captureInr);
    const [updated] = await db
      .update(ordersTable)
      .set({
        status: hasReturns ? "returning_to_merchant" : "completed",
        selectionOtpVerifiedAt: new Date(),
        completedAt: hasReturns ? null : new Date(),
        ...settled,
      })
      .where(eq(ordersTable.id, order.id))
      .returning();
    res.json({
      order: await withItems(updated, "delivery"),
      keptTotal,
      trialFeeApplied: fee,
      releasedAmount: settled.releasedAmount,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// --- Delivery: return OTP (merchant) closes the order ---
router.post("/trial-orders/:id/delivery/return", requireAuth("executive"), async (req: AuthedRequest, res: Response) => {
  const order = await deliveryOrder(req, res);
  if (!order) return;
  if (order.status !== "returning_to_merchant")
    return void res.status(409).json({ error: `Order is ${order.status}, not awaiting return` });
  if (!otpMatches(order.returnOtp, req.body?.otp))
    return void res.status(400).json({ error: "Wrong return OTP. Ask the merchant for the OTP shown in their app." });
  await restockReturned(order.id);
  const [updated] = await db
    .update(ordersTable)
    .set({ status: "completed", returnOtpVerifiedAt: new Date(), completedAt: new Date() })
    .where(eq(ordersTable.id, order.id))
    .returning();
  res.json({ order: await withItems(updated, "delivery") });
});

// --- Regular only: 7-day return/exchange request ---
router.post("/trial-orders/:id/return-request", requireAuth("customer", "admin"), async (req: AuthedRequest, res: Response) => {
  const order = await loadOrder(parseInt(req.params.id as string, 10));
  if (!order) return void res.status(404).json({ error: "Order not found" });
  if (order.deliveryType !== "regular" || order.status !== "delivered" || !order.deliveredAt)
    return void res.status(409).json({ error: "Only delivered regular orders can request return/exchange. Try & Buy orders have no returns after the selection OTP." });
  if (Date.now() - new Date(order.deliveredAt).getTime() > 7 * 24 * 60 * 60 * 1000)
    return void res.status(409).json({ error: "The 7-day return/exchange window has ended." });
  const returnType = req.body?.returnType === "exchange" ? "exchange" : "return";
  const [updated] = await db
    .update(ordersTable)
    .set({ status: "return_requested", returnType, returnReason: String(req.body?.reason ?? "").slice(0, 500) || null, returnRequestedAt: new Date() })
    .where(eq(ordersTable.id, order.id))
    .returning();
  await notify(order.merchantId, "Return/exchange requested", `Order ${order.orderNumber}: customer requested ${returnType} within 7 days.`);
  res.json({ order: await withItems(updated, "customer") });
});

// Admin closes a return/exchange after pieces are received back.
// Return: refund item total (delivery fee is not refunded). Exchange: no refund.
router.post("/trial-orders/:id/return/complete", requireAuth("admin"), async (req: AuthedRequest, res: Response) => {
  try {
    const order = await loadOrder(parseInt(req.params.id as string, 10));
    if (!order) return void res.status(404).json({ error: "Order not found" });
    if (order.status !== "return_requested")
      return void res.status(409).json({ error: `Order is ${order.status}, no return/exchange pending` });
    let refundId: string | null = null;
    let paymentStatus = order.paymentStatus;
    if (order.returnType === "return" && order.razorpayPaymentId && razorpayConfigured()) {
      const refund = await refundPayment(order.razorpayPaymentId, parseFloat(order.totalAmount));
      refundId = refund.id ?? null;
      paymentStatus = "refunded";
    }
    const rows = await loadItems(order.id);
    for (const r of rows) {
      await db.update(productsTable)
        .set({ stock: sql`${productsTable.stock} + ${r.item.quantity}` })
        .where(eq(productsTable.id, r.item.productId));
    }
    const [updated] = await db
      .update(ordersTable)
      .set({ status: "return_completed", paymentStatus, razorpayRefundId: refundId, releasedAmount: order.returnType === "return" ? order.totalAmount : "0" })
      .where(eq(ordersTable.id, order.id))
      .returning();
    res.json({ order: await withItems(updated, "admin") });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// --- Customer cancel before pickup: full release/refund ---
router.post("/trial-orders/:id/cancel", requireAuth("customer", "admin"), async (req: AuthedRequest, res: Response) => {
  try {
    const order = await loadOrder(parseInt(req.params.id as string, 10));
    if (!order) return void res.status(404).json({ error: "Order not found" });
    if (!["payment_pending", "merchant_verification", "ready_for_pickup", "delivery_assigned"].includes(order.status))
      return void res.status(409).json({ error: `Order is ${order.status} and can no longer be cancelled` });
    const settled = order.razorpayPaymentId
      ? await settle(order, 0)
      : { paymentStatus: order.paymentStatus, keptAmount: "0.00", releasedAmount: order.totalAmount, razorpayRefundId: null };
    const [updated] = await db
      .update(ordersTable)
      .set({ status: "cancelled", ...settled })
      .where(eq(ordersTable.id, order.id))
      .returning();
    await releaseAllStock(order.id);
    res.json({ order: await withItems(updated, "customer") });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
