import { Hono } from "hono";
import type { Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware, workerAuthMiddleware } from "./auth";

const customersService = new Hono<WorkerEnvironment>();

function requirePlatformOwner(
  c: Context<WorkerEnvironment>,
  next: () => Promise<void>,
) {
  const role = String(c.get("adminRole") || "")
    .trim()
    .toLowerCase();

  if (role !== "platform_owner") {
    return c.json(
      {
        success: false,
        error: "Platform owner access required.",
      },
      403,
    );
  }

  return next();
}

/* -------------------------------------------------------------------------- */
/* Merchant: list customers from this merchant's Global store orders          */
/* -------------------------------------------------------------------------- */

customersService.get("/", accountAuthMiddleware, async (c) => {
    try {
      const customerId = c.get("customerId");
      const result = await c.env.DB.prepare(`
        SELECT
          (SELECT latest.customer_email FROM orders latest
           WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
             AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
             AND COALESCE(latest.workspace, 'global')='global'
           ORDER BY latest.created_at DESC LIMIT 1) AS customer_email,
          (SELECT latest.customer_name FROM orders latest
           WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
             AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
             AND COALESCE(latest.workspace, 'global')='global'
           ORDER BY latest.created_at DESC LIMIT 1) AS customer_name,
          (SELECT latest.customer_phone FROM orders latest
           WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
             AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
             AND COALESCE(latest.workspace, 'global')='global'
           ORDER BY latest.created_at DESC LIMIT 1) AS customer_phone,
          (SELECT latest.country FROM orders latest
           WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
             AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
             AND COALESCE(latest.workspace, 'global')='global'
           ORDER BY latest.created_at DESC LIMIT 1) AS country,
          (SELECT latest.currency FROM orders latest
           WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
             AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
             AND COALESCE(latest.workspace, 'global')='global'
           ORDER BY latest.created_at DESC LIMIT 1) AS currency,
          COUNT(*) AS order_count,
          SUM(CASE WHEN LOWER(TRIM(COALESCE(payment_status,'')))='confirmed'
            AND LOWER(TRIM(COALESCE(order_status,''))) NOT IN ('cancelled','refunded')
            AND COALESCE(currency,'')=COALESCE((SELECT latest.currency FROM orders latest
              WHERE LOWER(TRIM(latest.customer_email))=LOWER(TRIM(orders.customer_email))
                AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
                AND COALESCE(latest.workspace,'global')='global'
              ORDER BY latest.created_at DESC LIMIT 1),'')
            THEN COALESCE(total,0) ELSE 0 END) AS total_spend,
          MIN(created_at) AS first_order_at, MAX(created_at) AS last_order_at
        FROM orders
        WHERE store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
          AND COALESCE(workspace,'global')='global'
          AND TRIM(COALESCE(customer_email,''))!=''
        GROUP BY LOWER(TRIM(customer_email))
        ORDER BY MAX(created_at) DESC LIMIT 1000
      `).bind(customerId, customerId, customerId, customerId, customerId, customerId, customerId)
        .all<Record<string, unknown>>();

      if (!result.success) {
        throw new Error("Merchant account query failed.");
      }

      return c.json({
        success: true,
        data: result.results ?? [],
      });
    } catch (error) {
      console.error("Platform customer list failed:", error);

      return c.json(
        {
          success: false,
          error: "Unable to load customers.",
        },
        500,
      );
    }
});

/* -------------------------------------------------------------------------- */
/* Platform owner: alternate list endpoint                                    */
/* -------------------------------------------------------------------------- */

customersService.get(
  "/all",
  workerAuthMiddleware,
  requirePlatformOwner,
  async (c) => {
    try {
      const result = await c.env.DB.prepare(
        `SELECT
           id,
           name,
           email,
           company,
           plan,
           status,
           subscription_expires_at,
           store_limit,
           stores_used,
           created_at,
           updated_at
         FROM platform_customers
         ORDER BY created_at DESC, id DESC
         LIMIT 250`,
      ).all<Record<string, unknown>>();

      if (!result.success) {
        throw new Error("Merchant account query failed.");
      }

      return c.json({
        success: true,
        data: result.results ?? [],
      });
    } catch (error) {
      console.error("Platform customer list failed:", error);

      return c.json(
        {
          success: false,
          error: "Unable to load merchant accounts.",
        },
        500,
      );
    }
});

/* -------------------------------------------------------------------------- */
export default customersService;
