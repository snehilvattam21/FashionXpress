import { pgTable, serial, text, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** Serviceable pincodes: browsing is open everywhere, ordering is not. */
export const serviceablePincodesTable = pgTable("serviceable_pincodes", {
  id: serial("id").primaryKey(),
  pincode: text("pincode").notNull().unique(),
  areaName: text("area_name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const insertServiceablePincodeSchema = createInsertSchema(serviceablePincodesTable).omit({ id: true, createdAt: true });
export type InsertServiceablePincode = z.infer<typeof insertServiceablePincodeSchema>;
export type ServiceablePincode = typeof serviceablePincodesTable.$inferSelect;
