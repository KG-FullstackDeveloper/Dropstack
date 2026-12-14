import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from "../src/worker/types";

class SQLiteD1Statement implements D1PreparedStatement {
  private values: unknown[] = [];

  constructor(
    private readonly database: Database.Database,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }

  async first<T = Record<string, unknown>>(
    columnName?: string,
  ): Promise<T | null> {
    const row = this.database
      .prepare(this.sql)
      .get(...(this.values as never[])) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return (columnName ? row[columnName] : row) as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const results = this.database
      .prepare(this.sql)
      .all(...(this.values as never[])) as T[];
    return { success: true, results };
  }

  async run<T = unknown>(): Promise<D1Result<T>> {
    return this.runSync<T>();
  }

  runSync<T = unknown>(): D1Result<T> {
    const result = this.database
      .prepare(this.sql)
      .run(...(this.values as never[]));
    return {
      success: true,
      meta: {
        changes: result.changes,
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }
}

class SQLiteD1 implements D1Database {
  constructor(private readonly database: Database.Database) {}

  prepare(query: string): D1PreparedStatement {
    return new SQLiteD1Statement(this.database, query);
  }

  async batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    const transaction = this.database.transaction(() =>
      statements.map((statement) => {
        assert.ok(statement instanceof SQLiteD1Statement);
        return statement.runSync<T>();
      }),
    );
    return transaction();
  }
}

const sqlite = new Database(":memory:");
const d1 = new SQLiteD1(sqlite);
const secret = "merchant-dashboard-test-secret-with-at-least-32-characters";
const { default: workerApp } = await import("../src/worker/index.ts");

async function request(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
) {
  const headers = new Headers();
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  return workerApp.fetch(
    new Request(`http://localhost${path}`, {
      method: options.method ?? "GET",
      headers,
      body:
        options.body === undefined
          ? undefined
          : JSON.stringify(options.body),
    }),
    {
      DB: d1,
      CLIENT_URL: "http://localhost:5173",
      ENVIRONMENT: "test",
      JWT_SECRET: secret,
    },
    {} as ExecutionContext,
  );
}

test("merchant auth, store access, content, and discounts are owner-scoped", async () => {
  const health = await request("/api/health");
  assert.equal(health.status, 200);

  const password = "merchant-test-password-123";
  const legacyPasswordHash = await bcrypt.hash(password, 4);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO admin_users
       (id, email, password_hash, name, role, two_factor_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'store_owner', 0, ?, ?)`,
    )
    .run(
      "admin_legacy_owner",
      "legacy-owner@example.test",
      legacyPasswordHash,
      "Legacy Owner",
      now,
      now,
    );
  sqlite
    .prepare(
      `INSERT INTO platform_customers
       (id, name, email, password_hash, plan, role, status, store_limit,
        stores_used, current_workspace_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'starter', 'customer', 'active', 1, 0,
               'dropship_meo', ?, ?)`,
    )
    .run(
      "customer_legacy_owner",
      "Legacy Owner",
      "legacy-owner@example.test",
      legacyPasswordHash,
      now,
      now,
    );
  sqlite
    .prepare(
      `INSERT INTO account_workspaces
       (id, owner_customer_id, workspace_type, display_name, status, created_at, updated_at)
       VALUES (?, ?, 'dropship_meo', 'Legacy Store Workspace', 'active', ?, ?)`
    )
    .run("workspace_legacy_owner", "customer_legacy_owner", now, now);
  sqlite
    .prepare(
      `INSERT INTO stores
       (id, name, slug, status, created_at, updated_at, owner_customer_id)
       VALUES (?, ?, ?, 'Active', ?, ?, ?)`,
    )
    .run(
      "legacy_store",
      "Legacy Store",
      "legacy-store",
      now,
      now,
      "customer_legacy_owner",
    );

  const legacyLogin = await request("/api/auth/login", {
    method: "POST",
    body: { email: "legacy-owner@example.test", password },
  });
  assert.equal(legacyLogin.status, 200);
  const legacyLoginBody = (await legacyLogin.json()) as {
    data: { token: string; admin: { id: string; role: string } };
  };
  assert.equal(legacyLoginBody.data.admin.role, "store_owner");
  assert.notEqual(legacyLoginBody.data.admin.id, "customer_legacy_owner");

  sqlite
    .prepare(
      `INSERT INTO admin_users
       (id, email, password_hash, name, role, two_factor_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'store_owner', 0, ?, ?)`
    )
    .run(
      "admin_without_workspace",
      "no-workspace@example.test",
      legacyPasswordHash,
      "Unlinked Merchant",
      now,
      now,
    );
  sqlite
    .prepare(
      `INSERT INTO platform_customers
       (id, name, email, password_hash, plan, role, status, store_limit,
        stores_used, current_workspace_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'starter', 'customer', 'active', 1, 0,
               'dropship_meo', ?, ?)`
    )
    .run(
      "customer_without_workspace",
      "Unlinked Merchant",
      "no-workspace@example.test",
      legacyPasswordHash,
      now,
      now,
    );
  const unlinkedLogin = await request("/api/auth/login", {
    method: "POST",
    body: { email: "no-workspace@example.test", password },
  });
  assert.equal(unlinkedLogin.status, 403);
  const unlinkedBody = (await unlinkedLogin.json()) as {
    data?: { token?: string };
  };
  assert.equal(unlinkedBody.data?.token, undefined);

  const publicStore = await request("/api/stores/public/legacy-store");
  assert.equal(publicStore.status, 200);
  const publicStoreData = (await publicStore.json()) as {
    data: Record<string, unknown>;
  };
  assert.equal(publicStoreData.data.shipping_fee, 0);
  assert.equal("owner_customer_id" in publicStoreData.data, false);

  const legacyStores = await request("/api/stores", {
    token: legacyLoginBody.data.token,
  });
  assert.equal(legacyStores.status, 200);
  const legacyStoresBody = (await legacyStores.json()) as {
    data: Array<{ id: string }>;
  };
  assert.deepEqual(
    legacyStoresBody.data.map((store) => store.id),
    ["legacy_store"],
  );

  const legacyMe = await request("/api/auth/me", {
    token: legacyLoginBody.data.token,
  });
  assert.equal(legacyMe.status, 200);
  assert.equal(
    (await legacyMe.json() as { data: { role: string } }).data.role,
    "store_owner",
  );

  const signup = await request("/api/auth/signup", {
    method: "POST",
    body: {
      name: "Merchant One",
      email: "merchant-one@example.test",
      password,
    },
  });
  assert.equal(signup.status, 201);
  const signupBody = (await signup.json()) as {
    data: { token: string; admin: { id: string; role: string } };
  };
  assert.equal(signupBody.data.admin.role, "store_owner");

  const duplicateSignup = await request("/api/auth/signup", {
    method: "POST",
    body: {
      name: "Someone Else",
      email: "merchant-one@example.test",
      password: "a-different-password",
    },
  });
  assert.equal(duplicateSignup.status, 409);

  const merchantLogin = await request("/api/auth/login", {
    method: "POST",
    body: { email: "merchant-one@example.test", password },
  });
  assert.equal(merchantLogin.status, 200);
  const loginBody = (await merchantLogin.json()) as {
    data: { token: string; admin: { id: string } };
  };
  const token = loginBody.data.token;

  const me = await request("/api/auth/me", { token });
  assert.equal(me.status, 200);
  assert.equal((await me.json() as { data: { id: string } }).data.id, loginBody.data.admin.id);

  const storesResponse = await request("/api/stores", { token });
  assert.equal(storesResponse.status, 200);
  const storesBody = (await storesResponse.json()) as {
    data: Array<{ id: string; name: string }>;
  };
  assert.equal(storesBody.data.length, 1);
  const store = storesBody.data[0];
  assert.ok(store?.id);

  const ownerLink = sqlite
    .prepare(
      `SELECT pc.id AS customer_id, au.id AS admin_id
       FROM platform_customers pc
       JOIN admin_users au ON LOWER(au.email) = LOWER(pc.email)
       WHERE au.email = ?`,
    )
    .get("merchant-one@example.test") as
    | { customer_id: string; admin_id: string }
    | undefined;
  assert.ok(ownerLink);
  assert.notEqual(ownerLink.customer_id, ownerLink.admin_id);
  assert.equal(
    sqlite
      .prepare("SELECT owner_customer_id FROM stores WHERE id = ?")
      .get(store.id)?.owner_customer_id,
    ownerLink.customer_id,
  );

  const orderCreatedAt = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO orders
       (id, store_id, customer_name, customer_email, shipping_address, country,
        currency, subtotal, total, payment_status, order_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "merchant_order_one",
      store.id,
      "Order Customer",
      "order-customer@example.test",
      "1 Test Street",
      "US",
      "USD",
      100,
      100,
      "paid",
      "confirmed",
      orderCreatedAt,
      orderCreatedAt,
    );
  sqlite
    .prepare(
      `INSERT INTO order_items
       (id, order_id, product_name, quantity, selling_price, supplier_cost,
        shipping_cost, other_cost, total, profit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "merchant_order_item_one",
      "merchant_order_one",
      "Test product",
      2,
      50,
      20,
      5,
      0,
      100,
      50,
    );

  const merchantOrders = await request("/api/orders", { token });
  assert.equal(merchantOrders.status, 200);
  assert.deepEqual(
    (await merchantOrders.json() as { data: Array<{ id: string }> }).data.map(
      (order) => order.id,
    ),
    ["merchant_order_one"],
  );

  const merchantOrder = await request("/api/orders/merchant_order_one", {
    token,
  });
  assert.equal(merchantOrder.status, 200);
  assert.equal(
    (await merchantOrder.json() as { data: { id: string } }).data.id,
    "merchant_order_one",
  );

  const merchantCustomers = await request("/api/customers", { token });
  assert.equal(merchantCustomers.status, 200);
  const customerRows = (await merchantCustomers.json()) as {
    data: Array<{ customer_email: string }>;
  };
  assert.deepEqual(customerRows.data.map((row) => row.customer_email), ["order-customer@example.test"]);

  const analytics = await request("/api/analytics", { token });
  assert.equal(analytics.status, 200);
  const analyticsData = (await analytics.json()) as {
    data: { summary: { orders: number; revenue: number } };
  };
  assert.equal(analyticsData.data.summary.orders, 1);
  assert.equal(analyticsData.data.summary.revenue, 100);

  const businessHealth = await request("/api/business-health", { token });
  assert.equal(businessHealth.status, 200);
  assert.equal(
    (await businessHealth.json() as {
      data: { currentPeriod: { orders: number } };
    }).data.currentPeriod.orders,
    1,
  );

  const updateMerchantOrder = await request(
    "/api/orders/merchant_order_one",
    {
      method: "PATCH",
      token,
      body: {
        order_status: "supplier_ordered",
        tracking_number: "TRACK-123",
        supplier_name: "Test Supplier",
        supplier_order_reference: "SUP-123",
        payment_status: "refunded",
      },
    },
  );
  assert.equal(updateMerchantOrder.status, 200);
  const updatedMerchantOrder = sqlite
    .prepare(
      `SELECT order_status, tracking_number, supplier_name,
              supplier_order_reference, payment_status
       FROM orders WHERE id = ?`,
    )
    .get("merchant_order_one") as {
    order_status: string;
    tracking_number: string;
    supplier_name: string;
    supplier_order_reference: string;
    payment_status: string;
  };
  assert.equal(updatedMerchantOrder.order_status, "supplier_ordered");
  assert.equal(updatedMerchantOrder.tracking_number, "TRACK-123");
  assert.equal(updatedMerchantOrder.supplier_name, "Test Supplier");
  assert.equal(updatedMerchantOrder.supplier_order_reference, "SUP-123");
  assert.equal(updatedMerchantOrder.payment_status, "paid");

  const configResponse = await request("/api/store/mine", { token });
  assert.equal(configResponse.status, 200);
  const configBody = (await configResponse.json()) as {
    data: { id: string; name: string; description: string };
  };
  const contentUpdate = await request("/api/store/mine", {
    method: "PUT",
    token,
    body: {
      ...configBody.data,
      name: "Merchant One Updated",
      description: "Updated storefront content",
      logoUrl: "https://example.test/logo.png",
    },
  });
  assert.equal(contentUpdate.status, 200);
  assert.equal(
    (await contentUpdate.json() as { data: { name: string } }).data.name,
    "Merchant One Updated",
  );

  const createDiscount = await request("/api/discounts", {
    method: "POST",
    token,
    body: {
      storeId: store.id,
      name: "First Order",
      code: "first10",
      type: "order_amount",
      value: 10,
      active: true,
    },
  });
  assert.equal(createDiscount.status, 201);
  const createdDiscount = (await createDiscount.json()) as {
    data: { id: string; name: string; code: string };
  };
  assert.equal(createdDiscount.data.name, "First Order");
  assert.equal(createdDiscount.data.code, "FIRST10");

  const listDiscounts = await request(
    `/api/discounts?store_id=${encodeURIComponent(store.id)}`,
    { token },
  );
  assert.equal(listDiscounts.status, 200);
  assert.equal(
    (await listDiscounts.json() as { data: unknown[] }).data.length,
    1,
  );

  const validateDiscount = await request("/api/discounts/validate", {
    method: "POST",
    body: {
      storeId: store.id,
      code: "FIRST10",
      subtotal: 30,
      items: [],
    },
  });
  assert.equal(validateDiscount.status, 200);
  assert.equal(
    (await validateDiscount.json() as {
      data: { discountAmount: number };
    }).data.discountAmount,
    10,
  );

  const updateDiscount = await request(
    `/api/discounts/${encodeURIComponent(createdDiscount.data.id)}`,
    {
      method: "PUT",
      token,
      body: {
        storeId: store.id,
        name: "Updated Discount",
        code: "FIRST15",
        type: "order_amount",
        value: 15,
        active: false,
      },
    },
  );
  assert.equal(updateDiscount.status, 200);
  assert.equal(
    (await updateDiscount.json() as {
      data: { code: string; active: boolean };
    }).data.code,
    "FIRST15",
  );

  const otherSignup = await request("/api/auth/signup", {
    method: "POST",
    body: {
      name: "Merchant Two",
      email: "merchant-two@example.test",
      password,
    },
  });
  assert.equal(otherSignup.status, 201);
  const otherToken = (
    (await otherSignup.json()) as { data: { token: string } }
  ).data.token;
  const otherStoresResponse = await request("/api/stores", {
    token: otherToken,
  });
  assert.equal(otherStoresResponse.status, 200);
  const otherStores = (await otherStoresResponse.json()) as {
    data: Array<{ id: string }>;
  };
  assert.equal(otherStores.data.length, 1);
  assert.notEqual(otherStores.data[0]?.id, store.id);
  const otherStoreId = otherStores.data[0]?.id;
  assert.ok(otherStoreId);

  sqlite
    .prepare(
      `INSERT INTO orders
       (id, store_id, customer_name, customer_email, shipping_address,
        country, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "merchant_two_order",
      otherStoreId,
      "Other Customer",
      "other-customer@example.test",
      "2 Test Street",
      "US",
      orderCreatedAt,
      orderCreatedAt,
    );

  const otherMerchantOrder = await request("/api/orders/merchant_two_order", {
    token: otherToken,
  });
  assert.equal(otherMerchantOrder.status, 200);
  const otherMerchantCustomers = await request("/api/customers", { token: otherToken });
  assert.equal(otherMerchantCustomers.status, 200);
  assert.deepEqual(
    ((await otherMerchantCustomers.json()) as { data: Array<{ customer_email: string }> }).data.map((row) => row.customer_email),
    ["other-customer@example.test"],
  );
  const foreignMerchantOrder = await request(
    "/api/orders/merchant_two_order",
    { token },
  );
  assert.equal(foreignMerchantOrder.status, 404);
  const foreignOrderUpdate = await request(
    "/api/orders/merchant_two_order",
    {
      method: "PATCH",
      token,
      body: { order_status: "cancelled" },
    },
  );
  assert.equal(foreignOrderUpdate.status, 404);

  const otherConfigResponse = await request("/api/store/mine", {
    token: otherToken,
  });
  assert.equal(otherConfigResponse.status, 200);
  assert.notEqual(
    (await otherConfigResponse.json() as { data: { id: string } }).data.id,
    store.id,
  );

  const foreignDiscountList = await request(
    `/api/discounts?store_id=${encodeURIComponent(store.id)}`,
    { token: otherToken },
  );
  assert.equal(foreignDiscountList.status, 404);
  const foreignDiscountUpdate = await request(
    `/api/discounts/${encodeURIComponent(createdDiscount.data.id)}`,
    {
      method: "PUT",
      token: otherToken,
      body: {
        storeId: store.id,
        name: "Hijacked Discount",
        code: "HIJACK",
        type: "order_amount",
        value: 1,
      },
    },
  );
  assert.equal(foreignDiscountUpdate.status, 404);
  const foreignStoreRead = await request(`/api/stores/${store.id}`, {
    token: otherToken,
  });
  assert.equal(foreignStoreRead.status, 403);

  const deleteDiscount = await request(
    `/api/discounts/${encodeURIComponent(createdDiscount.data.id)}?store_id=${encodeURIComponent(store.id)}`,
    { method: "DELETE", token },
  );
  assert.equal(deleteDiscount.status, 200);
  assert.equal(
    (await deleteDiscount.json() as {
      data: { deleted: boolean };
    }).data.deleted,
    true,
  );

  const discountColumns = sqlite
    .prepare("PRAGMA table_info(store_discounts)")
    .all() as Array<{ name: string }>;
  assert.ok(discountColumns.some((column) => column.name === "name"));
});

test("customer tokens cannot access merchant dashboard APIs", async () => {
  const customerId = "customer-shopper-token";
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO platform_customers
       (id, name, email, password_hash, plan, role, status, store_limit,
        stores_used, current_workspace_type, created_at, updated_at)
       VALUES (?, ?, ?, 'unused', 'starter', 'customer', 'active', 1, 0,
               'dropship_meo', ?, ?)`,
    )
    .run(customerId, "Shopper", "shopper@example.test", now, now);
  const { createWorkerToken } = await import("../src/worker/auth.ts");
  const token = await createWorkerToken(
    {
      id: customerId,
      sub: customerId,
      email: "shopper@example.test",
      role: "customer",
    },
    secret,
  );

  const storesResponse = await request("/api/stores", { token });
  assert.equal(storesResponse.status, 403);
  const discountsResponse = await request("/api/discounts?store_id=legacy_store", {
    token,
  });
  assert.equal(discountsResponse.status, 403);

  for (const path of [
    "/api/analytics",
    "/api/business-health",
    "/api/orders",
    "/api/orders/mine",
    "/api/products/all",
    "/api/products/admin/mine",
    "/api/inventory",
    "/api/inventory/mine",
    "/api/settings/dashboard",
  ]) {
    const response = await request(path, { token });
    assert.equal(response.status, 403, `customer token was accepted by ${path}`);
  }
});

test("shopper authentication routes are gone and platform customer records are not promoted", async () => {
  const now = new Date().toISOString();
  sqlite.prepare(
    `INSERT INTO platform_customers
     (id, name, email, plan, status, store_limit, stores_used, role, created_at, updated_at)
     VALUES (?, ?, ?, 'starter', 'active', 1, 0, 'customer', ?, ?)`,
  ).run("preserved_platform_record", "Existing Business", "preserved-account@example.test", now, now);

  for (const path of ["/api/auth/customer/register", "/api/auth/customer/login"]) {
    const response = await request(path, {
      method: "POST",
      body: { name: "Shopper", email: "shopper@example.test", password: "password-123" },
    });
    assert.equal(response.status, 404);
  }

  const signup = await request("/api/auth/signup", {
    method: "POST",
    body: { name: "Existing Business", email: "preserved-account@example.test", password: "merchant-password-123" },
  });
  assert.equal(signup.status, 409);
  assert.equal(
    sqlite.prepare("SELECT id FROM platform_customers WHERE id = ?").get("preserved_platform_record")?.id,
    "preserved_platform_record",
  );
  assert.equal(
    sqlite.prepare("SELECT id FROM admin_users WHERE LOWER(email) = LOWER(?)").get("preserved-account@example.test"),
    undefined,
  );
});
