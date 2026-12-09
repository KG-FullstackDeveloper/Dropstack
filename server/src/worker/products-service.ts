import { Hono } from "hono";
import type { WorkerEnvironment, ProductRecord } from "./types";
import { accountAuthMiddleware, workerAuthMiddleware, customerAuthMiddleware } from "./auth";
import { parseJson } from "./db";
import { ensureOwnerStore } from "./stores-service";

const productsService = new Hono<WorkerEnvironment>();

function cleanString(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value).trim();
}

function nullableString(value: unknown): string | null {
  const text = cleanString(value);
  return text.length > 0 ? text : null;
}

function numberValue(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  const text = cleanString(value);
  if (!text) {
    return fallback;
  }

  const parsed = Number(text.replace(/,/g, "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function integerValue(value: unknown, fallback = 0): number {
  return Math.max(0, Math.round(numberValue(value, fallback)));
}

function parseProductImages(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => cleanString(item)).filter(Boolean);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];

    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => cleanString(item)).filter(Boolean);
      }
    } catch {
      // Fall through to plain string handling below.
    }

    return trimmed
      .split(/[|;\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return [];
}

function rejectLegacyDataUpload(
  value: unknown,
  fieldLabel: string,
): string | null {
  if (typeof value !== "string" || !value.startsWith("data:")) {
    return null;
  }

  return `Direct ${fieldLabel} uploads are blocked. Please upload through Cloudinary and store the Cloudinary URL instead.`;
}

function validateProductMedia(body: Record<string, unknown>): string | null {
  const requiredChecks = [
    [body.image_url ?? body.imageUrl, "product image"],
    [body.video_url ?? body.videoUrl, "product video"],
    [body.images ?? body.imageUrls ?? body.gallery, "product gallery image"],
  ] as const;

  for (const [value, label] of requiredChecks) {
    const directUpload = rejectLegacyDataUpload(value, label);
    if (directUpload) {
      return directUpload;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        const nestedError = rejectLegacyDataUpload(item, label);
        if (nestedError) {
          return nestedError;
        }
      }
    }

    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const nestedError = rejectLegacyDataUpload(item, label);
            if (nestedError) {
              return nestedError;
            }
          }
        }
      } catch {
        // Ignore non-JSON strings; direct data URLs are already checked above.
      }
    }
  }

  return null;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 180);
}

async function generateUniqueSlug(
  database: WorkerEnvironment["Bindings"]["DB"],
  name: string,
  requestedSlug?: string | null,
  ignoreId?: string,
): Promise<string> {
  const base = slugify(requestedSlug || name) || `product-${Date.now()}`;

  let slug = base;
  let counter = 2;

  while (true) {
    const existing = await database
      .prepare(
        `SELECT id FROM products WHERE slug = ?${ignoreId ? " AND id != ?" : ""} LIMIT 1`,
      )
      .bind(...(ignoreId ? [slug, ignoreId] : [slug]))
      .first<{ id: string }>();

    if (!existing) {
      return slug;
    }

    slug = `${base}-${counter}`;
    counter += 1;
  }
}

function publicProduct(product: ProductRecord) {
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    price: product.price,
    currency: product.currency,
    sku: product.sku,
    category: product.category,
    image: product.image,
    image_url: product.image ?? null,
    images: parseJson(product.images, []),
    video_url: product.video_url ?? null,
    variants: parseJson(product.variants, []),
    stock: product.stock,
    active: Boolean(product.active),
    store_id: product.store_id,
    created_at: product.created_at,
    updated_at: product.updated_at,
  };
}

const globalProductsQuery = `
  SELECT p.*
  FROM products p
  WHERE p.active = 1
    AND p.store_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM store_products sp
      WHERE sp.product_id = p.id
    )
`;

// GET /api/products — public global catalogue.
productsService.get("/", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      `${globalProductsQuery}
       ORDER BY p.created_at DESC`,
    ).all<ProductRecord>();

    if (!result.success) {
      throw new Error(result.error || "Product query failed.");
    }

    return c.json({
      success: true,
      data: (result.results ?? []).map(publicProduct),
    });
  } catch (error) {
    console.error("Worker product list failed:", error);
    return c.json({ success: false, error: "Unable to load products." }, 500);
  }
});

