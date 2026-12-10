import type { D1Database } from "./types";
import { parseJson } from "./db";

export type DiscountLineInput = {
  productId: string;
  quantity: number;
  unitPrice: number;
};

type DiscountRecord = {
  id: string;
  code: string;
  type: "product_amount" | "order_amount" | "buy_x_get_y" | "free_shipping";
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
};

export type DiscountEvaluation =
  | {
      ok: true;
      row: DiscountRecord;
      discountAmount: number;
      shippingDiscount: number;
    }
  | { ok: false; status: 400 | 404; error: string };

export async function evaluateDiscount(
  db: D1Database,
  input: {
    storeId: string;
    code: string;
    subtotal: number;
    shipping: number;
    customerEmail?: string;
    items: DiscountLineInput[];
  },
): Promise<DiscountEvaluation> {
  const code = input.code.trim().toUpperCase().replace(/\s+/g, "");
  const row = await db
    .prepare(
      `SELECT id, code, type, value, product_ids, minimum_order_amount,
              minimum_quantity, buy_quantity, get_quantity,
              get_discount_percent, starts_at, ends_at, usage_limit,
              usage_count, per_customer_limit
       FROM store_discounts
       WHERE store_id = ? AND code = ? AND active = 1 LIMIT 1`,
    )
    .bind(input.storeId, code)
    .first<DiscountRecord>();

  if (!row) {
    return { ok: false, status: 404, error: "This discount code is invalid or inactive." };
  }

  const now = Date.now();
  if (row.starts_at && now < Date.parse(row.starts_at)) {
    return { ok: false, status: 400, error: "This discount has not started yet." };
  }
  if (row.ends_at && now > Date.parse(row.ends_at)) {
    return { ok: false, status: 400, error: "This discount has expired." };
  }
  if (row.usage_limit != null && row.usage_count >= row.usage_limit) {
    return { ok: false, status: 400, error: "This discount has reached its usage limit." };
  }
  if (row.minimum_order_amount != null && input.subtotal < row.minimum_order_amount) {
    return {
      ok: false,
      status: 400,
      error: `Minimum order subtotal is ${row.minimum_order_amount}.`,
    };
  }

  if (row.per_customer_limit != null && input.customerEmail) {
    const prior = await db
      .prepare(
        `SELECT COUNT(*) AS count FROM store_discount_redemptions
         WHERE discount_id = ? AND LOWER(customer_email) = LOWER(?)`,
      )
      .bind(row.id, input.customerEmail.trim())
      .first<{ count: number }>();
    if (Number(prior?.count ?? 0) >= row.per_customer_limit) {
      return {
        ok: false,
        status: 400,
        error: "You have already used this discount the maximum number of times.",
      };
    }
  }

  const eligibleIds = parseJson<string[]>(row.product_ids, []);
  const eligible = input.items.filter(
    (item) =>
      row.type === "order_amount" ||
      eligibleIds.length === 0 ||
      eligibleIds.includes(item.productId),
  );
  const quantity = eligible.reduce((sum, item) => sum + item.quantity, 0);
  if (row.minimum_quantity != null && quantity < row.minimum_quantity) {
    return {
      ok: false,
      status: 400,
      error: `Add at least ${row.minimum_quantity} qualifying item(s).`,
    };
  }

  let discountAmount = 0;
  let shippingDiscount = 0;
  if (row.type === "free_shipping") {
    shippingDiscount = input.shipping;
  } else if (row.type === "order_amount") {
    discountAmount = Math.min(input.subtotal, row.value);
  } else if (row.type === "product_amount") {
    discountAmount = Math.min(
      eligible.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
      row.value,
    );
  } else {
    const buy = Math.max(1, Number(row.buy_quantity || 1));
    const get = Math.max(1, Number(row.get_quantity || 1));
    const freeUnits = Math.floor(quantity / (buy + get)) * get;
    const prices = eligible
      .flatMap((item) => Array.from({ length: item.quantity }, () => item.unitPrice))
      .sort((a, b) => a - b);
    discountAmount =
      (prices.slice(0, freeUnits).reduce((sum, price) => sum + price, 0) *
        Math.min(100, Math.max(0, Number(row.get_discount_percent ?? 100)))) /
      100;
  }

  return {
    ok: true,
    row,
    discountAmount: Math.max(0, Math.min(input.subtotal, discountAmount)),
    shippingDiscount: Math.max(0, Math.min(input.shipping, shippingDiscount)),
  };
}
