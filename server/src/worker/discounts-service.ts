import { Hono, type Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { workerAuthMiddleware } from "./auth";
import { parseJson } from "./db";
import { evaluateDiscount } from "./discount-calculator";

const discountsService = new Hono<WorkerEnvironment>();

const discountTypes = [
  "product_amount",
  "order_amount",
  "buy_x_get_y",
  "free_shipping",
] as const;

type DiscountType = (typeof discountTypes)[number];
type DiscountInput = {
  name: string;
  code: string;
  type: DiscountType;
  value: number;
  productIds: string[];
  minimumOrderAmount: number | null;
  minimumQuantity: number | null;
  buyQuantity: number | null;
  getQuantity: number | null;
  getDiscountPercent: number;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  perCustomerLimit: number | null;
  active: number;
};

type DiscountRow = {
  id: string;
  store_id: string;
  name: string;
  code: string;
  type: DiscountType;
  value: number;
  product_ids: string | null;
  minimum_order_amount: number | null;
  minimum_quantity: number | null;
  buy_quantity: number | null;
  get_quantity: number | null;
  get_discount_percent: number | null;
  starts_at: string | null;
  ends_at: string | null;
  usage_limit: number | null;
  usage_count: number;
  per_customer_limit: number | null;
  active: number;
  created_at: string;
  updated_at: string;
};

class InvalidDiscountInput extends Error {}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function optionalNumber(
  body: Record<string, unknown>,
  key: string,
  minimum: number,
  integer = false,
): number | null {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") return null;

  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    value < minimum ||
    (integer && !Number.isInteger(value))
  ) {
    throw new InvalidDiscountInput(`Enter a valid ${key}.`);
  }
  return value;
}

function optionalDate(body: Record<string, unknown>, key: string): string | null {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || Number.isNaN(Date.parse(raw))) {
    throw new InvalidDiscountInput(`Enter a valid ${key}.`);
  }
  return new Date(raw).toISOString();
}

function normalizeInput(body: Record<string, unknown>): DiscountInput {
  const name = clean(body.name);
  const code = clean(body.code).toUpperCase().replace(/\s+/g, "");
  const type = body.type;
  const value = Number(body.value ?? 0);
  const productIds = Array.isArray(body.productIds)
    ? [
        ...new Set(
          body.productIds
            .filter(
              (item): item is string =>
                typeof item === "string" && item.trim().length > 0,
            )
            .map((item) => item.trim()),
        ),
      ]
    : [];

  if (
    !name ||
    name.length > 120 ||
    !/^[A-Z0-9_-]{3,40}$/.test(code) ||
    !discountTypes.includes(type as DiscountType)
  ) {
    throw new InvalidDiscountInput(
      "Enter a name, a valid code (3–40 letters/numbers), and a discount type.",
    );
  }
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    ((type === "product_amount" || type === "order_amount") && value <= 0) ||
    (type !== "free_shipping" &&
      value > 100 &&
      type !== "buy_x_get_y" &&
      body.valueMode === "percent")
  ) {
    throw new InvalidDiscountInput("Enter a valid discount value.");
  }

  const startsAt = optionalDate(body, "startsAt");
  const endsAt = optionalDate(body, "endsAt");
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw new InvalidDiscountInput("End date must be after the start date.");
  }

  return {
    name,
    code,
    type: type as DiscountType,
    value,
    productIds,
    minimumOrderAmount: optionalNumber(body, "minimumOrderAmount", 0),
    minimumQuantity: optionalNumber(body, "minimumQuantity", 1, true),
    buyQuantity: optionalNumber(body, "buyQuantity", 1, true),
    getQuantity: optionalNumber(body, "getQuantity", 1, true),
    getDiscountPercent: Math.min(
      100,
      Math.max(0, Number(body.getDiscountPercent ?? 100)),
    ),
    startsAt,
    endsAt,
    usageLimit: optionalNumber(body, "usageLimit", 1, true),
    perCustomerLimit: optionalNumber(body, "perCustomerLimit", 1, true),
    active: body.active === false ? 0 : 1,
  };
}

