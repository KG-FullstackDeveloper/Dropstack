import { Hono } from "hono";
import {
  deleteProductRecord,
  getActiveGlobalProducts,
  getAllProducts,
  getProductById,
  getProductBySlug,
  insertProduct,
  updateProductRecord,
} from "../data/store";
import { db } from "../database/db";
import { createId } from "../utils/id";
import type { Product, ProductVariant } from "../types/product";
import { authMiddleware } from "../middleware/auth";

const products = new Hono();

function accountRole(c: any): string {
  return String(c.get("adminRole") || "store_owner").trim().toLowerCase();
}

function canManageProduct(c: any, productId: string): boolean {
  const role = accountRole(c);
  if (role === "platform_owner") return true;
  if (role === "customer") {
    const customerId = String(c.get("customerId") || "").trim();
    return Boolean(customerId && db.prepare(`
      SELECT 1 FROM products p
      INNER JOIN stores s ON s.id = p.store_id
      WHERE p.id = ? AND s.owner_customer_id = ? LIMIT 1
    `).get(productId, customerId));
  }
  return Boolean(db.prepare(
    "SELECT 1 FROM products WHERE id = ? AND store_id IS NULL LIMIT 1",
  ).get(productId));
}

function isPublicGlobalProduct(product: Product): boolean {
  if ("store_id" in product && product.store_id) return false;

  return !db
    .prepare(
      `
    SELECT 1
    FROM store_products
    WHERE product_id = ?
    LIMIT 1
  `,
    )
    .get(product.id);
}

function serializePublicProduct(product: Product) {
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    category: product.category,
    price: product.price,
    currency: product.currency,
    image_url: product.image_url,
    images: product.images,
    video_url: product.video_url,
    processing_time: product.processing_time,
    delivery_time: product.delivery_time,
    stock: product.stock,
    variants: (product.variants ?? []).map((variant) => ({
      id: variant.id,
      name: variant.name,
      value: variant.value,
      price: variant.price,
      stock: variant.stock,
    })),
    active: product.active,
  };
}

/* -------------------------------------------------------------------------- */
/* VALIDATION                                                                 */
/* -------------------------------------------------------------------------- */

function rejectLegacyDataUpload(
  value: unknown,
  fieldLabel: string,
): string | null {
  if (typeof value !== "string" || !value.startsWith("data:")) {
    return null;
  }

  return `Direct ${fieldLabel} uploads are blocked. Please upload through Cloudinary and store the Cloudinary URL instead.`;
}

function validateCloudinaryMediaInput(
  value: unknown,
  fieldLabel: string,
): string | null {
  const directUploadError = rejectLegacyDataUpload(value, fieldLabel);
  if (directUploadError) {
    return directUploadError;
  }

  if (typeof value !== "string") {
    return null;
  }

  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const nestedError = rejectLegacyDataUpload(item, fieldLabel);
        if (nestedError) {
          return nestedError;
        }
      }
    }
  } catch {
    // Plain string values are already checked above; JSON arrays are validated.
  }

  return null;
}

function validateCloudinaryMediaCollection(
  value: unknown,
  fieldLabel: string,
): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const itemError = rejectLegacyDataUpload(item, fieldLabel);
      if (itemError) {
        return itemError;
      }
    }
    return null;
  }

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return validateCloudinaryMediaCollection(parsed, fieldLabel);
      }
    } catch {
      // String values are handled below.
    }

    return rejectLegacyDataUpload(value, fieldLabel);
  }

  return null;
}

function cleanString(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  return String(value).trim();
}

