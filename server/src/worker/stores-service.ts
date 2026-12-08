import { Hono, type Context } from "hono";
import type { WorkerEnvironment, ProductRecord, StoreRecord } from "./types";
import { accountAuthMiddleware, workerAuthMiddleware, customerAuthMiddleware } from "./auth";
import { parseJson } from "./db";

const storesService = new Hono<WorkerEnvironment>();
type StoreStatus = "Active" | "Draft" | "Archived";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function normalizeStatus(value: unknown, fallback: StoreStatus = "Draft"): StoreStatus | null {
  if (value === undefined || value === null || value === "") return fallback;
  const status = String(value).trim().toLowerCase();
  if (status === "active") return "Active";
  if (status === "draft") return "Draft";
  if (status === "archived") return "Archived";
  return null;
}
function publicProduct(product: ProductRecord) {
  return {
    id: product.id, name: product.name, slug: product.slug,
    description: product.description,
    price: product.price_override ?? product.price,
    currency: product.currency, sku: product.sku, category: product.category,
    image: product.image, image_url: product.image,
    images: parseJson(product.images, []), variants: parseJson(product.variants, []),
    stock: product.stock, active: Boolean(product.active), store_id: product.store_id,
    created_at: product.created_at, updated_at: product.updated_at,
  };
}
async function getStore(db: WorkerEnvironment["Bindings"]["DB"], id: string) {
  return db.prepare("SELECT * FROM stores WHERE id = ? LIMIT 1").bind(id).first<StoreRecord>();
}

function makeSlug(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 55) || "my-store";
}

