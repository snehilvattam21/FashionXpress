import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import crypto from "node:crypto";
import { db, usersTable, customersTable, otpCodesTable } from "@workspace/db";
import {
  RegisterCustomerBody,
  RegisterCustomerResponse,
  LoginBody,
  LoginResponse,
  GetCurrentUserResponse,
} from "@workspace/api-zod";
import { comparePassword, hashPassword, signToken } from "../lib/auth.js";
import { requireAuth, type AuthedRequest } from "../middlewares/auth.js";
import { isValidEmail, normalizeEmail, sendEmailOtp } from "../lib/email.js";
import { ensureAuthSchema } from "../lib/ensure-schema.js";

function generateOtpCode(length = 6): string {
  return crypto.randomInt(Math.pow(10, length - 1), Math.pow(10, length)).toString();
}
function hashOtp(otp: string): string {
  const secret = process.env.SESSION_SECRET || "fx-otp-local-salt";
  return crypto.createHash("sha256").update(`${secret}:${otp}`).digest("hex");
}

const router: IRouter = Router();


async function verifyStoredOtp(
  identifier: string,
  otp: string,
  purpose: "login" | "reset_password",
): Promise<{ ok: boolean; error?: string }> {
  await ensureAuthSchema();
  const [latest] = await db
    .select()
    .from(otpCodesTable)
    .where(
      and(
        eq(otpCodesTable.phone, identifier),
        eq(otpCodesTable.purpose, purpose),
        isNull(otpCodesTable.verifiedAt),
        gt(otpCodesTable.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(otpCodesTable.createdAt))
    .limit(1);
  if (!latest) return { ok: false, error: "OTP expired or not found. Please request a new OTP." };
  if (latest.attempts >= 5) return { ok: false, error: "Too many invalid attempts. Please request a new OTP." };
  if (hashOtp(otp.trim()) !== latest.codeHash) {
    await db.update(otpCodesTable).set({ attempts: latest.attempts + 1 }).where(eq(otpCodesTable.id, latest.id));
    return { ok: false, error: "Invalid OTP. Please check your email and try again." };
  }
  await db.update(otpCodesTable).set({ verifiedAt: new Date() }).where(eq(otpCodesTable.id, latest.id));
  return { ok: true };
}

// ── Email OTP: Send OTP (primary login until WhatsApp is configured) ───────
// OTP rows reuse otp_codes; the phone column stores `email:<address>` so no
// migration is needed and WhatsApp rows never collide with email rows.
router.post("/auth/email-otp/send", async (req: Request, res: Response): Promise<void> => {
  try {
    await ensureAuthSchema();
    const email = normalizeEmail(String(req.body?.email || ""));
    const purpose: "login" | "reset_password" =
      req.body?.purpose === "reset_password" ? "reset_password" : "login";
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Please enter a valid email address." });
      return;
    }
    if (purpose === "reset_password") {
      const existing = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.email, email))
        .limit(1);
      if (existing.length === 0) {
        res.status(404).json({ error: "No account found with this email address." });
        return;
      }
    }
    const identifier = `email:${email}`;
    const [recent] = await db
      .select()
      .from(otpCodesTable)
      .where(and(eq(otpCodesTable.phone, identifier), eq(otpCodesTable.purpose, purpose)))
      .orderBy(desc(otpCodesTable.createdAt))
      .limit(1);
    if (recent && Date.now() - new Date(recent.createdAt).getTime() < 30_000) {
      res.status(429).json({ error: "Please wait 30 seconds before requesting another OTP." });
      return;
    }
    const otp = generateOtpCode(6);
    await db.insert(otpCodesTable).values({
      phone: identifier,
      codeHash: hashOtp(otp),
      purpose,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    const result = await sendEmailOtp(email, otp, purpose);
    if (!result.sent) {
      res.status(502).json({
        error: result.error || "Could not send email OTP. Please try again.",
      });
      return;
    }
    res.json({
      success: true,
      channel: "email",
      provider: result.provider,
      email,
      expiresInSeconds: 300,
      message:
        result.provider === "dev_mock"
          ? "Local test mode: OTP generated (configure email provider for live delivery)."
          : `OTP sent to ${email}`,
      ...(result.devOtp ? { devOtp: result.devOtp } : {}),
    });
  } catch (err: any) {
    console.error("POST /auth/email-otp/send error:", err);
    res.status(500).json({ error: "Failed to send OTP." });
  }
});

// ── Email OTP: Verify OTP & Sign In (or Auto-Register Customer) ────────────
router.post("/auth/email-otp/verify", async (req: Request, res: Response): Promise<void> => {
  try {
    const email = normalizeEmail(String(req.body?.email || ""));
    const otp = String(req.body?.otp || "").trim();
    const providedName = String(req.body?.name || "").trim();
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Invalid email address." });
      return;
    }
    if (!/^\d{4,6}$/.test(otp)) {
      res.status(400).json({ error: "Please enter the 6-digit OTP sent to your email." });
      return;
    }
    const check = await verifyStoredOtp(`email:${email}`, otp, "login");
    if (!check.ok) {
      res.status(401).json({ error: check.error });
      return;
    }
    let [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);
    let isNewUser = false;
    if (!user) {
      isNewUser = true;
      const randomPasswordHash = await hashPassword(generateOtpCode(6) + Date.now());
      const [inserted] = await db
        .insert(usersTable)
        .values({
          name: providedName || email.split("@")[0],
          email,
          phone: null,
          passwordHash: randomPasswordHash,
          role: "customer",
        })
        .returning();
      user = inserted!;
      await db.insert(customersTable).values({ userId: user.id }).onConflictDoNothing();
    } else if (providedName && (user.name.startsWith("Customer ") || !user.name)) {
      const [updated] = await db
        .update(usersTable)
        .set({ name: providedName })
        .where(eq(usersTable.id, user.id))
        .returning();
      user = updated!;
    }
    const token = signToken({
      userId: user.id,
      role: user.role as "customer" | "admin" | "executive" | "merchant",
    });
    res.json({
      token,
      isNewUser,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        role: user.role,
        pincode: (user as any).pincode ?? null,
        address: (user as any).address ?? null,
        createdAt: user.createdAt,
      },
    });
  } catch (err: any) {
    console.error("POST /auth/email-otp/verify error:", err);
    res.status(500).json({ error: "OTP verification failed." });
  }
});