function nullableString(value: unknown): string | null {
  const result = cleanString(value);
  return result.length > 0 ? result : null;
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

function booleanValue(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") {
    return value;
  }

  const text = cleanString(value).toLowerCase();

  if (!text) {
    return fallback;
  }

  if (
    [
      "false",
      "0",
      "no",
      "off",
      "inactive",
      "disabled",
      "draft",
      "archived",
    ].includes(text)
  ) {
    return false;
  }

  if (
    ["true", "1", "yes", "on", "active", "enabled", "published"].includes(text)
  ) {
    return true;
  }

  return fallback;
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

async function createUniqueSlug(
  name: string,
  requestedSlug?: string | null,
  ignoreId?: string,
): Promise<string> {
  const base = slugify(requestedSlug || name) || `product-${Date.now()}`;

  let slug = base;
  let counter = 2;

  while (true) {
    const existing = await getProductBySlug(slug);

    if (!existing || existing.id === ignoreId) {
      return slug;
    }

    slug = `${base}-${counter}`;
    counter += 1;
  }
}

function calculateFinancials(
  price: number,
  supplierCost: number,
  shippingCost: number,
  otherCost: number,
) {
  const totalCost = supplierCost + shippingCost + otherCost;
  const profit = price - totalCost;
  const margin = price > 0 ? (profit / price) * 100 : 0;

  return { profit, margin };
}

/* -------------------------------------------------------------------------- */
/* IMAGE NORMALIZATION                                                        */
/* -------------------------------------------------------------------------- */

function normalizeImages(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(cleanString).filter(Boolean);
  }

  const text = cleanString(value);

  if (!text) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(text);

    if (Array.isArray(parsed)) {
      return parsed.map(cleanString).filter(Boolean);
    }

    if (typeof parsed === "string" && parsed.trim()) {
      return [parsed.trim()];
    }
  } catch {
    // The value may be a plain URL or a delimited list of URLs.
  }

  return text
    .split(/[|;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/* -------------------------------------------------------------------------- */
/* VARIANT NORMALIZATION                                                      */
/* -------------------------------------------------------------------------- */

function normalizeVariants(value: unknown): ProductVariant[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item): ProductVariant | null => {
      if (!item || typeof item !== "object") {
        return null;
      }

      const variant = item as Record<string, unknown>;

      return {
        id:
          typeof variant.id === "string" && variant.id.trim()
            ? variant.id.trim()
            : createId("variant"),

        name: cleanString(variant.name),
        value: cleanString(variant.value),

        price:
          variant.price === undefined ||
          variant.price === null ||
          variant.price === ""
            ? ""
            : String(variant.price),

        sku:
          variant.sku === undefined || variant.sku === null
            ? ""
            : String(variant.sku).trim(),

        stock:
          variant.stock === undefined ||
          variant.stock === null ||
          variant.stock === ""
            ? "0"
            : String(variant.stock),
      };
    })
    .filter((variant): variant is ProductVariant => variant !== null);
}

/* -------------------------------------------------------------------------- */
/* OPTIONAL CJ PRODUCT METADATA                                               */
/* -------------------------------------------------------------------------- */

/*
 * The database migration adds videos, dimensions, weight and cj_metadata.
 * These values are stored in the database without adding unsupported fields
 * to the existing Product TypeScript interface.
 */

function normalizeStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(cleanString).filter(Boolean);
  }

  if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);

      if (Array.isArray(parsed)) {
        return parsed.map(cleanString).filter(Boolean);
      }
    } catch {
      return [value.trim()];
    }
  }

  return [];
}

function normalizeObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Invalid JSON is ignored; the database receives an empty object.
    }
  }

  return {};
}

function saveExtendedMetadata(
  productId: string,
  input: Record<string, unknown>,
  existing?: Product,
): void {
  const metadataKeys = ["videos", "dimensions", "weight", "cj_metadata"];

  const hasMetadataInput = metadataKeys.some((key) => input[key] !== undefined);

  if (!hasMetadataInput && !existing) {
    return;
  }

  const videos = normalizeStringArray(
    input.videos ??
      (input.video_url || input.videoUrl
        ? [input.video_url ?? input.videoUrl]
        : []),
  );

  const dimensions = normalizeObject(input.dimensions);

  const weightValue =
    input.weight === undefined ? null : numberValue(input.weight, 0);

  const cjMetadata = normalizeObject(input.cj_metadata);

  /*
   * Check column availability so this route can provide a clear error if the
   * expected database migration has not been applied.
   */
  const columns = db.prepare("PRAGMA table_info(products)").all() as Array<{
    name: string;
  }>;

  const availableColumns = new Set(columns.map((column) => column.name));

  for (const column of metadataKeys) {
    if (!availableColumns.has(column)) {
      throw new Error(
        `Database migration missing products.${column}. Apply the products metadata migration first.`,
      );
    }
  }

  db.prepare(
    `
      UPDATE products
      SET
        videos = ?,
        dimensions = ?,
        weight = ?,
        cj_metadata = ?
      WHERE id = ?
    `,
  ).run(
    JSON.stringify(videos),
    JSON.stringify(dimensions),
    weightValue,
    JSON.stringify(cjMetadata),
    productId,
  );
}

/* -------------------------------------------------------------------------- */
/* PRODUCT BUILDER                                                            */
/* -------------------------------------------------------------------------- */