export async function ensureOwnerStore(c: Context<WorkerEnvironment>, customerId: string): Promise<void> {
  const existing = await c.env.DB.prepare(
    "SELECT id FROM stores WHERE owner_customer_id = ? LIMIT 1",
  ).bind(customerId).first<{ id: string }>();
  if (existing) return;

  const workspace = await c.env.DB.prepare(
    `SELECT id FROM account_workspaces
     WHERE owner_customer_id = ? AND workspace_type IN ('dropship_meo', 'digital_products') AND status = 'active'
     LIMIT 1`,
  ).bind(customerId).first<{ id: string }>();
  if (!workspace) return;

  const customer = await c.env.DB.prepare(
    "SELECT name, company FROM platform_customers WHERE id = ? LIMIT 1",
  ).bind(customerId).first<{ name: string | null; company: string | null }>();
  const storeName = (customer?.company || `${customer?.name || "My"} Store`).trim().slice(0, 120);
  const id = `store_${crypto.randomUUID()}`;
  const slug = `${makeSlug(storeName)}-${crypto.randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO stores (id, name, slug, niche, status, created_at, updated_at, owner_customer_id)
     VALUES (?, ?, ?, 'General', 'Draft', ?, ?, ?)`,
  ).bind(id, storeName, slug, now, now, customerId).run();

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO store_config
     (id, name, description, logo_url, favicon_url, theme_id, navigation, settings,
      primary_color, accent_color, font_family, updated_at)
     VALUES (?, ?, ?, NULL, NULL, 'meo-default', ?, ?, '#064e3b', '#10b981', 'Inter', ?)`,
  ).bind(
    id,
    storeName,
    `${storeName} storefront`,
    JSON.stringify([
      { id: "home", label: "Home", href: "/", enabled: true },
      { id: "products", label: "Products", href: "/products", enabled: true },
      { id: "contact", label: "Contact", href: "/contact", enabled: true },
    ]),
    JSON.stringify({ showRelatedProducts: true, showContactPage: true, showCatalogPage: true, showCartPage: true, showSearch: true, showNewsletter: true, showTestimonials: true, showTrustBadges: true, showAnnouncementBar: true, stickyHeader: true, darkMode: false }),
    now,
  ).run();
}

async function canAccessStore(c: Context<WorkerEnvironment>, storeId: string): Promise<boolean> {
  const role = String(c.get("adminRole") || "").toLowerCase();
  if (role === "platform_owner") return true;
  const customerId = c.get("customerId");
  if (role !== "customer" || !customerId) return false;
  const owned = await c.env.DB.prepare(
    "SELECT id FROM stores WHERE id = ? AND owner_customer_id = ? LIMIT 1",
  ).bind(storeId, customerId).first<{ id: string }>();
  return Boolean(owned);
}

// Public storefront endpoints stay unauthenticated.
storesService.get("/public/:slug", async (c) => {
  try {
    const store = await c.env.DB.prepare(
      `SELECT s.* FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
       WHERE s.slug=? COLLATE NOCASE AND LOWER(s.status)='active' AND COALESCE(m.archived,0)=0 LIMIT 1`,
    ).bind(c.req.param("slug")).first<StoreRecord>();
    if (!store) return c.json({ success: false, error: "Store not found or unavailable." }, 404);
    return c.json({ success: true, data: store });
  } catch (error) {
    console.error("Worker public store lookup failed:", error);
    return c.json({ success: false, error: "Unable to load this store." }, 500);
  }
});

storesService.get("/public/:slug/products", async (c) => {
  try {
    const store = await c.env.DB.prepare(
      `SELECT s.id FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
       WHERE s.slug=? COLLATE NOCASE AND LOWER(s.status)='active' AND COALESCE(m.archived,0)=0 LIMIT 1`,
    ).bind(c.req.param("slug")).first<{ id: string }>();
    if (!store) return c.json({ success: false, error: "Store not found or unavailable." }, 404);
    const result = await c.env.DB.prepare(
      `SELECT p.* FROM store_products sp
       INNER JOIN products p ON p.id=sp.product_id
       WHERE sp.store_id=? AND p.active=1 AND (p.store_id IS NULL OR p.store_id=?)
       ORDER BY p.created_at DESC`,
    ).bind(store.id, store.id).all<ProductRecord>();
    if (!result.success) throw new Error(result.error || "Store product query failed.");
    return c.json({ success: true, data: (result.results ?? []).map(publicProduct) });
  } catch (error) {
    console.error("Worker public store products failed:", error);
    return c.json({ success: false, error: "Unable to load store products." }, 500);
  }
});

// Platform-owner and merchant lists.
storesService.get("/", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    const customerId = c.get("customerId");
    if (role === "customer" && customerId) {
      await ensureOwnerStore(c, customerId);
      const owned = await c.env.DB.prepare(
        `SELECT s.* FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
         WHERE s.owner_customer_id=? AND COALESCE(m.archived,0)=0 ORDER BY s.created_at DESC`,
      ).bind(customerId).all<StoreRecord>();
      if (!owned.success) throw new Error(owned.error || "Merchant store query failed.");
      return c.json({ success: true, data: owned.results ?? [] });
    }
    if (role !== "platform_owner") return c.json({ success: false, error: "Store access is not available for this account." }, 403);
    const result = await c.env.DB.prepare(
      `SELECT s.* FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
       WHERE COALESCE(m.archived,0)=0 ORDER BY s.created_at DESC`,
    ).all<StoreRecord>();
    if (!result.success) throw new Error(result.error || "Store query failed.");
    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Worker platform-owner store list failed:", error);
    return c.json({ success: false, error: "Unable to load stores." }, 500);
  }
});

storesService.get("/mine", customerAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");
    if (!customerId) return c.json({ success: false, error: "Merchant authentication is required." }, 401);
    await ensureOwnerStore(c, customerId);
    const result = await c.env.DB.prepare(
      `SELECT s.* FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
       WHERE s.owner_customer_id=? AND COALESCE(m.archived,0)=0 ORDER BY s.created_at DESC`,
    ).bind(customerId).all<StoreRecord>();
    if (!result.success) throw new Error(result.error || "Merchant store query failed.");
    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Worker merchant store list failed:", error);
    return c.json({ success: false, error: "Unable to load your stores." }, 500);
  }
});

// Admin endpoints. These were missing from the Worker implementation and are
// required by the existing Stores dashboard.
storesService.get("/:id/products", accountAuthMiddleware, async (c) => {
  try {
    if (!(await canAccessStore(c, c.req.param("id")))) return c.json({ success: false, error: "Forbidden." }, 403);
    const id = c.req.param("id");
    if (!(await getStore(c.env.DB, id))) return c.json({ success: false, error: "Store not found." }, 404);
    const result = await c.env.DB.prepare(
      `SELECT p.* FROM store_products sp
       INNER JOIN products p ON p.id=sp.product_id WHERE sp.store_id=? ORDER BY p.created_at DESC`,
    ).bind(id).all<ProductRecord>();
    if (!result.success) throw new Error(result.error || "Assigned product query failed.");
    const rows = result.results ?? [];
    const priceOverrides: Record<string, number | null> = {};
    for (const row of rows) priceOverrides[row.id] = row.price_override ?? null;
    return c.json({ success: true, data: rows.map(publicProduct), productIds: rows.map((row) => row.id), priceOverrides });
  } catch (error) {
    console.error("Load store assignments failed:", error);
    return c.json({ success: false, error: "Unable to load assigned products." }, 500);
  }
});

storesService.get("/:id", accountAuthMiddleware, async (c) => {
  try {
    if (!(await canAccessStore(c, c.req.param("id")))) return c.json({ success: false, error: "Forbidden." }, 403);
    const store = await getStore(c.env.DB, c.req.param("id"));
    if (!store) return c.json({ success: false, error: "Store not found." }, 404);
    return c.json({ success: true, data: store });
  } catch (error) {
    console.error("Load store failed:", error);
    return c.json({ success: false, error: "Unable to load store." }, 500);
  }
});

storesService.patch("/:id", accountAuthMiddleware, async (c) => {
  try {
    if (!(await canAccessStore(c, c.req.param("id")))) return c.json({ success: false, error: "Forbidden." }, 403);
    const id = c.req.param("id");
    const current = await getStore(c.env.DB, id);
    if (!current) return c.json({ success: false, error: "Store not found." }, 404);
    const body = await c.req.json<Record<string, unknown>>();
    const name = body.name === undefined ? String(current.name ?? "MEO Store") : clean(body.name);
    const niche = body.niche === undefined ? String(current.niche ?? "General") : (clean(body.niche) || "General");
    const domain = body.domain === undefined ? (current.domain ?? null) : (clean(body.domain) || null);
    const status = normalizeStatus(body.status, normalizeStatus(current.status) ?? "Draft");
    if (!name) return c.json({ success: false, error: "A store name is required." }, 400);
    if (!status) return c.json({ success: false, error: "Invalid store status." }, 400);
    if (id === "default" && status === "Archived") return c.json({ success: false, error: "The default store cannot be archived." }, 400);
    const now = new Date().toISOString();
    const update = await c.env.DB.prepare(
      "UPDATE stores SET name=?, niche=?, domain=?, status=?, updated_at=? WHERE id=?",
    ).bind(name, niche, domain, status, now, id).run();
    if (!update.success) throw new Error(update.error || "Store update failed.");

    // The existing store_config table owns storefront description and branding.
    if (body.description !== undefined) {
      const config = await c.env.DB.prepare("SELECT id FROM store_config WHERE id=?").bind(id).first<{ id: string }>();
      if (config) {
        const configUpdate = await c.env.DB.prepare("UPDATE store_config SET name=?, description=?, updated_at=? WHERE id=?")
          .bind(name, clean(body.description), now, id).run();
        if (!configUpdate.success) throw new Error(configUpdate.error || "Store description update failed.");
      }
    }

    if (Array.isArray(body.productIds)) {
      const ids = [...new Set(body.productIds.filter((value): value is string => typeof value === "string" && value.trim().length > 0).map((value) => value.trim()))];
      const statements = [c.env.DB.prepare("DELETE FROM store_products WHERE store_id=?").bind(id)];
      for (const productId of ids) {
        statements.push(c.env.DB.prepare("INSERT INTO store_products (store_id, product_id, created_at) VALUES (?, ?, ?)").bind(id, productId, now));
      }
      const results = await c.env.DB.batch(statements);
      if (results.some((result) => !result.success)) throw new Error("Unable to save product assignments. Check that every selected product exists.");
    }

    const updated = await getStore(c.env.DB, id);
    return c.json({ success: true, data: updated });
  } catch (error) {
    console.error("Update store failed:", error);
    return c.json({ success: false, error: error instanceof Error ? error.message : "Unable to update store." }, 500);
  }
});

storesService.put("/:id/products", accountAuthMiddleware, async (c) => {
  try {
    if (!(await canAccessStore(c, c.req.param("id")))) return c.json({ success: false, error: "Forbidden." }, 403);
    const id = c.req.param("id");
    if (!(await getStore(c.env.DB, id))) return c.json({ success: false, error: "Store not found." }, 404);
    const body = await c.req.json<{ productIds?: unknown }>();
    if (!Array.isArray(body.productIds) || !body.productIds.every((value) => typeof value === "string")) return c.json({ success: false, error: "productIds must be an array of product IDs." }, 400);
    const ids = [...new Set(body.productIds.map((value) => String(value).trim()).filter(Boolean))];
    const now = new Date().toISOString();
    const statements = [c.env.DB.prepare("DELETE FROM store_products WHERE store_id=?").bind(id)];
    for (const productId of ids) statements.push(c.env.DB.prepare("INSERT INTO store_products (store_id, product_id, created_at) VALUES (?, ?, ?)").bind(id, productId, now));
    const results = await c.env.DB.batch(statements);
    if (results.some((result) => !result.success)) throw new Error("Unable to save product assignments.");
    return c.json({ success: true, data: { storeId: id, productIds: ids } });
  } catch (error) {
    console.error("Save store assignments failed:", error);
    return c.json({ success: false, error: error instanceof Error ? error.message : "Unable to save product assignments." }, 500);
  }
});

storesService.delete("/:id", accountAuthMiddleware, async (c) => {
  try {
    if (!(await canAccessStore(c, c.req.param("id")))) return c.json({ success: false, error: "Forbidden." }, 403);
    const id = c.req.param("id");
    if (id === "default") return c.json({ success: false, error: "The default store cannot be archived." }, 400);
    if (!(await getStore(c.env.DB, id))) return c.json({ success: false, error: "Store not found." }, 404);
    const now = new Date().toISOString();
    const archived = await c.env.DB.prepare("UPDATE stores SET status='Archived', updated_at=? WHERE id=?").bind(now, id).run();
    if (!archived.success) throw new Error(archived.error || "Unable to archive store.");
    await c.env.DB.prepare("INSERT INTO store_registry_metadata (store_id, archived, updated_at) VALUES (?, 1, ?) ON CONFLICT(store_id) DO UPDATE SET archived=1, updated_at=excluded.updated_at").bind(id, now).run();
    return c.json({ success: true, message: "Store archived successfully." });
  } catch (error) {
    console.error("Archive store failed:", error);
    return c.json({ success: false, error: error instanceof Error ? error.message : "Unable to archive store." }, 500);
  }
});

export default storesService;