// GET /api/products/slug/:slug
productsService.get("/slug/:slug", async (c) => {
  try {
    const product = await c.env.DB.prepare(
      `${globalProductsQuery}
       AND p.slug = ?
       LIMIT 1`,
    )
      .bind(c.req.param("slug"))
      .first<ProductRecord>();

    if (!product) {
      return c.json({ success: false, error: "Product not found." }, 404);
    }

    return c.json({ success: true, data: publicProduct(product) });
  } catch (error) {
    console.error("Worker product lookup failed:", error);
    return c.json(
      { success: false, error: "Unable to load this product." },
      500,
    );
  }
});

// GET /api/products/all — admin product catalog.
productsService.get("/all", accountAuthMiddleware, async (c) => {
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    const customerId = c.get("customerId");
    const result = (role === "customer" || role === "store_owner") && customerId
      ? await c.env.DB.prepare(
          `SELECT DISTINCT p.* FROM products p
           WHERE EXISTS (
             SELECT 1 FROM stores s
             WHERE s.owner_customer_id = ?
               AND (p.store_id = s.id OR EXISTS (
                 SELECT 1 FROM store_products sp WHERE sp.store_id=s.id AND sp.product_id=p.id
               ))
           ) ORDER BY p.created_at DESC`,
        ).bind(customerId).all<ProductRecord>()
      : role === "platform_owner"
        ? await c.env.DB.prepare("SELECT * FROM products ORDER BY created_at DESC").all<ProductRecord>()
        : null;
    if (!result) return c.json({ success: false, error: "Product access is not available for this account." }, 403);

    if (!result.success) {
      throw new Error(result.error || "Admin product query failed.");
    }

    return c.json({
      success: true,
      data: (result.results ?? []).map((product) => ({
        ...publicProduct(product),
        supplier_cost: product.supplier_cost ?? 0,
        shipping_cost: product.shipping_cost ?? 0,
        other_cost: product.other_cost ?? 0,
      })),
    });
  } catch (error) {
    console.error("Worker admin product list failed:", error);
    return c.json(
      { success: false, error: "Unable to load admin products." },
      500,
    );
  }
});

// GET /api/products/admin/all — platform-owner catalogue.
productsService.get("/admin/all", workerAuthMiddleware, async (c) => {
  try {
    if (c.get("adminRole") !== "platform_owner") {
      return c.json(
        { success: false, error: "Platform-owner access required." },
        403,
      );
    }

    const result = await c.env.DB.prepare(
      "SELECT * FROM products ORDER BY created_at DESC",
    ).all<ProductRecord>();

    if (!result.success) {
      throw new Error(result.error || "Admin product query failed.");
    }

    return c.json({
      success: true,
      data: (result.results ?? []).map((product) => ({
        ...publicProduct(product),
        supplier_cost: product.supplier_cost ?? 0,
        shipping_cost: product.shipping_cost ?? 0,
        other_cost: product.other_cost ?? 0,
      })),
    });
  } catch (error) {
    console.error("Worker admin product list failed:", error);
    return c.json(
      { success: false, error: "Unable to load admin products." },
      500,
    );
  }
});

// GET /api/products/admin/mine — merchant's assigned store products.
productsService.get("/admin/mine", customerAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");

    if (!customerId) {
      return c.json(
        { success: false, error: "Merchant authentication is required." },
        401,
      );
    }

    const result = await c.env.DB.prepare(
      `SELECT DISTINCT p.*
       FROM products p
       INNER JOIN (
         SELECT id AS store_id
         FROM stores
         WHERE owner_customer_id = ?
       ) owned ON (
         p.store_id = owned.store_id
         OR EXISTS (
           SELECT 1
           FROM store_products sp
           WHERE sp.product_id = p.id
             AND sp.store_id = owned.store_id
         )
       )
       ORDER BY p.created_at DESC`,
    )
      .bind(customerId)
      .all<ProductRecord>();

    if (!result.success) {
      throw new Error(result.error || "Merchant product query failed.");
    }

    return c.json({
      success: true,
      data: (result.results ?? []).map((product) => ({
        ...publicProduct(product),
        supplier_cost: product.supplier_cost ?? 0,
        shipping_cost: product.shipping_cost ?? 0,
        other_cost: product.other_cost ?? 0,
      })),
    });
  } catch (error) {
    console.error("Worker merchant product list failed:", error);
    return c.json(
      { success: false, error: "Unable to load your products." },
      500,
    );
  }
});

