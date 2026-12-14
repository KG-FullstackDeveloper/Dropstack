import assert from "node:assert/strict";
import { test } from "node:test";

import { createWorkerToken } from "../src/worker/auth.ts";
import storeConfigService from "../src/worker/store-config-service.ts";

const secret = "worker-merchant-access-secret-more-than-32-characters";

class Statement {
  private values: unknown[] = [];
  constructor(private readonly sql: string) {}
  bind(...values: unknown[]) { this.values = values; return this; }
  async first<T>() {
    const sql = this.sql.toLowerCase();
    if (sql.includes("from admin_users")) {
      return {
        id: "merchant-1",
        email: "merchant@example.invalid",
        name: "Merchant",
        role: "store_owner",
      } as T;
    }
    if (sql.includes("from platform_customers pc")) {
      return { id: "merchant-customer" } as T;
    }
    if (sql.includes("from stores where owner_customer_id")) {
      return { id: "merchant-store" } as T;
    }
    if (sql.includes("from store_config")) {
      return {
        id: "merchant-store", name: "Merchant Store", description: "Owned store",
        logo_url: null, favicon_url: null, theme_id: "meo-default",
        navigation: "[]", settings: "{}", primary_color: "#000000",
        accent_color: "#ffffff", font_family: "Inter", updated_at: "2026-01-01",
      } as T;
    }
    if (sql.includes("select slug,domain from stores")) {
      return { slug: "merchant-store", domain: null } as T;
    }
    if (sql.includes("select name from stores")) {
      return { name: "Merchant Store" } as T;
    }
    void this.values;
    return null;
  }
  async all<T>() { const row = await this.first<T>(); return { success: true, results: row ? [row] : [] }; }
  async run() { return { success: true, meta: { changes: 1 }, results: [] }; }
}

const db = {
  prepare(sql: string) { return new Statement(sql); },
  async batch() { return []; },
};

test("Worker merchant /store/mine is not shadowed by the CEO store-id route", async () => {
  const token = await createWorkerToken({
    id: "merchant-1", sub: "merchant-1", email: "merchant@example.invalid",
    name: "Merchant", role: "store_owner",
  }, secret);

  const response = await storeConfigService.fetch(
    new Request("http://localhost/mine", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { DB: db as any, JWT_SECRET: secret, ENVIRONMENT: "test" },
    {} as any,
  );

  assert.equal(response.status, 200);
  const body = await response.json() as { success: boolean; data: { id: string } };
  assert.equal(body.success, true);
  assert.equal(body.data.id, "merchant-store");
});
