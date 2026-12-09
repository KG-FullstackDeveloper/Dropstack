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

test("customer tokens cannot access merchant store and discount APIs", async () => {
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
});