productsService.post("/", accountAuthMiddleware, async (c) => {
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const role = String(c.get("adminRole") || "").toLowerCase();
    if (role === "customer" || role === "store_owner") {
      const customerId = c.get("customerId");
      if (!customerId) return c.json({ success: false, error: "Merchant authentication is required." }, 401);
      await ensureOwnerStore(c, customerId);
      const ownedStore = await c.env.DB.prepare(
        "SELECT id FROM stores WHERE owner_customer_id=? ORDER BY created_at ASC LIMIT 1",
      ).bind(customerId).first<{ id: string }>();
      if (!ownedStore) return c.json({ success: false, error: "Activate your Dropship workspace before adding products." }, 403);
      body.store_id = ownedStore.id;
    } else if (role !== "platform_owner") {
      return c.json({ success: false, error: "Product management access is not available for this account." }, 403);
    }

    const mediaError = validateProductMedia(body);
    if (mediaError) {
      return c.json({ success: false, error: mediaError }, 400);
    }

    const name = cleanString(body.name) || cleanString(body.title);
    const description =
      cleanString(body.description) ||
      cleanString(body.bodyHtml) ||
      cleanString(body.body);
    const price = numberValue(
      body.price ?? body.retail_price ?? body.variant_price,
      0,
    );

    if (!name) {
      return c.json(
        { success: false, error: "Product name/title is required." },
        400,
      );
    }

    if (!description) {
      return c.json(
        { success: false, error: "Product description is required." },
        400,
      );
    }

    if (price <= 0) {
      return c.json(
        { success: false, error: "Product price must be greater than 0." },
        400,
      );
    }

    const slug = await generateUniqueSlug(
      c.env.DB,
      name,
      nullableString(body.slug) || nullableString(body.handle),
    );

    const imageUrl =
      nullableString(body.image_url) ||
      nullableString(body.imageUrl) ||
      parseProductImages(body.images ?? body.imageUrls ?? body.gallery)[0] ||
      null;

    const images = parseProductImages(
      body.images ?? body.imageUrls ?? body.gallery,
    );

    const productId = nullableString(body.id) || crypto.randomUUID();
    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO products (
        id, name, slug, sku, description, category, price, currency,
        image, images, video_url, supplier_name, supplier_product_id,
        warehouse_country, processing_time, delivery_time, supplier_cost,
        shipping_cost, other_cost, profit_per_unit, profit_margin, stock,
        low_stock_threshold, variants, active, created_at, updated_at, store_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        productId,
        name,
        slug,
        nullableString(body.sku) || nullableString(body.variant_sku),
        description,
        cleanString(body.category) || cleanString(body.type) || "General",
        price,
        cleanString(body.currency) || "USD",
        imageUrl,
        JSON.stringify(images),
        nullableString(body.video_url) || nullableString(body.videoUrl),
        nullableString(body.supplier_name) || nullableString(body.vendor),
        nullableString(body.supplier_product_id),
        nullableString(body.warehouse_country),
        nullableString(body.processing_time),
        nullableString(body.delivery_time),
        numberValue(body.supplier_cost ?? body.wholesale_cost, 0),
        numberValue(body.shipping_cost, 0),
        numberValue(body.other_cost, 0),
        price -
          (numberValue(body.supplier_cost ?? body.wholesale_cost, 0) +
            numberValue(body.shipping_cost, 0) +
            numberValue(body.other_cost, 0)),
        price > 0
          ? ((price -
              (numberValue(body.supplier_cost ?? body.wholesale_cost, 0) +
                numberValue(body.shipping_cost, 0) +
                numberValue(body.other_cost, 0))) /
              price) *
              100
          : 0,
        integerValue(body.stock ?? body.inventory_quantity, 0),
        integerValue(body.low_stock_threshold, 0),
        JSON.stringify(Array.isArray(body.variants) ? body.variants : []),
        Number(Boolean(body.active ?? body.status ?? true)),
        now,
        now,
        nullableString(body.store_id),
      )
      .run();

    const saved = await c.env.DB.prepare(
      "SELECT * FROM products WHERE id = ? LIMIT 1",
    )
      .bind(productId)
      .first<ProductRecord>();

    if (!saved) {
      return c.json(
        { success: false, error: "Product could not be created." },
        500,
      );
    }

    return c.json(
      {
        success: true,
        data: publicProduct(saved),
        message: "Product created successfully.",
      },
      201,
    );
  } catch (error) {
    console.error("Worker product creation failed:", error);
    return c.json(
      {
        success: false,
        error: "Unable to create product.",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// GET /api/products/:id — public global product details.
productsService.get("/:id", async (c) => {
  try {
    const product = await c.env.DB.prepare(
      `${globalProductsQuery}
       AND p.id = ?
       LIMIT 1`,
    )
      .bind(c.req.param("id"))
      .first<ProductRecord>();

    if (!product) {
      return c.json({ success: false, error: "Product not found." }, 404);
    }

    return c.json({ success: true, data: publicProduct(product) });
  } catch (error) {
    console.error("Worker product lookup failed:", error);
    return c.json(
      { success: false, error: "Unable to load this product." },
      500,
    );
  }
});

productsService.patch("/:id", accountAuthMiddleware, async (c) => {
  try {
    const id = c.req.param("id");
    const role = String(c.get("adminRole") || "").toLowerCase();
    const existing = await c.env.DB.prepare(
      "SELECT * FROM products WHERE id = ? LIMIT 1",
    )
      .bind(id)
      .first<ProductRecord>();

    if (!existing) {
      return c.json({ success: false, error: "Product not found." }, 404);
    }
    if (role === "customer" || role === "store_owner") {
      const customerId = c.get("customerId");
      const owned = customerId ? await c.env.DB.prepare(
        `SELECT p.id FROM products p WHERE p.id=? AND (
          EXISTS (SELECT 1 FROM stores s WHERE s.id=p.store_id AND s.owner_customer_id=?)
          OR EXISTS (SELECT 1 FROM store_products sp INNER JOIN stores s ON s.id=sp.store_id
                     WHERE sp.product_id=p.id AND s.owner_customer_id=?)
        ) LIMIT 1`,
      ).bind(id, customerId, customerId).first<{ id: string }>() : null;
      if (!owned) return c.json({ success: false, error: "You cannot edit a product outside your store." }, 403);
    } else if (role !== "platform_owner") {
      return c.json({ success: false, error: "Product management access is not available for this account." }, 403);
    }

    const body = (await c.req.json()) as Record<string, unknown>;
    const mediaError = validateProductMedia(body);
    if (mediaError) {
      return c.json({ success: false, error: mediaError }, 400);
    }

    const name =
      cleanString(body.name) || cleanString(body.title) || existing.name;
    const description =
      cleanString(body.description) ||
      cleanString(body.bodyHtml) ||
      cleanString(body.body) ||
      existing.description;
    const price =
      typeof body.price !== "undefined"
        ? numberValue(body.price)
        : existing.price;

    if (!name) {
      return c.json(
        { success: false, error: "Product name/title is required." },
        400,
      );
    }

    if (!description) {
      return c.json(
        { success: false, error: "Product description is required." },
        400,
      );
    }

    if (price <= 0) {
      return c.json(
        { success: false, error: "Product price must be greater than 0." },
        400,
      );
    }

    const images = parseProductImages(
      body.images ?? body.imageUrls ?? body.gallery,
    );
    const imageUrl =
      nullableString(body.image_url) ||
      nullableString(body.imageUrl) ||
      images[0] ||
      existing.image ||
      null;

    const slug = await generateUniqueSlug(
      c.env.DB,
      name,
      nullableString(body.slug) || nullableString(body.handle) || existing.slug,
      id,
    );

    const supplierCost = numberValue(
      body.supplier_cost ?? body.wholesale_cost ?? existing.supplier_cost,
      0,
    );
    const shippingCost = numberValue(
      body.shipping_cost ?? existing.shipping_cost,
      0,
    );
    const otherCost = numberValue(body.other_cost ?? existing.other_cost, 0);
    const profit = price - supplierCost - shippingCost - otherCost;
    const margin = price > 0 ? (profit / price) * 100 : 0;

    await c.env.DB.prepare(
      `UPDATE products SET
        name = ?, slug = ?, sku = ?, description = ?, category = ?, price = ?, currency = ?,
        image = ?, images = ?, video_url = ?, supplier_name = ?, supplier_product_id = ?,
        warehouse_country = ?, processing_time = ?, delivery_time = ?, supplier_cost = ?,
        shipping_cost = ?, other_cost = ?, profit_per_unit = ?, profit_margin = ?, stock = ?,
        low_stock_threshold = ?, variants = ?, active = ?, updated_at = ?, store_id = ?
      WHERE id = ?`,
    )
      .bind(
        name,
        slug,
        nullableString(body.sku) ||
          nullableString(body.variant_sku) ||
          existing.sku ||
          null,
        description,
        cleanString(body.category) ||
          cleanString(body.type) ||
          existing.category ||
          "General",
        price,
        cleanString(body.currency) || existing.currency || "USD",
        imageUrl,
        JSON.stringify(images),
        nullableString(body.video_url) ||
          nullableString(body.videoUrl) ||
          existing.video_url ||
          null,
        nullableString(body.supplier_name) ||
          nullableString(body.vendor) ||
          existing.supplier_name ||
          null,
        nullableString(body.supplier_product_id) ||
          existing.supplier_product_id ||
          null,
        nullableString(body.warehouse_country) ||
          existing.warehouse_country ||
          null,
        nullableString(body.processing_time) ||
          existing.processing_time ||
          null,
        nullableString(body.delivery_time) || existing.delivery_time || null,
        supplierCost,
        shippingCost,
        otherCost,
        profit,
        margin,
        integerValue(body.stock ?? existing.stock, 0),
        integerValue(
          body.low_stock_threshold ?? existing.low_stock_threshold,
          0,
        ),
        JSON.stringify(
          Array.isArray(body.variants)
            ? body.variants
            : parseJson(existing.variants, []),
        ),
        Number(Boolean(body.active ?? existing.active ?? true)),
        new Date().toISOString(),
        role === "customer" || role === "store_owner"
          ? existing.store_id || null
          : nullableString(body.store_id) || existing.store_id || null,
        id,
      )
      .run();

    const updated = await c.env.DB.prepare(
      "SELECT * FROM products WHERE id = ? LIMIT 1",
    )
      .bind(id)
      .first<ProductRecord>();

    if (!updated) {
      return c.json(
        { success: false, error: "Product not found after update." },
        404,
      );
    }

    return c.json({
      success: true,
      data: publicProduct(updated),
      message: "Product updated successfully.",
    });
  } catch (error) {
    console.error("Worker product update failed:", error);
    return c.json(
      {
        success: false,
        error: "Unable to update product.",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

productsService.delete("/:id", accountAuthMiddleware, async (c) => {
  try {
    const id = c.req.param("id");
    const role = String(c.get("adminRole") || "").toLowerCase();
    const existing = await c.env.DB.prepare("SELECT id FROM products WHERE id=? LIMIT 1")
      .bind(id).first<{ id: string }>();
    if (!existing) return c.json({ success: false, error: "Product not found." }, 404);
    if (role === "customer" || role === "store_owner") {
      const customerId = c.get("customerId");
      const owned = customerId ? await c.env.DB.prepare(
        `SELECT p.id FROM products p WHERE p.id=? AND (
          EXISTS (SELECT 1 FROM stores s WHERE s.id=p.store_id AND s.owner_customer_id=?)
          OR EXISTS (SELECT 1 FROM store_products sp INNER JOIN stores s ON s.id=sp.store_id
                     WHERE sp.product_id=p.id AND s.owner_customer_id=?)
        ) LIMIT 1`,
      ).bind(id, customerId, customerId).first<{ id: string }>() : null;
      if (!owned) return c.json({ success: false, error: "You cannot delete a product outside your store." }, 403);
    } else if (role !== "platform_owner") {
      return c.json({ success: false, error: "Product management access is not available for this account." }, 403);
    }
    const result = await c.env.DB.prepare("DELETE FROM products WHERE id = ?")
      .bind(id)
      .run();

    if (!result.success || Number(result.meta?.changes ?? 0) === 0) {
      return c.json({ success: false, error: "Product not found." }, 404);
    }

    return c.json({ success: true, message: "Product deleted successfully." });
  } catch (error) {
    console.error("Worker product delete failed:", error);
    return c.json({ success: false, error: "Unable to delete product." }, 500);
  }
});

export default productsService;
