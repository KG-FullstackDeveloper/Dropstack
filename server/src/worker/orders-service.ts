
import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";
import {
  accountAuthMiddleware,
} from "./auth";

const ordersService = new Hono<WorkerEnvironment>();

// Return orders only for stores owned by the authenticated account.
ordersService.get("/", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    const customerId = c.get("customerId");
    const customerEmail = (c.req.query("customer_email") || "").trim().toLowerCase();
    const result = role === "store_owner" && customerId
      ? customerEmail
        ? await c.env.DB.prepare(
            `SELECT o.* FROM orders o
             INNER JOIN stores s ON s.id=o.store_id
             WHERE s.owner_customer_id=? AND LOWER(TRIM(o.customer_email))=?
             ORDER BY o.created_at DESC, o.id DESC LIMIT 250`,
          ).bind(customerId, customerEmail).all<Record<string, unknown>>()
        : await c.env.DB.prepare(
          `SELECT o.* FROM orders o
           INNER JOIN stores s ON s.id=o.store_id
           WHERE s.owner_customer_id=?
           ORDER BY o.created_at DESC, o.id DESC LIMIT 250`,
        ).bind(customerId).all<Record<string, unknown>>()
      : role === "platform_owner" && !customerEmail
        ? await c.env.DB.prepare(
            `SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT 250`,
          ).all<Record<string, unknown>>()
        : null;
    if (!result) return c.json({ success: false, error: "Order access is not available for this account." }, 403);

    if (!result.success) {
      throw new Error(result.error || "Order query failed.");
    }

    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Worker order list failed:", error);
    return c.json({ success: false, error: "Unable to load orders." }, 500);
  }
});

// Merchant order list: only orders from stores owned by this merchant.
ordersService.get("/mine", accountAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");

    if (!customerId) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        401,
      );
    }

    const result = await c.env.DB.prepare(
      `SELECT o.*
       FROM orders o
       INNER JOIN stores s ON s.id = o.store_id
       WHERE s.owner_customer_id = ?
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT 250`,
    )
      .bind(customerId)
      .all<Record<string, unknown>>();

    if (!result.success) {
      throw new Error(result.error || "Merchant order query failed.");
    }

    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Worker merchant order list failed:", error);
    return c.json(
      { success: false, error: "Unable to load your orders." },
      500,
    );
  }
});

// Order details are restricted to stores owned by the authenticated account.
ordersService.get("/:id", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    const customerId = c.get("customerId");

    if (
      role !== "store_owner" ||
      !customerId
    ) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        403,
      );
    }

    const result = await c.env.DB.prepare(
      `SELECT o.*
       FROM orders o
       INNER JOIN stores s ON s.id = o.store_id
       WHERE o.id = ?
         AND s.owner_customer_id = ?
       LIMIT 1`,
    )
      .bind(c.req.param("id"), customerId)
      .first<Record<string, unknown>>();

    if (!result) {
      return c.json({ success: false, error: "Order not found." }, 404);
    }

    return c.json({ success: true, data: result });
  } catch (error) {
    console.error("Worker order detail failed:", error);
    return c.json(
      { success: false, error: "Unable to load order details." },
      500,
    );
  }
});

// Merchant order details.
ordersService.get("/mine/:id", accountAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");

    if (!customerId) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        401,
      );
    }

    const result = await c.env.DB.prepare(
      `SELECT o.*
       FROM orders o
       INNER JOIN stores s ON s.id = o.store_id
       WHERE o.id = ?
         AND s.owner_customer_id = ?
       LIMIT 1`,
    )
      .bind(c.req.param("id"), customerId)
      .first<Record<string, unknown>>();

    if (!result) {
      return c.json({ success: false, error: "Order not found." }, 404);
    }

    return c.json({ success: true, data: result });
  } catch (error) {
    console.error("Worker merchant order detail failed:", error);
    return c.json(
      { success: false, error: "Unable to load order details." },
      500,
    );
  }
});

// Order updates are restricted to stores owned by the authenticated account.
ordersService.patch("/:id", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    const customerId = c.get("customerId");

    if (
      role !== "store_owner" ||
      !customerId
    ) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        403,
      );
    }

    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ success: false, error: "Invalid order payload." }, 400);
    }

    const allowedFields = [
      "order_status",
      "tracking_number",
      "supplier_name",
      "supplier_order_reference",
    ];

    const updates = Object.entries(body).filter(([field]) =>
      allowedFields.includes(field),
    );

    if (updates.length === 0) {
      return c.json(
        { success: false, error: "No order fields to update." },
        400,
      );
    }

    const assignments = updates.map(([field]) => `${field} = ?`);
    const values = updates.map(([, value]) => value);

    values.push(new Date().toISOString(), id);

    const result = await c.env.DB.prepare(
      `UPDATE orders
       SET ${assignments.join(", ")}, updated_at = ?
       WHERE id = ?
         AND store_id IN (
           SELECT id FROM stores WHERE owner_customer_id = ?
         )`,
    )
      .bind(...values, customerId)
      .run();

    if (!result.success) {
      throw new Error(result.error || "Order update failed.");
    }

    if ((result.meta?.changes ?? 0) === 0) {
      return c.json({ success: false, error: "Order not found." }, 404);
    }

    return c.json({
      success: true,
      data: { id, updated: true },
    });
  } catch (error) {
    console.error("Worker order update failed:", error);
    return c.json({ success: false, error: "Unable to update order." }, 500);
  }
});

// Merchant order updates, restricted to their own stores.
ordersService.patch("/mine/:id", accountAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");

    if (!customerId) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        401,
      );
    }

    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ success: false, error: "Invalid order payload." }, 400);
    }

    const allowedFields = [
      "order_status",
      "tracking_number",
    ];

    const updates = Object.entries(body).filter(([field]) =>
      allowedFields.includes(field),
    );

    if (updates.length === 0) {
      return c.json(
        { success: false, error: "No permitted order fields to update." },
        400,
      );
    }

    const assignments = updates.map(([field]) => `${field} = ?`);
    const values = updates.map(([, value]) => value);

    values.push(new Date().toISOString(), id, customerId);

    const result = await c.env.DB.prepare(
      `UPDATE orders
       SET ${assignments.join(", ")}, updated_at = ?
       WHERE id = ?
         AND store_id IN (
           SELECT id FROM stores WHERE owner_customer_id = ?
         )`,
    )
      .bind(...values)
      .run();

    if (!result.success) {
      throw new Error(result.error || "Merchant order update failed.");
    }

    if ((result.meta?.changes ?? 0) === 0) {
      return c.json({ success: false, error: "Order not found." }, 404);
    }

    return c.json({
      success: true,
      data: { id, updated: true },
    });
  } catch (error) {
    console.error("Worker merchant order update failed:", error);
    return c.json(
      { success: false, error: "Unable to update order." },
      500,
    );
  }
});

export default ordersService;
