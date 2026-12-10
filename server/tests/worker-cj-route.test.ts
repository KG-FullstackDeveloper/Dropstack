import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  WorkerEnvironment,
} from "../src/worker/types";
import routes from "../src/worker/routes";
import { createWorkerToken } from "../src/worker/auth";

const secret = "worker-cj-route-test-secret-with-at-least-32-characters";

class Statement implements D1PreparedStatement {
  private values: unknown[] = [];

  constructor(private readonly sql: string) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }

  async first<T>(): Promise<T | null> {
    if (this.sql.includes("FROM admin_users")) {
      if (this.values[0] !== "merchant-cj-test") return null;
      return {
        id: "merchant-cj-test",
        email: "merchant-cj@example.test",
        name: "CJ Merchant",
        role: "store_owner",
      } as T;
    }
    if (this.sql.includes("FROM platform_customers")) {
      return { id: "business-cj-test" } as T;
    }
    return null;
  }

  async all<T>(): Promise<D1Result<T>> {
    return { success: true, results: [] };
  }

  async run<T>(): Promise<D1Result<T>> {
    return { success: true, results: [], meta: { changes: 0 } };
  }
}

const database: D1Database = {
  prepare: (sql) => new Statement(sql),
  batch: async <T>() => [],
};

test("mounted CJ catalogue route requires merchant auth and proxies with the Worker secret", async () => {
  const app = new Hono<WorkerEnvironment>();
  app.route("/api", routes);
  const context = {} as ExecutionContext;
  const env = {
    DB: database,
    JWT_SECRET: secret,
    CJ_API_KEY: "test-cj-api-key",
    ENVIRONMENT: "test",
  };

  const unauthenticated = await app.fetch(
    new Request("https://worker.test/api/cj/products"),
    env,
    context,
  );
  assert.equal(unauthenticated.status, 401);

  const customerToken = await createWorkerToken(
    { sub: "shopper", email: "shopper@example.test", role: "customer" },
    secret,
  );
  const customerResponse = await app.fetch(
    new Request("https://worker.test/api/cj/products", {
      headers: { Authorization: `Bearer ${customerToken}` },
    }),
    env,
    context,
  );
  assert.equal(customerResponse.status, 403);

  const calls: Array<{ url: string; headers: Headers }> = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, headers });
    if (url.endsWith("/authentication/getAccessToken")) {
      return Response.json({
        success: true,
        result: true,
        data: {
          accessToken: "mock-cj-access-token",
          accessTokenExpiryDate: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        },
      });
    }
    if (url.includes("/product/listV2?")) {
      return Response.json({
        success: true,
        result: true,
        code: 200,
        data: {
          list: [{ id: "cj-product-1", nameEn: "Travel Bottle", bigImage: "https://media.example.test/bottle.jpg", sellPrice: "12.50" }],
          totalRecords: 1,
        },
      });
    }
    return Response.json({ success: false, result: false, message: "Unexpected CJ request" }, { status: 500 });
  }) as typeof fetch;

  try {
    const token = await createWorkerToken(
      { sub: "merchant-cj-test", email: "merchant-cj@example.test", role: "store_owner" },
      secret,
    );
    const response = await app.fetch(
      new Request("https://worker.test/api/cj/products?keyword=bottle&warehouse=US&page=1&size=20", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      context,
    );
    assert.equal(response.status, 200);
    const body = await response.json() as {
      data: Array<{ id: string; name: string }>;
      total: number;
      warehouse: string;
    };
    assert.equal(body.data[0]?.id, "cj-product-1");
    assert.equal(body.data[0]?.name, "Travel Bottle");
    assert.equal(body.total, 1);
    assert.equal(body.warehouse, "US");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.headers.get("Content-Type"), "application/json");
    assert.equal(calls[1]?.headers.get("CJ-Access-Token"), "mock-cj-access-token");
    assert.equal(JSON.stringify(body).includes("test-cj-api-key"), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
