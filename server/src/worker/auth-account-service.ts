import { Hono, type Context } from "hono";
import bcrypt from "bcryptjs";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";
import { d1First, d1Run } from "./db";
import { sendVerificationCode } from "./email-service";

const service = new Hono<WorkerEnvironment>();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function linkedAdmin(c: Context<WorkerEnvironment>) {
  return d1First<{ id: string; email: string; name: string | null; phone: string | null; password_hash: string; role: string }>(
    c.env.DB, "SELECT id,email,name,phone,password_hash,role FROM admin_users WHERE id=? AND role='store_owner' LIMIT 1", [c.get("adminId")]);
}

service.patch("/profile", accountAuthMiddleware, async (c) => {
  try {
    const admin = await linkedAdmin(c);
    if (!admin) return c.json({ success: false, error: "Merchant account not found." }, 404);
    const body = await c.req.json<{ name?: unknown; phone?: unknown }>();
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
    const phone = typeof body.phone === "string" ? body.phone.trim().slice(0, 50) : null;
    if (!name) return c.json({ success: false, error: "Name is required." }, 400);
    await d1Run(c.env.DB, "UPDATE admin_users SET name=?,phone=?,updated_at=? WHERE id=?", [name, phone, new Date().toISOString(), admin.id]);
    return c.json({ success: true, data: { id: admin.id, name, email: admin.email, phone, role: "store_owner" } });
  } catch (error) {
    console.error("Worker profile update failed:", error);
    return c.json({ success: false, error: "Unable to update your profile." }, 500);
  }
});

service.post("/change-password", accountAuthMiddleware, async (c) => {
  try {
    const body = await c.req.json<{ currentPassword?: string; newPassword?: string }>();
    const admin = await linkedAdmin(c);
    if (!admin) return c.json({ success: false, error: "Merchant account not found." }, 404);
    if (!body.currentPassword || !body.newPassword || body.newPassword.length < 8 || body.newPassword.length > 128) {
      return c.json({ success: false, error: "Enter your current password and a new password of at least 8 characters." }, 400);
    }
    if (!(await bcrypt.compare(body.currentPassword, admin.password_hash))) {
      return c.json({ success: false, error: "Current password is incorrect." }, 401);
    }
    const passwordHash = await bcrypt.hash(body.newPassword, 12);
    const now = new Date().toISOString();
    await c.env.DB.prepare("UPDATE admin_users SET password_hash=?,updated_at=? WHERE id=?")
      .bind(passwordHash, now, admin.id).run();
    return c.json({ success: true, data: { message: "Password updated successfully." } });
  } catch (error) {
    console.error("Worker password change failed:", error);
    return c.json({ success: false, error: "Unable to change your password." }, 500);
  }
});

service.post("/change-email", accountAuthMiddleware, async (c) => {
  try {
    const body = await c.req.json<{ currentPassword?: string; newEmail?: string }>();
    const admin = await linkedAdmin(c);
    const email = typeof body.newEmail === "string" ? body.newEmail.trim().toLowerCase() : "";
    if (!admin) return c.json({ success: false, error: "Merchant account not found." }, 404);
    if (!body.currentPassword || !emailPattern.test(email) || email.length > 254) {
      return c.json({ success: false, error: "Enter your current password and a valid new email address." }, 400);
    }
    if (!(await bcrypt.compare(body.currentPassword, admin.password_hash))) {
      return c.json({ success: false, error: "Current password is incorrect." }, 401);
    }
    const collision = await d1First<{ id: string }>(c.env.DB,
      "SELECT id FROM admin_users WHERE LOWER(email)=? AND id<>? LIMIT 1", [email, admin.id]);
    const customerCollision = await d1First<{ id: string }>(c.env.DB,
      "SELECT id FROM platform_customers WHERE LOWER(email)=? AND id<>? LIMIT 1", [email, c.get("customerId")]);
    if (collision || customerCollision) return c.json({ success: false, error: "An account with this email already exists." }, 409);
    const now = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE admin_users SET email=?,updated_at=? WHERE id=?").bind(email, now, admin.id),
      c.env.DB.prepare("UPDATE platform_customers SET email=?,updated_at=? WHERE id=?").bind(email, now, c.get("customerId")),
    ]);
    return c.json({ success: true, data: { message: "Email updated successfully.", email } });
  } catch (error) {
    console.error("Worker email change failed:", error);
    return c.json({ success: false, error: "Unable to change your email." }, 500);
  }
});