function buildProduct(
  input: Record<string, unknown>,
  existing?: Product,
): Product {
  const name =
    cleanString(input.name) || cleanString(input.title) || existing?.name || "";

  const description =
    cleanString(input.description) ||
    cleanString(input.bodyHtml) ||
    cleanString(input.body) ||
    existing?.description ||
    "";

  const category =
    cleanString(input.category) ||
    cleanString(input.type) ||
    existing?.category ||
    "General";

  const price =
    input.price !== undefined
      ? numberValue(input.price)
      : input.retail_price !== undefined
        ? numberValue(input.retail_price)
        : (existing?.price ?? 0);

  const supplierCost =
    input.supplier_cost !== undefined
      ? numberValue(input.supplier_cost)
      : input.wholesale_cost !== undefined
        ? numberValue(input.wholesale_cost)
        : (existing?.supplier_cost ?? 0);

  const shippingCost =
    input.shipping_cost !== undefined
      ? numberValue(input.shipping_cost)
      : (existing?.shipping_cost ?? 0);

  const otherCost =
    input.other_cost !== undefined
      ? numberValue(input.other_cost)
      : (existing?.other_cost ?? 0);

  const financials = calculateFinancials(
    price,
    supplierCost,
    shippingCost,
    otherCost,
  );

  // Preserve the full image gallery and keep the main image synchronized.
  const images =
    input.images !== undefined
      ? normalizeImages(input.images)
      : input.image_url !== undefined
        ? normalizeImages(input.image_url)
        : input.imageUrl !== undefined
          ? normalizeImages(input.imageUrl)
          : (existing?.images ?? []);

  const imageUrl =
    cleanString(input.image_url) ||
    cleanString(input.imageUrl) ||
    images[0] ||
    existing?.image_url ||
    null;

  const variants =
    input.variants !== undefined
      ? normalizeVariants(input.variants)
      : (existing?.variants ?? []);

  const stock =
    input.stock !== undefined
      ? integerValue(input.stock)
      : input.inventory_quantity !== undefined
        ? integerValue(input.inventory_quantity)
        : (existing?.stock ?? 0);

  const lowStockThreshold =
    input.low_stock_threshold !== undefined
      ? integerValue(input.low_stock_threshold)
      : (existing?.low_stock_threshold ?? 0);

  const activeValue =
    input.active !== undefined
      ? booleanValue(input.active)
      : input.status !== undefined
        ? booleanValue(input.status)
        : existing
          ? existing.active === 1
          : true;

  return {
    id: existing?.id || cleanString(input.id) || createId("product"),

    name,

    slug:
      existing?.slug ||
      cleanString(input.slug) ||
      cleanString(input.handle) ||
      slugify(name),

    sku:
      nullableString(input.sku) ||
      nullableString(input.variant_sku) ||
      existing?.sku ||
      null,

    description,
    category,
    price,

    currency: cleanString(input.currency) || existing?.currency || "USD",

    image_url: imageUrl,
    images,

    video_url:
      nullableString(input.video_url) ||
      nullableString(input.videoUrl) ||
      existing?.video_url ||
      null,

    supplier_name:
      nullableString(input.supplier_name) ||
      nullableString(input.vendor) ||
      existing?.supplier_name ||
      null,

    supplier_product_id:
      nullableString(input.supplier_product_id) ||
      existing?.supplier_product_id ||
      null,

    warehouse_country:
      nullableString(input.warehouse_country) ||
      existing?.warehouse_country ||
      null,

    processing_time:
      nullableString(input.processing_time) ||
      existing?.processing_time ||
      null,

    delivery_time:
      nullableString(input.delivery_time) || existing?.delivery_time || null,

    supplier_cost: supplierCost,
    shipping_cost: shippingCost,
    other_cost: otherCost,

    profit_per_unit: financials.profit,
    profit_margin: financials.margin,

    stock,
    low_stock_threshold: lowStockThreshold,
    variants,

    active: activeValue ? 1 : 0,

    created_at:
      existing?.created_at ||
      cleanString(input.created_at) ||
      new Date().toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* DATABASE ERROR                                                             */
/* -------------------------------------------------------------------------- */

function getDatabaseErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }

  return String(error);
}

/* -------------------------------------------------------------------------- */
/* PUBLIC PRODUCT ROUTES                                                      */
/* -------------------------------------------------------------------------- */

products.get("/", async (c) => {
  try {
    const items = getActiveGlobalProducts().map(serializePublicProduct);

    return c.json({
      success: true,
      data: items,
    });
  } catch (error) {
    console.error("Get active products error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to load products.",
      },
      500,
    );
  }
});