function serialize(row: DiscountRow) {
  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name || row.code,
    code: row.code,
    type: row.type,
    value: row.value,
    productIds: parseJson<string[]>(row.product_ids, []),
    minimumOrderAmount: row.minimum_order_amount,
    minimumQuantity: row.minimum_quantity,
    buyQuantity: row.buy_quantity,
    getQuantity: row.get_quantity,
    getDiscountPercent: row.get_discount_percent ?? 100,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    usageLimit: row.usage_limit,
    usageCount: row.usage_count,
    perCustomerLimit: row.per_customer_limit,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function merchantOwnsStore(
  c: Context<WorkerEnvironment>,
  storeId: string,
): Promise<boolean> {
  const customerId = c.get("customerId");
  if (!customerId) return false;
  const store = await c.env.DB.prepare(
    "SELECT id FROM stores WHERE id = ? AND owner_customer_id = ? LIMIT 1",
  )
    .bind(storeId, customerId)
    .first<{ id: string }>();
  return Boolean(store);
}

function inputObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidDiscountInput("A discount object is required.");
  }
  return value as Record<string, unknown>;
}

function errorResponse(error: unknown, fallback: string) {
  if (error instanceof InvalidDiscountInput) {
    return {
      status: 400 as const,
      error: error.message,
    };
  }
  const message = error instanceof Error ? error.message : "";
  if (message.toLowerCase().includes("unique")) {
    return {
      status: 409 as const,
      error: "That code already exists for this store.",
    };
  }
  return {
    status: 500 as const,
    error: fallback,
  };
}

discountsService.get("/", workerAuthMiddleware, async (c) => {
  const storeId = clean(c.req.query("store_id"));
  if (!storeId) {
    return c.json({ success: false, error: "Store is required." }, 400);
  }
  try {
    if (!(await merchantOwnsStore(c, storeId))) {
      return c.json({ success: false, error: "Store not found." }, 404);
    }

    const result = await c.env.DB.prepare(
      "SELECT * FROM store_discounts WHERE store_id = ? ORDER BY created_at DESC",
    )
      .bind(storeId)
      .all<DiscountRow>();
    if (!result.success) {
      throw new Error(result.error || "Discount query failed.");
    }
    return c.json({
      success: true,
      data: (result.results ?? []).map(serialize),
    });
  } catch (error) {
    console.error("Worker discount list failed:", error);
    return c.json({ success: false, error: "Unable to load discounts." }, 500);
  }
});

