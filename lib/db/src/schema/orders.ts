import {
  pgTable,
  serial,
  integer,
  text,
  timestamp,
  numeric,
  boolean,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { customersTable } from "./customers.js";
import { productsTable } from "./catalog.js";
import { usersTable } from "./users.js";
import { executivesTable } from "./executives.js";

export const TRIAL_ORDER_STATUSES = ["payment_pending","payment_failed","merchant_verification","merchant_rejected","ready_for_pickup","delivery_assigned","picked_up","trial_in_progress","selection_done","returning_to_merchant","delivered","return_requested","return_completed","completed","cancelled","pending","confirmed","processing","shipped"] as const;

export const ordersTable = pgTable("orders", {
  id: serial("id").primaryKey(),
  orderNumber: text("order_number").notNull().unique(),
  customerId: integer("customer_id")
    .notNull()
    .references(() => customersTable.id, { onDelete: "cascade" }),
  status: text("status", {
    enum: TRIAL_ORDER_STATUSES,
  })
    .notNull()
    .default("pending"),
  deliveryMode: text("delivery_mode", {
    enum: ["express", "try_buy"],
  })
    .notNull()
    .default("express"),
  subtotalAmount: numeric("subtotal_amount", { precision: 10, scale: 2 }),
  couponCode: text("coupon_code"),
  discountAmount: numeric("discount_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  deliveryCharge: numeric("delivery_charge", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  totalAmount: numeric("total_amount", { precision: 10, scale: 2 }).notNull(),
  paymentMethod: text("payment_method", {
    enum: ["razorpay", "upi", "card", "wallet", "netbanking"],
  })
    .notNull()
    .default("razorpay"),
  paymentStatus: text("payment_status", {
    enum: ["pending","paid","failed","refunded","partially_refunded","unpaid","authorised","partially_captured","captured","released","refund_pending","not_configured"],
  })
    .notNull()
    .default("pending"),
  razorpayOrderId: text("razorpay_order_id"),
  razorpayPaymentId: text("razorpay_payment_id"),
  razorpaySignature: text("razorpay_signature"),
  refundStatus: text("refund_status", {
    enum: ["none", "initiated", "processed", "failed"],
  })
    .notNull()
    .default("none"),
  refundId: text("refund_id"),
  refundAmount: numeric("refund_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  refundReason: text("refund_reason"),
  deliveryOtpCode: text("delivery_otp_code"),
  deliveryOtpVerifiedAt: timestamp("delivery_otp_verified_at", { withTimezone: true }),
  bookingId: integer("booking_id"),
  addressId: integer("address_id"),
  shippingAddress: text("shipping_address").notNull(),
  specialRequirements: text("special_requirements"),
  merchantId: integer("merchant_id").references(() => usersTable.id),
  executiveId: integer("executive_id").references(() => executivesTable.id),
  razorpayRefundId: text("razorpay_refund_id"),
  heldAmount: numeric("held_amount", { precision: 10, scale: 2 }),
  keptAmount: numeric("kept_amount", { precision: 10, scale: 2 }),
  releasedAmount: numeric("released_amount", { precision: 10, scale: 2 }),
  trialFee: numeric("trial_fee", { precision: 10, scale: 2 }).notNull().default("0"),
  deliveryType: text("delivery_type", { enum: ["try_and_buy", "regular"] }).notNull().default("try_and_buy"),
  deliveryFee: numeric("delivery_fee", { precision: 10, scale: 2 }).notNull().default("0"),
  pincode: text("pincode"),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  returnType: text("return_type", { enum: ["return", "exchange"] }),
  returnReason: text("return_reason"),
  returnRequestedAt: timestamp("return_requested_at", { withTimezone: true }),
  pickupOtp: text("pickup_otp"),
  arrivalOtp: text("arrival_otp"),
  selectionOtp: text("selection_otp"),
  returnOtp: text("return_otp"),
  pickupOtpVerifiedAt: timestamp("pickup_otp_verified_at", { withTimezone: true }),
  arrivalOtpVerifiedAt: timestamp("arrival_otp_verified_at", { withTimezone: true }),
  selectionOtpVerifiedAt: timestamp("selection_otp_verified_at", { withTimezone: true }),
  returnOtpVerifiedAt: timestamp("return_otp_verified_at", { withTimezone: true }),
  merchantConfirmedAt: timestamp("merchant_confirmed_at", { withTimezone: true }),
  trialStartedAt: timestamp("trial_started_at", { withTimezone: true }),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const insertOrderSchema = createInsertSchema(ordersTable).omit({
  id: true,
  createdAt: true,
});
export type InsertOrder = z.infer<typeof insertOrderSchema>;
export type Order = typeof ordersTable.$inferSelect;

export const orderItemsTable = pgTable("order_items", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id")
    .notNull()
    .references(() => ordersTable.id, { onDelete: "cascade" }),
  productId: integer("product_id")
    .notNull()
    .references(() => productsTable.id),
  quantity: integer("quantity").notNull().default(1),
  priceAtSale: numeric("price_at_sale", { precision: 10, scale: 2 }).notNull(),
  color: text("color").notNull(),
  size: text("size").notNull(),
  itemStatus: text("item_status", {
    enum: ["pending", "kept", "returned"],
  })
    .notNull()
    .default("pending"),
  merchantId: integer("merchant_id").references(() => usersTable.id),
  trialStatus: text("trial_status", { enum: ["pending", "kept", "returned"] }).notNull().default("pending"),
  stockReserved: boolean("stock_reserved").notNull().default(false),
  refundedAmount: numeric("refunded_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
});
export const insertOrderItemSchema = createInsertSchema(orderItemsTable).omit({
  id: true,
});
export type InsertOrderItem = z.infer<typeof insertOrderItemSchema>;
export type OrderItem = typeof orderItemsTable.$inferSelect;