products.get("/all", authMiddleware, async (c) => {
  try {
    const allItems = await getAllProducts();
    const role = accountRole(c);
    const customerId = String(c.get("customerId") || "").trim();
    const permittedIds = role === "customer"
      ? new Set((db.prepare(`SELECT p.id FROM products p INNER JOIN stores s ON s.id = p.store_id
          WHERE s.owner_customer_id = ?`).all(customerId) as Array<{ id: string }>).map((row) => row.id))
      : null;
    const items = role === "platform_owner"
      ? allItems
      : role === "customer"
        ? allItems.filter((item) => permittedIds?.has(item.id))
        : allItems.filter((item) => !("store_id" in item) || !item.store_id);

    return c.json({
      success: true,
      data: items,
    });
  } catch (error) {
    console.error("Get all products error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to load products.",
      },
      500,
    );
  }
});

products.get("/id/:id", async (c) => {
  const id = c.req.param("id");

  try {
    const product = await getProductById(id);

    if (!product || product.active !== 1 || !isPublicGlobalProduct(product)) {
      return c.json(
        {
          success: false,
          error: "Product not found.",
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: serializePublicProduct(product),
    });
  } catch (error) {
    console.error("Get product by ID error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to load product.",
      },
      500,
    );
  }
});

products.get("/slug/:slug", async (c) => {
  const slug = c.req.param("slug");

  try {
    const product = await getProductBySlug(slug);

    if (!product || product.active !== 1 || !isPublicGlobalProduct(product)) {
      return c.json(
        {
          success: false,
          error: "Product not found.",
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: serializePublicProduct(product),
    });
  } catch (error) {
    console.error("Get product by slug error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to load product.",
      },
      500,
    );
  }
});