discountsService.post("/", workerAuthMiddleware, async (c) => {
  try {
    const body = inputObject(await c.req.json());
    const storeId = clean(body.storeId);
    if (!storeId) {
      return c.json({ success: false, error: "Choose an existing store." }, 400);
    }
    if (!(await merchantOwnsStore(c, storeId))) {
      return c.json({ success: false, error: "Choose an existing store." }, 400);
    }

    const input = normalizeInput(body);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const result = await c.env.DB.prepare(
      `INSERT INTO store_discounts (
        id, store_id, name, code, type, value, product_ids,
        minimum_order_amount, minimum_quantity, buy_quantity, get_quantity,
        get_discount_percent, starts_at, ends_at, usage_limit,
        per_customer_limit, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        storeId,
        input.name,
        input.code,
        input.type,
        input.value,
        JSON.stringify(input.productIds),
        input.minimumOrderAmount,
        input.minimumQuantity,
        input.buyQuantity,
        input.getQuantity,
        input.getDiscountPercent,
        input.startsAt,
        input.endsAt,
        input.usageLimit,
        input.perCustomerLimit,
        input.active,
        now,
        now,
      )
      .run();
    if (!result.success) {
      throw new Error(result.error || "Discount creation failed.");
    }

    const row = await c.env.DB.prepare(
      "SELECT * FROM store_discounts WHERE id = ? AND store_id = ?",
    )
      .bind(id, storeId)
      .first<DiscountRow>();
    if (!row) throw new Error("Created discount could not be loaded.");
    return c.json({ success: true, data: serialize(row) }, 201);
  } catch (error) {
    const response = errorResponse(error, "Unable to create discount.");
    if (response.status === 500) {
      console.error("Worker discount creation failed:", error);
    }
    return c.json({ success: false, error: response.error }, response.status);
  }
});

discountsService.put("/:id", workerAuthMiddleware, async (c) => {
  try {
    const id = c.req.param("id");
    const body = inputObject(await c.req.json());
    const storeId = clean(body.storeId);
    if (!storeId || !(await merchantOwnsStore(c, storeId))) {
      return c.json(
        { success: false, error: "Discount not found for this store." },
        404,
      );
    }

    const existing = await c.env.DB.prepare(
      "SELECT id FROM store_discounts WHERE id = ? AND store_id = ?",
    )
      .bind(id, storeId)
      .first<{ id: string }>();
    if (!existing) {
      return c.json(
        { success: false, error: "Discount not found for this store." },
        404,
      );
    }

    const input = normalizeInput(body);
    const now = new Date().toISOString();
    const result = await c.env.DB.prepare(
      `UPDATE store_discounts SET
        name=?, code=?, type=?, value=?, product_ids=?,
        minimum_order_amount=?, minimum_quantity=?, buy_quantity=?,
        get_quantity=?, get_discount_percent=?, starts_at=?, ends_at=?,
        usage_limit=?, per_customer_limit=?, active=?, updated_at=?
       WHERE id=? AND store_id=?`,
    )
      .bind(
        input.name,
        input.code,
        input.type,
        input.value,
        JSON.stringify(input.productIds),
        input.minimumOrderAmount,
        input.minimumQuantity,
        input.buyQuantity,
        input.getQuantity,
        input.getDiscountPercent,
        input.startsAt,
        input.endsAt,
        input.usageLimit,
        input.perCustomerLimit,
        input.active,
        now,
        id,
        storeId,
      )
      .run();
    if (!result.success) {
      throw new Error(result.error || "Discount update failed.");
    }

    const row = await c.env.DB.prepare(
      "SELECT * FROM store_discounts WHERE id = ? AND store_id = ?",
    )
      .bind(id, storeId)
      .first<DiscountRow>();
    if (!row) throw new Error("Updated discount could not be loaded.");
    return c.json({ success: true, data: serialize(row) });
  } catch (error) {
    const response = errorResponse(error, "Unable to update discount.");
    if (response.status === 500) {
      console.error("Worker discount update failed:", error);
    }
    return c.json({ success: false, error: response.error }, response.status);
  }
});

discountsService.delete("/:id", workerAuthMiddleware, async (c) => {
  const id = c.req.param("id");
  const storeId = clean(c.req.query("store_id"));
  if (!storeId || !(await merchantOwnsStore(c, storeId))) {
    return c.json(
      { success: false, error: "Discount not found for this store." },
      404,
    );
  }
  try {
    const result = await c.env.DB.prepare(
      "DELETE FROM store_discounts WHERE id = ? AND store_id = ?",
    )
      .bind(id, storeId)
      .run();
    if (!result.success) {
      throw new Error(result.error || "Discount delete failed.");
    }
    if (!result.meta?.changes) {
      return c.json(
        { success: false, error: "Discount not found for this store." },
        404,
      );
    }
    return c.json({ success: true, data: { deleted: true } });
  } catch (error) {
    console.error("Worker discount deletion failed:", error);
    return c.json({ success: false, error: "Unable to delete discount." }, 500);
  }
});

discountsService.post("/validate", async (c) => {
  try {
    const body = inputObject(await c.req.json());
    const storeId = clean(body.storeId);
    const code = clean(body.code).toUpperCase().replace(/\s+/g, "");
    const subtotal = Number(body.subtotal);
    const shipping = Number(body.shipping ?? 0);
    const items = Array.isArray(body.items) ? body.items : [];
    if (
      !storeId ||
      !code ||
      !Number.isFinite(subtotal) ||
      subtotal < 0 ||
      !Number.isFinite(shipping) ||
      shipping < 0
    ) {
      return c.json(
        {
          success: false,
          error: "Store, code, and subtotal are required.",
        },
        400,
      );
    }

    const lines = items.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const row = item as Record<string, unknown>;
      const productId = String(row.productId || row.product_id || "").trim();
      const quantity = Number(row.quantity);
      const unitPrice = Number(row.unitPrice ?? 0);
      return productId && Number.isSafeInteger(quantity) && quantity > 0 &&
        Number.isFinite(unitPrice) && unitPrice >= 0
        ? [{ productId, quantity, unitPrice }]
        : [];
    });
    const evaluation = await evaluateDiscount(c.env.DB, {
      storeId,
      code,
      subtotal,
      shipping,
      customerEmail: typeof body.customerEmail === "string" ? body.customerEmail : undefined,
      items: lines,
    });
    if (!evaluation.ok) {
      return c.json({ success: false, error: evaluation.error }, evaluation.status);
    }

    return c.json({
      success: true,
      data: {
        id: evaluation.row.id,
        code: evaluation.row.code,
        type: evaluation.row.type,
        discountAmount: evaluation.discountAmount,
        shippingDiscount: evaluation.shippingDiscount,
        message: "Discount is valid.",
      },
    });
  } catch (error) {
    console.error("Worker discount validation failed:", error);
    return c.json(
      { success: false, error: "Unable to validate this discount." },
      500,
    );
  }
});

export default discountsService;