service.post("/forgot-password", async (c) => {
  try {
    const body = await c.req.json<{ email?: string }>();
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!emailPattern.test(email) || email.length > 254) return c.json({ success: false, error: "Enter a valid email address." }, 400);
    const admin = await d1First<{ id: string; name: string | null; email: string }>(
      c.env.DB, "SELECT id,name,email FROM admin_users WHERE LOWER(email)=? AND role='store_owner' LIMIT 1", [email]);
    const genericMessage = "If an account exists for that email, a verification code will be sent.";
    if (!admin) return c.json({ success: true, data: { message: genericMessage } });
    if (!c.env.RESEND_API_KEY || !c.env.EMAIL_FROM) return c.json({ success: false, error: "Password recovery email is not configured for this Worker." }, 503);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code))), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    await c.env.DB.prepare("UPDATE auth_codes SET used_at=? WHERE email=? AND purpose='password_reset' AND used_at IS NULL").bind(now, email).run();
    await c.env.DB.prepare("INSERT INTO auth_codes (id,email,code_hash,purpose,expires_at,used_at,created_at) VALUES (?,?,?,'password_reset',?,NULL,?)")
      .bind(`reset_${crypto.randomUUID()}`, email, hash, new Date(Date.now() + 10 * 60 * 1000).toISOString(), now).run();
    try {
      await sendVerificationCode(c.env, { recipient: email, code, purpose: "password_reset" });
    } catch (error) {
      console.error("Worker recovery email failed:", error);
      await c.env.DB.prepare("UPDATE auth_codes SET used_at=? WHERE email=? AND purpose='password_reset' AND used_at IS NULL").bind(new Date().toISOString(), email).run();
      return c.json({ success: false, error: "Unable to send a recovery code right now." }, 502);
    }
    return c.json({ success: true, data: { message: genericMessage, expiresInSeconds: 600, delivery: "email" } });
  } catch (error) {
    console.error("Worker password recovery request failed:", error);
    return c.json({ success: false, error: "Unable to request password recovery." }, 500);
  }
});

service.post("/forgot-password/verify", async (c) => {
  try {
    const body = await c.req.json<{ email?: string; code?: string }>();
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!emailPattern.test(email) || !/^\d{6}$/.test(code)) return c.json({ success: false, error: "Enter the email and 6-digit code." }, 400);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code))), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    const row = await d1First<{ id: string }>(c.env.DB,
      "SELECT id FROM auth_codes WHERE email=? AND code_hash=? AND purpose='password_reset' AND used_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1", [email, hash, now]);
    if (!row) return c.json({ success: false, error: "The verification code is invalid or expired." }, 400);
    const consumed = await d1Run(c.env.DB,
      "UPDATE auth_codes SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>?", [now, row.id, now]);
    if (consumed.meta?.changes !== 1) return c.json({ success: false, error: "The verification code has already been used." }, 400);
    const resetToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(resetToken))), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await c.env.DB.prepare("INSERT INTO auth_codes (id,email,code_hash,purpose,expires_at,used_at,created_at) VALUES (?,?,?,'password_reset_session',?,NULL,?)")
      .bind(`reset_session_${crypto.randomUUID()}`, email, tokenHash, new Date(Date.now() + 10 * 60 * 1000).toISOString(), now).run();
    return c.json({ success: true, data: { resetToken, expiresInSeconds: 600 } });
  } catch (error) {
    console.error("Worker password recovery verification failed:", error);
    return c.json({ success: false, error: "Unable to verify the recovery code." }, 500);
  }
});

service.post("/forgot-password/reset", async (c) => {
  try {
    const body = await c.req.json<{ resetToken?: string; newPassword?: string }>();
    const token = typeof body.resetToken === "string" ? body.resetToken.trim() : "";
    const password = typeof body.newPassword === "string" ? body.newPassword : "";
    if (token.length < 32 || token.length > 256 || password.length < 8 || password.length > 128) {
      return c.json({ success: false, error: "The reset session is invalid or the password does not meet requirements." }, 400);
    }
    const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    const session = await d1First<{ id: string; email: string }>(c.env.DB,
      "SELECT id,email FROM auth_codes WHERE code_hash=? AND purpose='password_reset_session' AND used_at IS NULL AND expires_at>? LIMIT 1", [tokenHash, now]);
    if (!session) return c.json({ success: false, error: "The reset session is invalid or expired." }, 400);
    const admin = await d1First<{ id: string }>(c.env.DB, "SELECT id FROM admin_users WHERE LOWER(email)=? AND role='store_owner' LIMIT 1", [session.email]);
    if (!admin) return c.json({ success: false, error: "The merchant account no longer exists." }, 404);
    const passwordHash = await bcrypt.hash(password, 12);
    const consumed = await d1Run(c.env.DB,
      "UPDATE auth_codes SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>?", [now, session.id, now]);
    if (consumed.meta?.changes !== 1) return c.json({ success: false, error: "The reset session has already been used." }, 400);
    await c.env.DB.prepare("UPDATE admin_users SET password_hash=?,updated_at=? WHERE id=?")
      .bind(passwordHash, now, admin.id).run();
    return c.json({ success: true, data: { message: "Password reset successfully." } });
  } catch (error) {
    console.error("Worker password reset failed:", error);
    return c.json({ success: false, error: "Unable to reset your password." }, 500);
  }
});

export default service;