products.get("/:id", async (c) => {
  const id = c.req.param("id");

  try {
    const product = await getProductById(id);

    if (!product || product.active !== 1 || !isPublicGlobalProduct(product)) {
      return c.json(
        {
          success: false,
          error: "Product not found.",
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: serializePublicProduct(product),
    });
  } catch (error) {
    console.error("Get product by ID error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to load product.",
      },
      500,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* CREATE PRODUCT                                                             */
/* -------------------------------------------------------------------------- */

products.post("/", authMiddleware, async (c) => {
  try {
    const body = (await c.req.json()) as Record<string, unknown>;

    const imageValidationError = validateCloudinaryMediaInput(
      body.image_url ?? body.imageUrl,
      "product image",
    );
    const galleryValidationError = validateCloudinaryMediaCollection(
      body.images ?? body.imageUrls ?? body.gallery,
      "product gallery image",
    );
    const videoValidationError = validateCloudinaryMediaInput(
      body.video_url ?? body.videoUrl,
      "product video",
    );

    const mediaValidationError =
      imageValidationError || galleryValidationError || videoValidationError;

    if (mediaValidationError) {
      return c.json(
        {
          success: false,
          error: mediaValidationError,
        },
        400,
      );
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
        {
          success: false,
          error: "Product name/title is required.",
        },
        400,
      );
    }

    if (!description) {
      return c.json(
        {
          success: false,
          error: "Product description is required.",
        },
        400,
      );
    }

    if (price <= 0) {
      return c.json(
        {
          success: false,
          error: "Product price must be greater than 0.",
        },
        400,
      );
    }

    const sku = nullableString(body.sku) || nullableString(body.variant_sku);

    if (sku) {
      const duplicate = db
        .prepare(
          `
            SELECT id
            FROM products
            WHERE sku = ?
            LIMIT 1
          `,
        )
        .get(sku) as { id: string } | undefined;

      if (duplicate) {
        return c.json(
          {
            success: false,
            error: "A product with this SKU already exists.",
            details: `SKU "${sku}" already belongs to product ${duplicate.id}.`,
          },
          409,
        );
      }
    }

    const slug = await createUniqueSlug(
      name,
      nullableString(body.slug) || nullableString(body.handle),
    );

    const product = buildProduct({
      ...body,
      name,
      description,
      price,
      slug,
    });

    const saved = await insertProduct(product);

    if (accountRole(c) === "customer") {
      const customerId = String(c.get("customerId") || "").trim();
      const ownedStore = db.prepare(
        "SELECT id FROM stores WHERE owner_customer_id = ? ORDER BY datetime(created_at) ASC LIMIT 1",
      ).get(customerId) as { id: string } | undefined;
      if (!ownedStore) {
        await deleteProductRecord(saved.id);
        return c.json({ success: false, error: "Activate your Dropshipping workspace and open Store Management first." }, 403);
      }
      db.prepare("UPDATE products SET store_id = ? WHERE id = ?").run(ownedStore.id, saved.id);
      saved.store_id = ownedStore.id;
    }

    // Save CJ gallery, video and specification metadata when supplied.
    saveExtendedMetadata(saved.id, body);

    return c.json(
      {
        success: true,
        data: saved,
        message: "Product created successfully.",
      },
      201,
    );
  } catch (error) {
    console.error("Product create error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to create product.",
        details: getDatabaseErrorMessage(error),
      },
      500,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* UPDATE PRODUCT                                                             */
/* -------------------------------------------------------------------------- */

products.patch("/:id", authMiddleware, async (c) => {
  const id = c.req.param("id");

  try {
    const existing = await getProductById(id);

    if (!existing || !canManageProduct(c, id)) {
      return c.json(
        {
          success: false,
          error: "Product not found.",
        },
        404,
      );
    }

    const body = (await c.req.json()) as Record<string, unknown>;

    const imageValidationError = validateCloudinaryMediaInput(
      body.image_url ?? body.imageUrl,
      "product image",
    );
    const galleryValidationError = validateCloudinaryMediaCollection(
      body.images ?? body.imageUrls ?? body.gallery,
      "product gallery image",
    );
    const videoValidationError = validateCloudinaryMediaInput(
      body.video_url ?? body.videoUrl,
      "product video",
    );

    const mediaValidationError =
      imageValidationError || galleryValidationError || videoValidationError;

    if (mediaValidationError) {
      return c.json(
        {
          success: false,
          error: mediaValidationError,
        },
        400,
      );
    }

    const merged = {
      ...existing,
      ...body,
    };

    const name =
      cleanString(body.name) || cleanString(body.title) || existing.name;

    const description =
      cleanString(body.description) ||
      cleanString(body.bodyHtml) ||
      cleanString(body.body) ||
      existing.description;

    if (!name) {
      return c.json(
        {
          success: false,
          error: "Product name/title is required.",
        },
        400,
      );
    }

    if (!description) {
      return c.json(
        {
          success: false,
          error: "Product description is required.",
        },
        400,
      );
    }

    const price =
      body.price !== undefined
        ? numberValue(body.price)
        : body.retail_price !== undefined
          ? numberValue(body.retail_price)
          : existing.price;

    if (price <= 0) {
      return c.json(
        {
          success: false,
          error: "Product price must be greater than 0.",
        },
        400,
      );
    }

    const sku =
      nullableString(body.sku) ||
      nullableString(body.variant_sku) ||
      existing.sku;

    if (sku) {
      const duplicate = db
        .prepare(
          `
            SELECT id
            FROM products
            WHERE sku = ?
              AND id != ?
            LIMIT 1
          `,
        )
        .get(sku, id) as { id: string } | undefined;

      if (duplicate) {
        return c.json(
          {
            success: false,
            error: "Another product already uses this SKU.",
            details: `SKU "${sku}" belongs to product ${duplicate.id}.`,
          },
          409,
        );
      }
    }

    let slug =
      cleanString(body.slug) || cleanString(body.handle) || existing.slug;

    if (
      cleanString(body.name) ||
      cleanString(body.title) ||
      cleanString(body.handle) ||
      cleanString(body.slug)
    ) {
      slug = await createUniqueSlug(name, slug, id);
    }

    const product = buildProduct(
      {
        ...merged,
        id,
        name,
        description,
        price,
        slug,
      },
      existing,
    );

    const saved = await updateProductRecord(id, product);

    saveExtendedMetadata(id, body, existing);

    return c.json({
      success: true,
      data: saved,
      message: "Product updated successfully.",
    });
  } catch (error) {
    console.error("Product update error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to update product.",
        details: getDatabaseErrorMessage(error),
      },
      500,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* DELETE PRODUCT                                                             */
/* -------------------------------------------------------------------------- */

products.delete("/:id", authMiddleware, async (c) => {
  const id = c.req.param("id");

  try {
    const existing = await getProductById(id);

    if (!existing || !canManageProduct(c, id)) {
      return c.json(
        {
          success: false,
          error: "Product not found.",
        },
        404,
      );
    }

    await deleteProductRecord(id);

    return c.json({
      success: true,
      message: "Product deleted successfully.",
    });
  } catch (error) {
    console.error("Product delete error:", error);

    return c.json(
      {
        success: false,
        error: "Unable to delete product.",
        details: getDatabaseErrorMessage(error),
      },
      500,
    );
  }
});

export default products;
