import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";

const analyticsService = new Hono<WorkerEnvironment>();

type OrderLine = {
  order_id: string;
  created_at: string | null;
  subtotal: number | null;
  payment_status: string | null;
  order_status: string | null;
  quantity: number | null;
  selling_price: number | null;
  supplier_cost: number | null;
  shipping_cost: number | null;
  other_cost: number | null;
};

function isCountableOrder(row: OrderLine): boolean {
  return ["confirmed", "paid", "succeeded"].includes(String(row.payment_status || "").toLowerCase())
    && !["cancelled", "canceled", "refunded"].includes(String(row.order_status || "").toLowerCase());
}

async function loadMerchantAnalytics(db: WorkerEnvironment["Bindings"]["DB"], customerId: string) {
  const result = await db.prepare(
    `SELECT o.id AS order_id, o.created_at, o.subtotal, o.payment_status, o.order_status,
            oi.quantity, oi.selling_price, oi.supplier_cost, oi.shipping_cost, oi.other_cost
     FROM orders o
     INNER JOIN stores s ON s.id = o.store_id
     LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE s.owner_customer_id = ?
     ORDER BY o.created_at ASC`,
  ).bind(customerId).all<OrderLine>();
  if (!result.success) throw new Error(result.error || "Merchant analytics query failed.");

  const orders = new Map<string, { timestamp: string; revenue: number; cost: number; units: number; paid: boolean }>();
  for (const row of result.results ?? []) {
    const timestamp = row.created_at || new Date().toISOString();
    const current = orders.get(row.order_id) || {
      timestamp,
      revenue: 0,
      cost: 0,
      units: 0,
      paid: isCountableOrder(row),
    };
    if (row.quantity !== null && row.quantity !== undefined) {
      const quantity = Math.max(0, Number(row.quantity) || 0);
      current.revenue += (Number(row.selling_price) || 0) * quantity;
      current.cost += ((Number(row.supplier_cost) || 0) + (Number(row.shipping_cost) || 0) + (Number(row.other_cost) || 0)) * quantity;
      current.units += quantity;
    } else if (current.revenue === 0) {
      current.revenue = Number(row.subtotal) || 0;
    }
    orders.set(row.order_id, current);
  }

  const paidOrders = [...orders.values()].filter((order) => order.paid);
  const now = Date.now();
  const start = now - 30 * 24 * 60 * 60 * 1000;
  const buckets = new Map<string, { timestamp: string; revenue: number; cost: number; profit: number; loss: number; orders: number; units: number }>();
  let revenue = 0;
  let cost = 0;
  let loss = 0;
  let units = 0;
  let orderCount = 0;

  for (const order of paidOrders) {
    const time = new Date(order.timestamp).getTime();
    if (!Number.isFinite(time) || time < start || time > now) continue;
    const day = new Date(time);
    day.setUTCHours(0, 0, 0, 0);
    const key = day.toISOString();
    const profit = order.revenue - order.cost;
    const bucket = buckets.get(key) || { timestamp: key, revenue: 0, cost: 0, profit: 0, loss: 0, orders: 0, units: 0 };
    bucket.revenue += order.revenue;
    bucket.cost += order.cost;
    bucket.profit += profit;
    bucket.loss += Math.max(0, -profit);
    bucket.orders += 1;
    bucket.units += order.units;
    buckets.set(key, bucket);
    revenue += order.revenue;
    cost += order.cost;
    loss += Math.max(0, -profit);
    units += order.units;
    orderCount += 1;
  }

  const [products, visitors, visitorLocations] = await Promise.all([
    db.prepare(
      `SELECT COUNT(DISTINCT p.id) AS count FROM products p
       WHERE EXISTS (SELECT 1 FROM stores s WHERE s.owner_customer_id=? AND
         (s.id=p.store_id OR EXISTS (SELECT 1 FROM store_products sp WHERE sp.store_id=s.id AND sp.product_id=p.id)))`,
    ).bind(customerId).first<{ count: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS count FROM visitors v
       INNER JOIN stores s ON s.id=v.store_id WHERE s.owner_customer_id=? AND v.created_at >= ?`,
    ).bind(customerId, new Date(start).toISOString()).first<{ count: number }>(),
    db.prepare(
      `SELECT country, city, region, latitude, longitude, SUM(visitors) AS visitors,
              MAX(last_seen_at) AS lastSeenAt
       FROM visitor_locations WHERE store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
       GROUP BY country, city, region ORDER BY SUM(visitors) DESC LIMIT 100`,
    ).bind(customerId).all<Record<string, unknown>>(),
  ]);

  return {
    summary: {
      revenue, cost, profit: revenue - cost, loss, orders: orderCount, units,
      visitors: Number(visitors?.count ?? 0),
    },
    series: [...buckets.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    visitorLocations: visitorLocations.results ?? [],
    products: Number(products?.count ?? 0),
  };
}

analyticsService.get("/", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    if (role === "store_owner") {
      const customerId = c.get("customerId");
      if (!customerId) return c.json({ success: false, error: "Merchant authentication is required." }, 401);
      const data = await loadMerchantAnalytics(c.env.DB, customerId);
      return c.json({ success: true, data });
    }
    if (role !== "platform_owner") return c.json({ success: false, error: "Analytics access is not available for this account." }, 403);

    const [products, orders, customers] = await Promise.all([
      c.env.DB.prepare("SELECT COUNT(*) AS count FROM products").first<{ count: number }>(),
      c.env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>(),
      c.env.DB.prepare("SELECT COUNT(*) AS count FROM customers").first<{ count: number }>(),
    ]);
    return c.json({ success: true, data: { products: Number(products?.count ?? 0), orders: Number(orders?.count ?? 0), customers: Number(customers?.count ?? 0) } });
  } catch (error) {
    console.error("Worker analytics query failed:", error);
    return c.json({ success: false, error: "Unable to load analytics." }, 500);
  }
});

export { loadMerchantAnalytics };
export default analyticsService;
