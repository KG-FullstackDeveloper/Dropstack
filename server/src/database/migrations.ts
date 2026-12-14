import type Database from "better-sqlite3";

type SqliteDatabase = Database.Database;

interface Migration {
  version: string;
  up: (database: SqliteDatabase) => void;
}

const migrations: Migration[] = [
  {
    version: "0002_multi_business_workspaces",
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS customer_store_config (
          customer_id TEXT PRIMARY KEY,
          config_json TEXT NOT NULL DEFAULT '{}',
          updated_at TEXT NOT NULL,
          FOREIGN KEY (customer_id) REFERENCES platform_customers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS workspace_catalog (
          workspace_type TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          description TEXT NOT NULL,
          availability_status TEXT NOT NULL DEFAULT 'active',
          self_service INTEGER NOT NULL DEFAULT 1,
          sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS workspace_plan_catalog (
          id TEXT PRIMARY KEY,
          workspace_type TEXT NOT NULL,
          plan_code TEXT NOT NULL,
          display_name TEXT NOT NULL,
          price_ngn_minor INTEGER,
          price_usd_minor INTEGER,
          billing_interval TEXT NOT NULL DEFAULT 'monthly',
          platform_fee_bps INTEGER NOT NULL DEFAULT 0,
          entitlements_json TEXT NOT NULL DEFAULT '{}',
          is_active INTEGER NOT NULL DEFAULT 1,
          sort_order INTEGER NOT NULL DEFAULT 0,
          UNIQUE(workspace_type, plan_code),
          FOREIGN KEY (workspace_type) REFERENCES workspace_catalog(workspace_type)
        );

        CREATE TABLE IF NOT EXISTS account_workspaces (
          id TEXT PRIMARY KEY,
          owner_customer_id TEXT NOT NULL,
          workspace_type TEXT NOT NULL,
          display_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_accessed_at TEXT,
          UNIQUE(owner_customer_id, workspace_type),
          FOREIGN KEY (owner_customer_id) REFERENCES platform_customers(id) ON DELETE CASCADE,
          FOREIGN KEY (workspace_type) REFERENCES workspace_catalog(workspace_type)
        );

        CREATE TABLE IF NOT EXISTS workspace_members (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          customer_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'owner',
          permissions_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(workspace_id, customer_id),
          FOREIGN KEY (workspace_id) REFERENCES account_workspaces(id) ON DELETE CASCADE,
          FOREIGN KEY (customer_id) REFERENCES platform_customers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS workspace_subscriptions (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL UNIQUE,
          plan_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'free',
          billing_currency TEXT,
          amount_minor INTEGER NOT NULL DEFAULT 0,
          platform_fee_bps INTEGER NOT NULL DEFAULT 0,
          billing_interval TEXT NOT NULL DEFAULT 'monthly',
          current_period_start TEXT,
          current_period_end TEXT,
          cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
          billing_provider TEXT NOT NULL DEFAULT 'none',
          provider_subscription_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (workspace_id) REFERENCES account_workspaces(id) ON DELETE CASCADE,
          FOREIGN KEY (plan_id) REFERENCES workspace_plan_catalog(id)
        );

        CREATE TABLE IF NOT EXISTS subscription_history (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          previous_plan_id TEXT,
          next_plan_id TEXT NOT NULL,
          previous_status TEXT,
          next_status TEXT NOT NULL,
          billing_currency TEXT,
          amount_minor INTEGER NOT NULL DEFAULT 0,
          change_reason TEXT NOT NULL,
          changed_by_id TEXT NOT NULL,
          changed_by_role TEXT NOT NULL,
          effective_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (workspace_id) REFERENCES account_workspaces(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          actor_id TEXT,
          actor_role TEXT NOT NULL,
          workspace_id TEXT,
          action TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          ip_address TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_workspace_members_customer
          ON workspace_members(customer_id, status);
        CREATE INDEX IF NOT EXISTS idx_subscription_history_workspace
          ON subscription_history(workspace_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
          ON audit_logs(actor_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace
          ON audit_logs(workspace_id, created_at DESC);

        INSERT OR IGNORE INTO workspace_catalog
          (workspace_type, display_name, description, availability_status, self_service, sort_order)
        VALUES
          ('dropship_meo', 'Dropshipping / MEO', 'Build and operate physical-product stores.', 'active', 1, 1),
          ('digital_products', 'Digital Products', 'Create and sell downloadable products.', 'active', 1, 2),
          ('affiliate_marketing', 'Affiliate Marketing', 'Promote products and track commissions.', 'active', 1, 3),
          ('freelance_hub', 'Freelance Hub', 'Offer professional services to businesses.', 'coming_soon', 0, 4);

        INSERT OR IGNORE INTO workspace_plan_catalog
          (id, workspace_type, plan_code, display_name, price_ngn_minor, price_usd_minor,
           platform_fee_bps, entitlements_json, sort_order)
        VALUES
          ('plan_dropship_free', 'dropship_meo', 'free', 'Free', 0, 0, 0,
           '{"can_publish_store":false,"max_staff_members":0,"max_total_stores":1,"max_draft_products":6}', 1),
          ('plan_dropship_lite', 'dropship_meo', 'lite', 'Lite', NULL, 1499, 250,
           '{"can_publish_store":true,"max_staff_members":1,"max_total_stores":1,"max_active_products":6}', 2),
          ('plan_digital_free', 'digital_products', 'free', 'Digital Free', 0, 0, 500,
           '{"can_publish_store":true,"can_sell":true,"max_staff_members":0,"max_live_products":6,"download_delivery":true}', 1),
          ('plan_digital_lite', 'digital_products', 'creator_lite', 'Digital Lite', 650000, 999, 250,
           '{"can_publish_store":true,"can_sell":true,"max_staff_members":1,"max_live_products":15,"download_delivery":true}', 2),
          ('plan_affiliate_free', 'affiliate_marketing', 'free', 'Affiliate Free', 0, 0, 0,
           '{"max_staff_members":0,"referral_links":true,"commission_dashboard":true}', 1);
      `);

      const subscriptionColumns = new Set(
        (database.prepare("PRAGMA table_info(workspace_subscriptions)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      const additiveColumns: Array<[string, string]> = [
        ["current_period_start", "TEXT"],
        ["cancel_at_period_end", "INTEGER NOT NULL DEFAULT 0"],
        ["billing_provider", "TEXT NOT NULL DEFAULT 'none'"],
        ["provider_subscription_id", "TEXT"],
      ];
      for (const [name, definition] of additiveColumns) {
        if (!subscriptionColumns.has(name)) {
          database.exec(`ALTER TABLE workspace_subscriptions ADD COLUMN ${name} ${definition}`);
        }
      }

      database.exec(`
        UPDATE workspace_plan_catalog
        SET platform_fee_bps = 0,
            entitlements_json = '{"can_publish_store":false,"max_staff_members":0,"max_total_stores":1,"max_draft_products":6}'
        WHERE id = 'plan_dropship_free';

        UPDATE workspace_plan_catalog
        SET platform_fee_bps = 500,
            entitlements_json = '{"can_publish_store":true,"can_sell":true,"max_staff_members":0,"max_live_products":6,"download_delivery":true}'
        WHERE id = 'plan_digital_free';

        UPDATE workspace_plan_catalog
        SET platform_fee_bps = 250,
            entitlements_json = '{"can_publish_store":true,"can_sell":true,"max_staff_members":1,"max_live_products":15,"download_delivery":true}'
        WHERE id = 'plan_digital_lite';
      `);
    },
  },
  {
    version: "0003_merchant_support_scoping",
    up(database) {
      database.exec(`CREATE TABLE IF NOT EXISTS support_messages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        created_at TEXT NOT NULL
      )`);
      const supportColumns = new Set(
        (database.prepare("PRAGMA table_info(support_messages)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      if (!supportColumns.has("store_id")) {
        database.exec("ALTER TABLE support_messages ADD COLUMN store_id TEXT");
      }
      if (!supportColumns.has("workspace_id")) {
        database.exec("ALTER TABLE support_messages ADD COLUMN workspace_id TEXT");
      }

      const storeColumns = new Set(
        (database.prepare("PRAGMA table_info(stores)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      if (!storeColumns.has("owner_customer_id")) {
        database.exec("ALTER TABLE stores ADD COLUMN owner_customer_id TEXT");
      }
      if (!storeColumns.has("workspace_id")) {
        database.exec("ALTER TABLE stores ADD COLUMN workspace_id TEXT");
      }

      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_support_messages_store
          ON support_messages(store_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_support_messages_workspace
          ON support_messages(workspace_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_stores_owner_customer
          ON stores(owner_customer_id);
        CREATE INDEX IF NOT EXISTS idx_stores_workspace
          ON stores(workspace_id);
      `);
    },
  },
];

export function runSqliteMigrations(database: SqliteDatabase): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const hasMigration = database.prepare(
    "SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1",
  );
  const recordMigration = database.prepare(
    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
  );

  for (const migration of migrations) {
    if (hasMigration.get(migration.version)) continue;

    database.transaction(() => {
      migration.up(database);
      recordMigration.run(migration.version, new Date().toISOString());
    })();
  }
}