router.post("/auth/register", async (req: Request, res: Response): Promise<void> => {
  const parsed = RegisterCustomerBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { name, email, password, phone } = parsed.data;

  const [existing] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, email.toLowerCase()));
  if (existing) {
    res.status(400).json({ error: "An account with this email already exists" });
    return;
  }

  const passwordHash = await hashPassword(password);
  const [user] = await db
    .insert(usersTable)
    .values({
      name,
      email: email.toLowerCase(),
      phone,
      passwordHash,
      role: "customer",
    })
    .returning();

  if (!user) {
    res.status(500).json({ error: "Failed to create account" });
    return;
  }

  await db.insert(customersTable).values({ userId: user.id });

  const token = signToken({ userId: user.id, role: "customer" });
  res.status(201).json(
    RegisterCustomerResponse.parse({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        role: user.role,
        createdAt: user.createdAt,
      },
    }),
  );
});

router.post("/auth/login", async (req: Request, res: Response): Promise<void> => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const email = parsed.data.email.trim().toLowerCase();
  const password = parsed.data.password.trim();

  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, email));

  if (!user || !(await comparePassword(password, user.passwordHash))) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const token = signToken({ userId: user.id, role: user.role as "customer" | "admin" | "executive" | "merchant" });
  res.json(
    LoginResponse.parse({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        role: user.role,
        createdAt: user.createdAt,
      },
    }),
  );
});

router.get(
  "/auth/me",
  requireAuth(),
  async (req: AuthedRequest, res: Response): Promise<void> => {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, req.auth!.userId));

    if (!user) {
      res.status(401).json({ error: "User not found" });
      return;
    }

    res.json(
      GetCurrentUserResponse.parse({
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        role: user.role,
        createdAt: user.createdAt,
      }),
    );
  },
);

export default router;
