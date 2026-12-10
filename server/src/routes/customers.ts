import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { db } from "../database/db";

const customersRoute = new Hono();

customersRoute.use("*", authMiddleware);

/**
 * GET /api/customers
 *
 * Read-only Global Ecommerce customer summaries.
 * Customer records are derived from the Global orders table.
 * Nigeria data is never queried here.
 */
customersRoute.get("/", (c) => {
  try {
    const owner = db
      .prepare("SELECT id FROM platform_customers WHERE LOWER(email) = LOWER(?) LIMIT 1")
      .get((c as any).get("adminEmail")) as { id: string } | undefined;
    if (!owner) return c.json({ success: true, data: [] });

    const customers = db
      .prepare(
        `
        SELECT
          (
            SELECT latest.customer_email
            FROM orders AS latest
            WHERE LOWER(TRIM(latest.customer_email)) =
                  LOWER(TRIM(orders.customer_email))
              AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS customer_email,

          (
            SELECT latest.customer_name
            FROM orders AS latest
            WHERE LOWER(TRIM(latest.customer_email)) =
                  LOWER(TRIM(orders.customer_email))
              AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS customer_name,

          (
            SELECT latest.customer_phone
            FROM orders AS latest
            WHERE LOWER(TRIM(latest.customer_email)) =
                  LOWER(TRIM(orders.customer_email))
              AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS customer_phone,

          (
            SELECT latest.country
            FROM orders AS latest
            WHERE LOWER(TRIM(latest.customer_email)) =
                  LOWER(TRIM(orders.customer_email))
              AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS country,

          (
            SELECT latest.currency
            FROM orders AS latest
            WHERE LOWER(TRIM(latest.customer_email)) =
                  LOWER(TRIM(orders.customer_email))
              AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS currency,

          COUNT(*) AS order_count,

          SUM(
            CASE
              WHEN LOWER(TRIM(COALESCE(payment_status, ''))) = 'confirmed'
                AND LOWER(TRIM(COALESCE(order_status, ''))) NOT IN ('cancelled', 'refunded')
                AND COALESCE(currency, '') = COALESCE((
                  SELECT latest.currency
                  FROM orders AS latest
                  WHERE LOWER(TRIM(latest.customer_email)) =
                        LOWER(TRIM(orders.customer_email))
                    AND latest.store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
                  ORDER BY latest.created_at DESC
                  LIMIT 1
                ), '')
              THEN COALESCE(total, 0)
              ELSE 0
            END
          ) AS total_spend,

          MIN(created_at) AS first_order_at,
          MAX(created_at) AS last_order_at

        FROM orders

        WHERE store_id IN (SELECT id FROM stores WHERE owner_customer_id = ?)
          AND TRIM(COALESCE(customer_email, '')) != ''

        GROUP BY LOWER(TRIM(customer_email))

        ORDER BY MAX(created_at) DESC
        `,
      )
      .all(owner.id, owner.id, owner.id, owner.id, owner.id, owner.id, owner.id);

    return c.json({
      success: true,
      data: customers,
    });
  } catch (error) {
    console.error("Failed to load customers:", error);

    return c.json(
      {
        success: false,
        error: "Failed to load customers.",
      },
      500,
    );
  }
});

export default customersRoute;
