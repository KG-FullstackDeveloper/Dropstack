import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";
import { d1First, d1Run } from "./db";
import { sendOrderConfirmationEmail } from "./email-service";

const service = new Hono<WorkerEnvironment>();

async function expireReservation(database: WorkerEnvironment["Bindings"]["DB"], orderId: string, now: string) {
  const items = await database.prepare(
    "SELECT product_id, variant_id, quantity, reservation_stock_source FROM order_items WHERE order_id=?",
  ).bind(orderId).all<{ product_id: string; variant_id: string | null; quantity: number; reservation_stock_source: string | null }>();
  const statements = [database.prepare(
    `UPDATE orders SET reservation_released_at=?, order_status='cancelled', updated_at=?
     WHERE id=? AND order_status='payment_pending' AND confirmed_at IS NULL AND reservation_released_at IS NULL`,
  ).bind(now, now, orderId)];
  const assertionId = `assert_expire_${crypto.randomUUID()}`;
  statements.push(database.prepare(
    "INSERT INTO checkout_assertions (id, valid) SELECT ?, CASE WHEN changes()=1 THEN 1 ELSE 0 END",
  ).bind(assertionId));
  for (const item of items.results ?? []) {
    if (item.reservation_stock_source === "variant" && item.variant_id) {
      statements.push(database.prepare(
        `UPDATE products SET variants=json_set(variants,
          '$[' || (SELECT CAST(key AS INTEGER) FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) || '].stock',
          CAST((SELECT json_extract(value,'$.stock') FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) AS INTEGER)+?), updated_at=?
         WHERE id=? AND EXISTS (SELECT 1 FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?)`,
      ).bind(item.variant_id, item.variant_id, item.quantity, now, item.product_id, item.variant_id));
    } else {
      statements.push(database.prepare("UPDATE products SET stock=COALESCE(stock,0)+?, updated_at=? WHERE id=?").bind(item.quantity, now, item.product_id));
    }
  }
  statements.push(database.prepare("DELETE FROM checkout_assertions WHERE id=?").bind(assertionId));
  await database.batch(statements);
}

service.post("/", async (c) => {
  try {
    const body = await c.req.json<{ orderId?: string; confirmationToken?: string }>();
    const orderId = typeof body.orderId === "string" ? body.orderId.trim().slice(0, 120) : "";
    const token = typeof body.confirmationToken === "string" ? body.confirmationToken.trim() : "";
    if (!orderId || token.length < 32 || token.length > 256) {
      return c.json({ success: false, error: "Order ID and a valid confirmation token are required." }, 400);
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
    const tokenHash = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    const order = await d1First<{
      id: string; order_reference: string | null; confirmation_token_hash: string | null;
      confirmed_at: string | null; reservation_expires_at: string | null;
      reservation_released_at: string | null; order_status: string | null; payment_status: string | null;
      email_sent: number | null; customer_name: string; customer_email: string;
      total: number; currency: string; shipping_address: string; city: string | null;
      state: string | null; postal_code: string | null; country: string | null;
    }>(c.env.DB, `SELECT id, order_reference, confirmation_token_hash, confirmed_at,
      reservation_expires_at, reservation_released_at, order_status, payment_status, email_sent,
      customer_name, customer_email, total, currency, shipping_address, city, state, postal_code, country
      FROM orders WHERE id=?`, [orderId]);
    if (!order) return c.json({ success: false, error: "This order could not be found." }, 404);
    if (!order.confirmation_token_hash || order.confirmation_token_hash !== tokenHash) {
      return c.json({ success: false, error: "The confirmation link is invalid." }, 403);
    }
    if (order.reservation_released_at || order.order_status === "cancelled") {
      return c.json({ success: false, error: "This order reservation has expired. Please place a new order." }, 410);
    }
    if (!order.confirmed_at && (!order.reservation_expires_at || order.reservation_expires_at <= now)) {
      await expireReservation(c.env.DB, orderId, now);
      return c.json({ success: false, error: "This order reservation has expired. Please place a new order." }, 410);
    }
    if (!order.confirmed_at) {
      const result = await d1Run(c.env.DB,
        `UPDATE orders SET order_status='payment_review_pending', confirmed_at=?, updated_at=?
         WHERE id=? AND confirmation_token_hash=? AND confirmed_at IS NULL
           AND reservation_released_at IS NULL AND order_status='payment_pending'
           AND reservation_expires_at>?`, [now, now, orderId, tokenHash, now]);
      if (result.meta?.changes !== 1) return c.json({ success: false, error: "This order cannot be confirmed in its current state." }, 409);
    }
    const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const claim = await d1Run(c.env.DB, `UPDATE orders SET email_claimed=1, email_claimed_at=?
      WHERE id=? AND confirmed_at IS NOT NULL AND email_sent=0
        AND (email_claimed=0 OR email_claimed_at IS NULL OR email_claimed_at<?)`, [now, orderId, staleCutoff]);
    if (claim.meta?.changes === 1) {
      try {
        const items = await c.env.DB.prepare(
          "SELECT product_name, quantity, total FROM order_items WHERE order_id=?",
        ).bind(orderId).all<{ product_name: string; quantity: number; total: number }>();
        const sent = await sendOrderConfirmationEmail(c.env, {
          orderId, orderReference: order.order_reference ?? orderId,
          customerName: order.customer_name, customerEmail: order.customer_email,
          total: Number(order.total), currency: order.currency,
          shippingAddress: [order.shipping_address, order.city, order.state, order.postal_code, order.country].filter(Boolean).join(", "),
          items: (items.results ?? []).map((item) => ({ productName: item.product_name, quantity: item.quantity, total: Number(item.total) })),
        });
        await d1Run(c.env.DB,
          "UPDATE orders SET email_sent=?, email_claimed=0, email_claimed_at=NULL, updated_at=? WHERE id=?",
          [sent ? 1 : 0, new Date().toISOString(), orderId]);
      } catch (error) {
        console.error("Worker order confirmation email failed:", error);
        await d1Run(c.env.DB, "UPDATE orders SET email_claimed=0, email_claimed_at=NULL WHERE id=? AND email_sent=0", [orderId]);
      }
    }
    const current = await d1First<{ order_status: string; payment_status: string; email_sent: number }>(
      c.env.DB, "SELECT order_status, payment_status, email_sent FROM orders WHERE id=?", [orderId]);
    return c.json({
      success: true,
      message: "Your order has been submitted for payment review. Payment has not yet been verified.",
      data: {
        orderId, orderReference: order.order_reference ?? orderId,
        orderStatus: current?.order_status ?? "payment_review_pending",
        paymentStatus: current?.payment_status ?? "pending",
        emailSent: current?.email_sent === 1,
        emailMessage: current?.email_sent === 1
          ? "Order confirmation email sent."
          : c.env.RESEND_API_KEY && c.env.EMAIL_FROM
            ? "Your order is confirmed for review. The confirmation email is pending and can be retried."
            : "Your order is confirmed for review. Confirmation email delivery is not configured for the Worker yet.",
      },
    });
  } catch (error) {
    console.error("Worker order confirmation failed:", error);
    return c.json({ success: false, error: "We could not confirm this order right now. Please try again." }, 500);
  }
});

export default service;
