import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";

const service = new Hono<WorkerEnvironment>();

service.post("/lookup", async (c) => {
  try {
    const body = await c.req.json<{ orderId?: unknown; email?: unknown }>();
    const orderId = typeof body.orderId === "string" ? body.orderId.trim().slice(0, 100) : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
    if (!orderId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return c.json({ success: false, error: "Enter a valid order number and checkout email." }, 400);
    }
    const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const ipHashBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip)));
    const keyHash = Array.from(ipHashBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    await c.env.DB.prepare(`INSERT INTO public_tracking_rate_limits (key_hash, window_started_at, attempts)
      VALUES (?, ?, 1) ON CONFLICT(key_hash) DO UPDATE SET
        attempts=CASE WHEN public_tracking_rate_limits.window_started_at<? THEN 1 ELSE public_tracking_rate_limits.attempts+1 END,
        window_started_at=CASE WHEN public_tracking_rate_limits.window_started_at<? THEN excluded.window_started_at ELSE public_tracking_rate_limits.window_started_at END`)
      .bind(keyHash, now, windowStart, windowStart).run();
    const rate = await c.env.DB.prepare("SELECT attempts FROM public_tracking_rate_limits WHERE key_hash=?")
      .bind(keyHash).first<{ attempts: number }>();
    if (Number(rate?.attempts ?? 0) > 10) {
      return c.json({ success: false, error: "Too many tracking attempts. Please wait 15 minutes and try again." }, 429);
    }
    const order = await c.env.DB.prepare(`
      SELECT id, order_reference, order_status, payment_status, created_at, tracking_number
      FROM orders WHERE (id=? OR order_reference=?) AND LOWER(TRIM(customer_email))=? LIMIT 1
    `).bind(orderId, orderId, email).first<{
      id: string; order_reference: string | null; order_status: string | null;
      payment_status: string | null; created_at: string | null; tracking_number: string | null;
    }>();
    if (!order) return c.json({ success: false, error: "We could not find an order matching those details." }, 404);
    return c.json({ success: true, data: {
      orderId: order.order_reference || order.id,
      status: order.order_status,
      paymentStatus: order.payment_status,
      createdAt: order.created_at,
      trackingNumber: order.tracking_number,
      carrier: order.tracking_number ? "Use this tracking number with your carrier" : null,
    } });
  } catch (error) {
    console.error("Worker order tracking lookup failed:", error);
    return c.json({ success: false, error: "Unable to look up this order." }, 500);
  }
});

export default service;
