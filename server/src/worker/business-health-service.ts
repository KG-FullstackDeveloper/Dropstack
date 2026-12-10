import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";
import { loadMerchantAnalytics } from "./analytics-service";

const businessHealthService = new Hono<WorkerEnvironment>();

businessHealthService.get("/", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    if (
      role !== "store_owner" ||
      !c.get("customerId")
    ) {
      return c.json({ success: false, error: "Business health is available to a signed-in business owner." }, 403);
    }

    const customerId = c.get("customerId")!;
    const analytics = await loadMerchantAnalytics(c.env.DB, customerId);
    const now = Date.now();
    const currentStart = now - 30 * 24 * 60 * 60 * 1000;
    const previousStart = currentStart - 30 * 24 * 60 * 60 * 1000;

    const rows = await c.env.DB.prepare(
      `SELECT o.id, o.created_at, o.subtotal, o.payment_status, o.order_status,
              oi.quantity, oi.selling_price, oi.supplier_cost, oi.shipping_cost, oi.other_cost
       FROM orders o INNER JOIN stores s ON s.id=o.store_id
       LEFT JOIN order_items oi ON oi.order_id=o.id
       WHERE s.owner_customer_id=? ORDER BY o.created_at ASC`,
    ).bind(customerId).all<Record<string, unknown>>();
    if (!rows.success) throw new Error(rows.error || "Business health order query failed.");

    const grouped = new Map<string, { time: number; revenue: number; cost: number; units: number; status: string; payment: string }>();
    for (const row of rows.results ?? []) {
      const id = String(row.id);
      const entry = grouped.get(id) || {
        time: new Date(String(row.created_at || "")).getTime(),
        revenue: 0, cost: 0, units: 0,
        status: String(row.order_status || "").toLowerCase(),
        payment: String(row.payment_status || "").toLowerCase(),
      };
      if (row.quantity !== null && row.quantity !== undefined) {
        const q = Math.max(0, Number(row.quantity) || 0);
        entry.revenue += (Number(row.selling_price) || 0) * q;
        entry.cost += ((Number(row.supplier_cost) || 0) + (Number(row.shipping_cost) || 0) + (Number(row.other_cost) || 0)) * q;
        entry.units += q;
      } else if (!entry.revenue) entry.revenue = Number(row.subtotal) || 0;
      grouped.set(id, entry);
    }

    const valid = [...grouped.values()].filter((o) => ["confirmed", "paid", "succeeded"].includes(o.payment) && !["cancelled", "canceled", "refunded"].includes(o.status));
    const calc = (list: typeof valid) => {
      const revenue = list.reduce((n, o) => n + o.revenue, 0);
      const cost = list.reduce((n, o) => n + o.cost, 0);
      const profit = revenue - cost;
      return { revenue, cost, profit, margin: revenue > 0 ? profit / revenue * 100 : 0, orders: list.length, units: list.reduce((n, o) => n + o.units, 0) };
    };
    const current = calc(valid.filter((o) => o.time >= currentStart && o.time <= now));
    const previous = calc(valid.filter((o) => o.time >= previousStart && o.time < currentStart));
    const trend = (a: number, b: number): "up" | "down" | "stable" => b === 0 ? (a > 0 ? "up" : a < 0 ? "down" : "stable") : ((a - b) / Math.abs(b) > 0.02 ? "up" : (a - b) / Math.abs(b) < -0.02 ? "down" : "stable");
    const change = (a: number, b: number) => b === 0 ? (a === 0 ? 0 : 100) : (a - b) / Math.abs(b) * 100;

    const products = await c.env.DB.prepare(
      `SELECT p.price, p.supplier_cost, p.shipping_cost, p.other_cost FROM products p
       WHERE EXISTS (SELECT 1 FROM stores s WHERE s.owner_customer_id=? AND
         (s.id=p.store_id OR EXISTS (SELECT 1 FROM store_products sp WHERE sp.store_id=s.id AND sp.product_id=p.id)))`,
    ).bind(customerId).all<{ price: number; supplier_cost: number; shipping_cost: number; other_cost: number }>();

    let healthy = 0, acceptable = 0, lowMargin = 0, loss = 0;
    for (const p of products.results ?? []) {
      const price = Number(p.price) || 0;
      const cost = (Number(p.supplier_cost) || 0) + (Number(p.shipping_cost) || 0) + (Number(p.other_cost) || 0);
      const margin = price > 0 ? (price - cost) / price * 100 : -100;
      if (margin >= 30) healthy++;
      else if (margin >= 15) acceptable++;
      else if (margin >= 0) lowMargin++;
      else loss++;
    }

    const chart = analytics.series.map((point) => ({
      timestamp: point.timestamp,
      revenue: point.revenue,
      cost: point.cost,
      profit: point.profit,
      loss: point.loss,
      margin: point.revenue > 0 ? point.profit / point.revenue * 100 : 0,
      orders: point.orders,
      units: point.units,
    }));
    return c.json({ success: true, data: {
      currentPeriod: current, previousPeriod: previous,
      revenueTrend: trend(current.revenue, previous.revenue),
      profitTrend: trend(current.profit, previous.profit),
      businessStatus: current.profit > 0 ? "profitable" : current.profit < 0 ? "loss" : "break_even",
      revenueChangePercent: change(current.revenue, previous.revenue),
      profitChangePercent: change(current.profit, previous.profit),
      healthyProducts: healthy, acceptableProducts: acceptable,
      lowMarginProducts: lowMargin, lossProducts: loss, chart,
    }});
  } catch (error) {
    console.error("Worker business health query failed:", error);
    return c.json({ success: false, error: "Unable to load business health." }, 500);
  }
});

export default businessHealthService;
