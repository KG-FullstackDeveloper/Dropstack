import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { D1Database, D1PreparedStatement, D1Result } from "../src/worker/types";

class Statement implements D1PreparedStatement {
  private values: unknown[] = [];
  constructor(private readonly db: Database.Database, private readonly sql: string) {}
  bind(...values: unknown[]) { this.values = values; return this; }
  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.values as never[]) as Record<string, unknown> | undefined;
    return row ? (column ? row[column] : row) as T : null;
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return { success: true, results: this.db.prepare(this.sql).all(...this.values as never[]) as T[] };
  }
  async run<T = unknown>(): Promise<D1Result<T>> {
    const result = this.db.prepare(this.sql).run(...this.values as never[]);
    return { success: true, meta: { changes: result.changes } };
  }
  runSync<T = unknown>(): D1Result<T> {
    const result = this.db.prepare(this.sql).run(...this.values as never[]);
    return { success: true, meta: { changes: result.changes } };
  }
}

class SQLiteD1 implements D1Database {
  constructor(private readonly db: Database.Database) {}
  prepare(sql: string) { return new Statement(this.db, sql); }
  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.db.transaction(() => statements.map((statement) => {
      assert.ok(statement instanceof Statement);
      return statement.runSync<T>();
    }))();
  }
}

const sqlite = new Database(":memory:");
const d1 = new SQLiteD1(sqlite);
const secret = "worker-checkout-test-secret-with-more-than-32-characters";
const { default: app } = await import("../src/worker/index.ts");

async function request(path: string, body?: unknown) {
  return app.fetch(new Request(`https://worker.test${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { DB: d1, JWT_SECRET: secret, CLIENT_URL: "https://store.test", ENVIRONMENT: "test" }, {} as ExecutionContext);
}

test("Worker checkout prices from D1, reserves stock, confirms, and keeps costs private", async () => {
  assert.equal((await request("/api/health")).status, 200);
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO platform_customers (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)`)
    .run("merchant_a", "Merchant A", "a@example.test", now, now);
  sqlite.prepare(`INSERT INTO stores (id,name,slug,status,owner_customer_id,shipping_fee,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).run("store_a", "A Store", "a-store", "Active", "merchant_a", 25, now, now);
  sqlite.prepare(`INSERT INTO products (id,name,slug,price,currency,supplier_cost,stock,active,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run("product_a", "Test Item", "test-item", 20, "USD", 7, 4, 1, now, now);
  sqlite.prepare("INSERT INTO store_products (store_id,product_id,price_override,created_at) VALUES (?,?,?,?)")
    .run("store_a", "product_a", null, now);

  const shippingResponse = await request("/api/checkout/shipping?workspace=global&store_id=store_a&country=US&currency=USD");
  assert.equal(shippingResponse.status, 200);
  const shipping = await shippingResponse.json() as { data: { options: Array<{ id: string; price: number }> } };
  assert.ok(shipping.data.options.length > 0);

  const checkoutResponse = await request("/api/checkout", {
    customer_name: "Customer", customer_email: "customer@example.test", customer_phone: "",
    shipping_address: "1 Main Street", city: "Sample City", state: "CA", postal_code: "90000",
    country: "US", currency: "USD", workspace: "global", store_id: "store_a",
    shipping_method_id: shipping.data.options[0].id, shipping_policy_accepted: true,
    subtotal: 1, shipping_fee: 999, items: [{ product_id: "product_a", quantity: 2 }],
  });
  assert.equal(checkoutResponse.status, 201);
  const created = await checkoutResponse.json() as { data: Record<string, unknown> };
  const order = created.data;
  assert.equal(order.subtotal, 40);
  assert.equal(order.shippingFee, 0);
  assert.equal(order.total, 40);
  assert.equal(sqlite.prepare("SELECT stock FROM products WHERE id='product_a'").get().stock, 2);
  const publicItems = order.items as Array<Record<string, unknown>>;
  assert.equal(publicItems[0].supplier_cost, undefined);
  assert.equal(publicItems[0].profit, undefined);

  const confirmation = await request("/api/order-confirmation", { orderId: order.orderId, confirmationToken: order.confirmationToken });
  assert.equal(confirmation.status, 200);
  const confirmed = await confirmation.json() as { data: { orderStatus: string; paymentStatus: string } };
  assert.equal(confirmed.data.orderStatus, "payment_review_pending");
  assert.equal(confirmed.data.paymentStatus, "pending");
  const tracking = await request("/api/tracking/lookup", { orderId: order.orderReference, email: "customer@example.test" });
  assert.equal(tracking.status, 200);
});
