import type { D1Database } from "./types";

const MIGRATIONS = [
  {
    version: "0001_core",
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS admin_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, name TEXT, phone TEXT, role TEXT NOT NULL DEFAULT 'store_owner', two_factor_enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT, description TEXT, price REAL NOT NULL DEFAULT 0, currency TEXT DEFAULT 'USD', sku TEXT, category TEXT, image TEXT, images TEXT DEFAULT '[]', video_url TEXT, videos TEXT DEFAULT '[]', dimensions TEXT DEFAULT '{}', weight REAL, cj_metadata TEXT DEFAULT '{}', supplier_name TEXT, supplier_product_id TEXT, warehouse_country TEXT, processing_time TEXT, delivery_time TEXT, supplier_cost REAL DEFAULT 0, shipping_cost REAL DEFAULT 0, other_cost REAL DEFAULT 0, profit_per_unit REAL DEFAULT 0, profit_margin REAL DEFAULT 0, stock INTEGER DEFAULT 0, low_stock_threshold INTEGER DEFAULT 0, variants TEXT DEFAULT '[]', active INTEGER DEFAULT 1, store_id TEXT, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, niche TEXT, domain TEXT, status TEXT NOT NULL DEFAULT 'Active', shipping_fee REAL, delivery_estimate TEXT, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS store_registry_metadata (store_id TEXT PRIMARY KEY, archived INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS store_config (id TEXT PRIMARY KEY DEFAULT 'default', name TEXT DEFAULT 'MEO Store', description TEXT, logo_url TEXT, favicon_url TEXT, theme_id TEXT DEFAULT 'meo-default', navigation TEXT DEFAULT '[]', settings TEXT DEFAULT '{}', primary_color TEXT DEFAULT '#0f172a', accent_color TEXT DEFAULT '#3b82f6', font_family TEXT DEFAULT 'Inter', updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS store_products (store_id TEXT NOT NULL, product_id TEXT NOT NULL, price_override REAL, created_at TEXT, PRIMARY KEY (store_id, product_id))`,
      `CREATE TABLE IF NOT EXISTS inventory_movements (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, previous_stock INTEGER NOT NULL DEFAULT 0, change_amount INTEGER NOT NULL DEFAULT 0, new_stock INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT 'Correction', note TEXT, admin_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, workspace TEXT, store_id TEXT, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_phone TEXT, shipping_address TEXT NOT NULL, city TEXT, state TEXT, postal_code TEXT, country TEXT, currency TEXT NOT NULL DEFAULT 'USD', subtotal REAL NOT NULL DEFAULT 0, shipping_fee REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, shipping_method_id TEXT, shipping_method_name TEXT, shipping_method_code TEXT, shipping_price_snapshot REAL, shipping_min_days INTEGER, shipping_max_days INTEGER, shipping_delivery_estimate TEXT, shipping_policy_accepted INTEGER DEFAULT 0, shipping_policy_text_snapshot TEXT, payment_status TEXT DEFAULT 'pending', settlement_status TEXT DEFAULT 'pending', order_status TEXT DEFAULT 'payment_pending', tracking_number TEXT, supplier_name TEXT, supplier_order_reference TEXT, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS order_items (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, product_id TEXT, product_name TEXT NOT NULL, variant_id TEXT, variant_name TEXT, quantity INTEGER NOT NULL, selling_price REAL NOT NULL DEFAULT 0, supplier_cost REAL DEFAULT 0, shipping_cost REAL DEFAULT 0, other_cost REAL DEFAULT 0, total REAL NOT NULL DEFAULT 0, profit REAL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, name TEXT, email TEXT, phone TEXT, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS admin_workspace_settings (workspace TEXT PRIMARY KEY, settings TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS platform_customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, company TEXT, plan TEXT NOT NULL DEFAULT 'starter', status TEXT NOT NULL DEFAULT 'active', subscription_expires_at TEXT, store_limit INTEGER NOT NULL DEFAULT 1, stores_used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS support_messages (id TEXT PRIMARY KEY, name TEXT, email TEXT, subject TEXT, message TEXT, status TEXT DEFAULT 'new', created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS visitors (id TEXT PRIMARY KEY, store_id TEXT, session_id TEXT, page TEXT, referrer TEXT, country TEXT, created_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS auth_codes (id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT, purpose TEXT, expires_at TEXT, used_at TEXT, created_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (id TEXT PRIMARY KEY, identifier TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, window_started_at TEXT, blocked_until TEXT, created_at TEXT, updated_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS login_events (id TEXT PRIMARY KEY, admin_id TEXT, email TEXT, success INTEGER NOT NULL DEFAULT 0, ip_address TEXT, user_agent TEXT, created_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS store_discounts (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, code TEXT NOT NULL, type TEXT NOT NULL, value REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, usage_count INTEGER NOT NULL DEFAULT 0, usage_limit INTEGER, per_customer_limit INTEGER, minimum_order_amount REAL, minimum_quantity INTEGER, product_ids TEXT DEFAULT '[]', buy_quantity INTEGER, get_quantity INTEGER, get_discount_percent REAL DEFAULT 100, starts_at TEXT, ends_at TEXT, created_at TEXT, updated_at TEXT, UNIQUE(store_id, code))`,
      `CREATE TABLE IF NOT EXISTS store_discount_redemptions (id TEXT PRIMARY KEY, discount_id TEXT NOT NULL, store_id TEXT NOT NULL, order_id TEXT NOT NULL, customer_email TEXT NOT NULL, redeemed_at TEXT NOT NULL, UNIQUE(discount_id, order_id))`,
      `CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id)`,
      `CREATE INDEX IF NOT EXISTS idx_products_active ON products(active)`,
      `CREATE INDEX IF NOT EXISTS idx_products_slug ON products(slug)`,
      `CREATE INDEX IF NOT EXISTS idx_store_products_product ON store_products(product_id)`,
      `CREATE INDEX IF NOT EXISTS idx_orders_store_id ON orders(store_id)`,
      `CREATE INDEX IF NOT EXISTS idx_orders_customer_email ON orders(customer_email)`,
      `CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(order_status)`,
      `CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id)`,
      `CREATE INDEX IF NOT EXISTS idx_inventory_product ON inventory_movements(product_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_rate_identifier ON auth_rate_limits(identifier)`,
      `CREATE INDEX IF NOT EXISTS idx_login_events_created ON login_events(created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_discount_redemptions_customer ON store_discount_redemptions(discount_id, customer_email)`,
      `CREATE INDEX IF NOT EXISTS idx_visitors_store ON visitors(store_id, created_at)`,
    ],
  },
  {
    version: "0002_customer_auth",
    statements: [],
    migrate: async (database: D1Database) => {
      const info = await database
        .prepare("PRAGMA table_info(platform_customers)")
        .all<{ name: string }>();

      const columns = new Set(
        (info.results ?? []).map((column) => column.name),
      );

      const columnDefinitions: Array<[string, string]> = [
        ["password_hash", "TEXT"],
        ["role", "TEXT NOT NULL DEFAULT 'customer'"],
        ["last_login_at", "TEXT"],
      ];

      for (const [columnName, definition] of columnDefinitions) {
        if (!columns.has(columnName)) {
          await database
            .prepare(
              `ALTER TABLE platform_customers ADD COLUMN ${columnName} ${definition}`,
            )
            .run();
        }
      }
    },
  },
  {
    version: "0003_store_ownership",
    statements: [],
    migrate: async (database: D1Database) => {
      const info = await database
        .prepare("PRAGMA table_info(stores)")
        .all<{ name: string }>();

      const columns = new Set(
        (info.results ?? []).map((column) => column.name),
      );

      if (!columns.has("owner_customer_id")) {
        await database
          .prepare("ALTER TABLE stores ADD COLUMN owner_customer_id TEXT")
          .run();
      }

      await database
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_stores_owner_customer
           ON stores(owner_customer_id)`,
        )
        .run();
    },
  },
  {
    version: "0004_default_store",
    statements: [
      `INSERT OR IGNORE INTO stores
       (id, name, slug, status, created_at, updated_at)
       VALUES
       ('default', 'MEO Store', 'meo-store', 'Active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    ],
  },
  {
    version: "0005_multi_workspace_subscriptions",
    migrate: async (database: D1Database) => {
      const info = await database
        .prepare("PRAGMA table_info(platform_customers)")
        .all<{ name: string }>();
      const columns = new Set(
        (info.results ?? []).map((column) => column.name),
      );

      if (!columns.has("current_workspace_type")) {
        await database
          .prepare(
            "ALTER TABLE platform_customers ADD COLUMN current_workspace_type TEXT NOT NULL DEFAULT 'dropship_meo'",
          )
          .run();
      }
    },
    statements: [
      `CREATE TABLE IF NOT EXISTS workspace_catalog (
        workspace_type TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        description TEXT NOT NULL,
        availability_status TEXT NOT NULL DEFAULT 'active',
        self_service INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS workspace_plan_catalog (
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
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(workspace_type, plan_code)
      )`,
      `CREATE TABLE IF NOT EXISTS account_workspaces (
        id TEXT PRIMARY KEY,
        owner_customer_id TEXT NOT NULL,
        workspace_type TEXT NOT NULL,
        display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_accessed_at TEXT,
        UNIQUE(owner_customer_id, workspace_type)
      )`,
      `CREATE TABLE IF NOT EXISTS workspace_members (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'owner',
        permissions_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE(workspace_id, customer_id)
      )`,
      `CREATE TABLE IF NOT EXISTS workspace_subscriptions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL UNIQUE,
        plan_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'free',
        billing_currency TEXT,
        amount_minor INTEGER NOT NULL DEFAULT 0,
        platform_fee_bps INTEGER NOT NULL DEFAULT 0,
        billing_interval TEXT NOT NULL DEFAULT 'monthly',
        billing_provider TEXT NOT NULL DEFAULT 'none',
        provider_subscription_id TEXT,
        current_period_start TEXT,
        current_period_end TEXT,
        cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_account_workspaces_owner
        ON account_workspaces(owner_customer_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_workspace_members_customer
        ON workspace_members(customer_id, workspace_id)`,
      `CREATE INDEX IF NOT EXISTS idx_workspace_subscriptions_plan
        ON workspace_subscriptions(plan_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_workspace_plan_catalog_type
        ON workspace_plan_catalog(workspace_type, is_active, sort_order)`,
      `INSERT OR IGNORE INTO workspace_catalog
        (workspace_type, display_name, description, availability_status, self_service, sort_order, created_at, updated_at)
       VALUES
        ('dropship_meo', 'Dropshipping / MEO', 'Build and operate physical-product stores, manage suppliers, orders, inventory and business performance.', 'active', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('digital_products', 'Digital Products', 'Create and sell ebooks, PDFs, templates, courses and downloadable products.', 'active', 1, 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('affiliate_marketing', 'Affiliate Marketing', 'Promote eligible Zelstack products and track referral sales and commissions.', 'active', 1, 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('freelance_hub', 'Freelance Hub', 'Offer professional services and work with businesses on Zelstack.', 'coming_soon', 0, 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      `INSERT OR IGNORE INTO workspace_plan_catalog
        (id, workspace_type, plan_code, display_name, price_ngn_minor, price_usd_minor, billing_interval, platform_fee_bps, entitlements_json, is_active, sort_order, created_at, updated_at)
       VALUES
        ('plan_dropship_free', 'dropship_meo', 'free', 'Free', 0, 0, 'monthly', 0,
          '{"can_publish_store":false,"max_draft_products":6,"max_active_products":0,"max_live_stores":0,"max_total_stores":1,"max_staff_members":0,"max_affiliates_per_store":0,"max_r2_bytes":26214400,"custom_domain":false}', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_dropship_lite', 'dropship_meo', 'lite', 'Lite', NULL, 1499, 'monthly', 250,
          '{"can_publish_store":true,"max_draft_products":6,"max_active_products":6,"max_live_stores":1,"max_total_stores":1,"max_staff_members":1,"max_affiliates_per_store":3,"max_r2_bytes":262144000,"custom_domain":true,"supplier_directory":true,"profit_expense_analytics":true}', 1, 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_dropship_growth', 'dropship_meo', 'growth', 'Growth', NULL, 2599, 'monthly', 150,
          '{"can_publish_store":true,"max_draft_products":-1,"max_active_products":-1,"max_live_stores":1,"max_total_stores":1,"max_staff_members":1,"max_affiliates_per_store":-1,"max_r2_bytes":5368709120,"custom_domain":true,"supplier_directory":true,"profit_expense_analytics":true}', 1, 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_dropship_scale', 'dropship_meo', 'scale', 'Scale', NULL, 6999, 'monthly', 100,
          '{"can_publish_store":true,"max_draft_products":-1,"max_active_products":-1,"max_live_stores":3,"max_total_stores":3,"max_staff_members":-1,"max_affiliates_per_store":-1,"max_r2_bytes":26843545600,"custom_domain":true,"supplier_directory":true,"profit_expense_analytics":true,"cross_store_analytics":true}', 1, 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_dropship_legacy', 'dropship_meo', 'legacy', 'Existing merchant plan', NULL, NULL, 'monthly', 0,
          '{"legacy_entitlements":true,"use_platform_customer_plan":true,"do_not_auto_downgrade":true}', 0, 99, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_digital_free', 'digital_products', 'free', 'Digital Free', 0, 0, 'monthly', 500,
          '{"can_publish_store":true,"max_live_products":6,"max_file_bytes":26214400,"max_live_stores":1,"max_staff_members":0,"max_affiliates_per_store":0,"custom_domain":false,"zelstack_branding":true,"download_delivery":true,"read_only_delivery":false,"secure_expiring_downloads":false,"order_bumps":false,"course_modules":false,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_digital_lite', 'digital_products', 'creator_lite', 'Creator Lite', 650000, 999, 'monthly', 250,
          '{"can_publish_store":true,"max_live_products":15,"max_file_bytes":262144000,"max_live_stores":1,"max_staff_members":0,"max_affiliates_per_store":3,"custom_domain":true,"zelstack_branding":false,"download_delivery":true,"read_only_delivery":true,"secure_expiring_downloads":true,"order_bumps":true,"course_modules":false,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}', 1, 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_digital_pro', 'digital_products', 'creator_pro', 'Creator Pro', 1500000, 1999, 'monthly', 150,
          '{"can_publish_store":true,"max_live_products":-1,"max_file_bytes":786432000,"max_live_stores":1,"max_staff_members":1,"max_affiliates_per_store":-1,"custom_domain":true,"zelstack_branding":false,"download_delivery":true,"read_only_delivery":true,"secure_expiring_downloads":true,"order_bumps":true,"course_modules":true,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}', 1, 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_digital_scale', 'digital_products', 'creator_scale', 'Creator Scale', 3500000, 4999, 'monthly', 100,
          '{"can_publish_store":true,"max_live_products":-1,"max_file_bytes":2147483648,"max_live_stores":3,"max_staff_members":-1,"max_affiliates_per_store":-1,"custom_domain":true,"zelstack_branding":false,"download_delivery":true,"read_only_delivery":true,"secure_expiring_downloads":true,"order_bumps":true,"course_modules":true,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}', 1, 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('plan_affiliate_free', 'affiliate_marketing', 'free', 'Affiliate Free', 0, 0, 'monthly', 0,
          '{"can_promote_eligible_products":true,"referral_links":true,"click_tracking":true,"conversion_tracking":true,"commission_dashboard":true,"payout_requests":true,"monthly_subscription_required":false}', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      // Existing merchants retain their legacy plan untouched. Their new workspace
      // subscription is marked "legacy" until their plan can be mapped safely.
      `INSERT OR IGNORE INTO account_workspaces
        (id, owner_customer_id, workspace_type, display_name, status, created_at, updated_at, last_accessed_at)
       SELECT 'workspace_legacy_' || id, id, 'dropship_meo', 'Dropshipping / MEO', 'active',
              COALESCE(created_at, CURRENT_TIMESTAMP), COALESCE(updated_at, CURRENT_TIMESTAMP), NULL
       FROM platform_customers
       WHERE LOWER(COALESCE(role, 'customer')) = 'customer'`,
      `INSERT OR IGNORE INTO workspace_members
        (id, workspace_id, customer_id, role, permissions_json, created_at)
       SELECT 'membership_legacy_' || aw.id, aw.id, aw.owner_customer_id, 'owner', '{"all":true}', aw.created_at
       FROM account_workspaces aw`,
      `INSERT OR IGNORE INTO workspace_subscriptions
        (id, workspace_id, plan_id, status, billing_currency, amount_minor,
         platform_fee_bps, billing_interval, billing_provider,
         current_period_start, current_period_end, cancel_at_period_end,
         created_at, updated_at)
       SELECT 'subscription_legacy_' || aw.id, aw.id, 'plan_dropship_legacy', 'legacy', NULL, 0,
              0, 'monthly', 'legacy', aw.created_at, NULL, 0, aw.created_at, aw.updated_at
       FROM account_workspaces aw
       WHERE aw.workspace_type = 'dropship_meo'`,
      `UPDATE platform_customers
       SET current_workspace_type = 'dropship_meo'
       WHERE current_workspace_type IS NULL OR TRIM(current_workspace_type) = ''`,
    ],
  },
  {
    version: "0006_store_discount_name",
    statements: [],
    migrate: async (database: D1Database) => {
      const info = await database
        .prepare("PRAGMA table_info(store_discounts)")
        .all<{ name: string }>();
      const columns = new Set(
        (info.results ?? []).map((column) => column.name),
      );

      if (!columns.has("name")) {
        await database
          .prepare(
            "ALTER TABLE store_discounts ADD COLUMN name TEXT NOT NULL DEFAULT ''",
          )
          .run();
      }

      await database
        .prepare(
          "UPDATE store_discounts SET name = code WHERE name IS NULL OR TRIM(name) = ''",
        )
        .run();
    },
  },
  {
    version: "0007_global_checkout_reservations",
    statements: [
      `CREATE TABLE IF NOT EXISTS checkout_assertions (
        id TEXT PRIMARY KEY,
        valid INTEGER NOT NULL CHECK (valid = 1)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_orders_confirmation_expiry
        ON orders(reservation_expires_at, confirmed_at, reservation_released_at)`,
    ],
    migrate: async (database: D1Database) => {
      const orderInfo = await database
        .prepare("PRAGMA table_info(orders)")
        .all<{ name: string }>();
      const orderColumns = new Set((orderInfo.results ?? []).map((column) => column.name));
      const orderAdditions: Array<[string, string]> = [
        ["order_reference", "TEXT"],
        ["confirmation_token_hash", "TEXT"],
        ["reservation_expires_at", "TEXT"],
        ["reservation_released_at", "TEXT"],
        ["confirmed_at", "TEXT"],
        ["email_sent", "INTEGER NOT NULL DEFAULT 0"],
        ["email_claimed", "INTEGER NOT NULL DEFAULT 0"],
        ["email_claimed_at", "TEXT"],
        ["fulfillment_mode", "TEXT"],
        ["payment_method", "TEXT"],
        ["flutterwave_transaction_id", "TEXT"],
        ["flutterwave_reference", "TEXT"],
        ["shipping_policy_accepted_at", "TEXT"],
      ];

      for (const [name, definition] of orderAdditions) {
        if (!orderColumns.has(name)) {
          await database.prepare(`ALTER TABLE orders ADD COLUMN ${name} ${definition}`).run();
        }
      }

      const itemInfo = await database
        .prepare("PRAGMA table_info(order_items)")
        .all<{ name: string }>();
      const itemColumns = new Set((itemInfo.results ?? []).map((column) => column.name));
      if (!itemColumns.has("reservation_stock_source")) {
        await database
          .prepare("ALTER TABLE order_items ADD COLUMN reservation_stock_source TEXT")
          .run();
      }
    },
  },
  {
    version: "0008_global_visitors_and_tracking",
    statements: [
      `CREATE TABLE IF NOT EXISTS visitor_locations (
        store_id TEXT NOT NULL, country TEXT NOT NULL, city TEXT NOT NULL, region TEXT NOT NULL,
        latitude REAL NOT NULL, longitude REAL NOT NULL, visitors INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT NOT NULL, PRIMARY KEY (store_id, country, city, region)
      )`,
      `CREATE TABLE IF NOT EXISTS public_tracking_rate_limits (
        key_hash TEXT PRIMARY KEY, window_started_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
      )`,
    ],
  },
  {
    version: "0009_link_unambiguous_empty_default_store",
    statements: [
      // Older D1 imports may have the migration-created default store but no
      // merchant owner. Link only the empty seed store, and only when exactly
      // one active merchant has a valid dropship workspace. Never reassign a
      // populated, differently named, or already-owned store.
      `UPDATE stores
       SET owner_customer_id = (
         SELECT pc.id
         FROM admin_users au
         INNER JOIN platform_customers pc
           ON LOWER(TRIM(pc.email)) = LOWER(TRIM(au.email))
         INNER JOIN account_workspaces aw
           ON aw.owner_customer_id = pc.id
          AND aw.workspace_type = 'dropship_meo'
          AND aw.status = 'active'
         WHERE LOWER(TRIM(COALESCE(au.role, 'store_owner'))) = 'store_owner'
           AND LOWER(TRIM(COALESCE(pc.role, 'customer'))) = 'customer'
           AND LOWER(TRIM(COALESCE(pc.status, ''))) = 'active'
         LIMIT 1
       )
       WHERE id = 'default'
         AND slug = 'meo-store'
         AND name = 'MEO Store'
         AND (owner_customer_id IS NULL OR TRIM(owner_customer_id) = '')
         AND NOT EXISTS (SELECT 1 FROM products WHERE store_id = 'default')
         AND NOT EXISTS (SELECT 1 FROM store_products WHERE store_id = 'default')
         AND NOT EXISTS (SELECT 1 FROM orders WHERE store_id = 'default')
         AND (
           SELECT COUNT(DISTINCT pc.id)
           FROM admin_users au
           INNER JOIN platform_customers pc
             ON LOWER(TRIM(pc.email)) = LOWER(TRIM(au.email))
           INNER JOIN account_workspaces aw
             ON aw.owner_customer_id = pc.id
            AND aw.workspace_type = 'dropship_meo'
            AND aw.status = 'active'
           WHERE LOWER(TRIM(COALESCE(au.role, 'store_owner'))) = 'store_owner'
             AND LOWER(TRIM(COALESCE(pc.role, 'customer'))) = 'customer'
             AND LOWER(TRIM(COALESCE(pc.status, ''))) = 'active'
         ) = 1`,
    ],
  },
  {
    version: "0010_merchant_support_and_entitlements",
    statements: [
      `UPDATE workspace_plan_catalog SET entitlements_json =
        '{"can_publish_store":false,"max_draft_products":6,"max_active_products":0,"max_live_stores":0,"max_total_stores":1,"max_staff_members":0,"max_affiliates_per_store":0,"max_r2_bytes":26214400,"custom_domain":false}'
       WHERE id = 'plan_dropship_free'`,
      `UPDATE workspace_plan_catalog SET platform_fee_bps = 500, entitlements_json =
        '{"can_publish_store":true,"can_sell":true,"max_live_products":6,"max_file_bytes":26214400,"max_live_stores":1,"max_staff_members":0,"max_affiliates_per_store":0,"custom_domain":false,"dropstack_branding":true,"download_delivery":true,"read_only_delivery":false,"secure_expiring_downloads":false,"order_bumps":false,"course_modules":false,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}'
       WHERE id = 'plan_digital_free'`,
      `UPDATE workspace_plan_catalog SET entitlements_json =
        '{"can_publish_store":true,"can_sell":true,"max_live_products":15,"max_file_bytes":262144000,"max_live_stores":1,"max_staff_members":1,"max_affiliates_per_store":3,"custom_domain":true,"dropstack_branding":false,"download_delivery":true,"read_only_delivery":true,"secure_expiring_downloads":true,"order_bumps":true,"course_modules":false,"minimum_product_price_ngn_minor":100000,"minimum_product_price_usd_minor":300}'
       WHERE id = 'plan_digital_lite'`,
    ],
    migrate: async (database: D1Database) => {
      const info = await database
        .prepare("PRAGMA table_info(support_messages)")
        .all<{ name: string }>();
      const columns = new Set((info.results ?? []).map((column) => column.name));
      if (!columns.has("store_id")) {
        await database.prepare("ALTER TABLE support_messages ADD COLUMN store_id TEXT").run();
      }
      if (!columns.has("workspace_id")) {
        await database.prepare("ALTER TABLE support_messages ADD COLUMN workspace_id TEXT").run();
      }
      await database
        .prepare("CREATE INDEX IF NOT EXISTS idx_support_messages_store ON support_messages(store_id, created_at)")
        .run();
    },
  },
];

export async function ensureD1Schema(database: D1Database): Promise<void> {
  const migrationTable = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations' LIMIT 1",
    )
    .first<{ name: string }>();

  if (!migrationTable) {
    await database
      .prepare(
        `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
      )
      .run();
  }

  // A prior SQLite-to-D1 import can carry a migration ledger entry without
  // having copied every table from the recorded baseline. Later migrations
  // depend on those tables, so restore any missing baseline objects with the
  // idempotent CREATE TABLE/INDEX IF NOT EXISTS statements before proceeding.
  const coreMigration = MIGRATIONS[0];
  const coreWasRecorded = await database
    .prepare("SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1")
    .bind(coreMigration.version)
    .first<{ 1: number }>();

  if (coreWasRecorded) {
    const tableResult = await database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all<{ name: string }>();
    const existingTables = new Set(
      (tableResult.results ?? []).map((table) => table.name),
    );
    const missingCoreTables = coreMigration.statements.some((statement) => {
      const tableName = statement.match(
        /^CREATE TABLE IF NOT EXISTS\s+([\w]+)/i,
      )?.[1];
      return Boolean(tableName && !existingTables.has(tableName));
    });

    if (missingCoreTables) {
      console.warn(
        "D1 core migration is recorded but baseline tables are missing; restoring idempotent core schema objects.",
      );
      for (const statement of coreMigration.statements) {
        await database.prepare(statement).run();
      }
    }
  }

  for (const migration of MIGRATIONS) {
    const existing = await database
      .prepare("SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1")
      .bind(migration.version)
      .first<{ 1: number }>();

    if (!existing) {
      if (
        typeof (
          migration as { migrate?: (database: D1Database) => Promise<void> }
        ).migrate === "function"
      ) {
        await (
          migration as { migrate: (database: D1Database) => Promise<void> }
        ).migrate(database);
      }

      for (const statement of migration.statements) {
        await database.prepare(statement).run();
      }

      await database
        .prepare(
          "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        )
        .bind(migration.version, new Date().toISOString())
        .run();
    }
  }
}
