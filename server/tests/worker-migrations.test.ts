import assert from "node:assert/strict";
import { test } from "node:test";
import type { D1Database, D1PreparedStatement, D1Result } from "../src/worker/types";
import { ensureD1Schema } from "../src/worker/migrations";

class InconsistentMigrationStatement implements D1PreparedStatement {
  private values: unknown[] = [];

  constructor(
    private readonly db: InconsistentMigrationDatabase,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const result = await this.all<T>();
    return result.results?.[0] ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const sql = this.sql.toLowerCase();
    if (sql.includes("from sqlite_master") && sql.includes("type = 'table'")) {
      if (sql.includes("and name = 'schema_migrations'")) {
        return {
          success: true,
          results: this.db.tables.has("schema_migrations")
            ? ([{ name: "schema_migrations" }] as T[])
            : [],
        };
      }
      return {
        success: true,
        results: [...this.db.tables].map((name) => ({ name }) as T),
      };
    }
    if (sql.includes("from schema_migrations where version = ?")) {
      return {
        success: true,
        results: this.db.versions.has(String(this.values[0]))
          ? ([{ 1: 1 }] as T[])
          : [],
      };
    }
    return { success: true, results: [] };
  }

  async run<T = unknown>(): Promise<D1Result<T>> {
    const createTable = this.sql.match(
      /^CREATE TABLE IF NOT EXISTS\s+([\w]+)/i,
    );
    if (createTable) this.db.tables.add(createTable[1]);
    if (this.sql.toLowerCase().includes("insert into schema_migrations")) {
      this.db.versions.add(String(this.values[0]));
    }
    return { success: true, results: [] };
  }
}

class InconsistentMigrationDatabase implements D1Database {
  readonly tables = new Set([
    "schema_migrations",
    "admin_users",
    "products",
    "stores",
    "store_registry_metadata",
    "store_config",
    "store_products",
    "inventory_movements",
    "orders",
    "order_items",
    "customers",
    "admin_workspace_settings",
    "support_messages",
    "visitors",
    "auth_codes",
    "auth_rate_limits",
    "login_events",
    "store_discounts",
    "store_discount_redemptions",
  ]);
  readonly versions = new Set(["0001_core"]);

  prepare(sql: string): D1PreparedStatement {
    return new InconsistentMigrationStatement(this, sql);
  }

  async batch<T = unknown>(): Promise<D1Result<T>[]> {
    return [];
  }
}

test("worker restores missing baseline tables when the migration ledger is ahead", async () => {
  const db = new InconsistentMigrationDatabase();
  assert.equal(db.tables.has("platform_customers"), false);

  await ensureD1Schema(db);

  assert.equal(db.tables.has("platform_customers"), true);
  assert.equal(db.versions.has("0001_core"), true);
  assert.equal(db.versions.has("0008_global_visitors_and_tracking"), true);
});
