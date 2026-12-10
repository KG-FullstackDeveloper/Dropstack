import { Hono, type Context } from "hono";
import { convertCurrencyAmount } from "../services/exchangeRates";
import { evaluateDiscount, type DiscountLineInput } from "./discount-calculator";
import { d1All, d1First, parseJson } from "./db";
import type { D1PreparedStatement, WorkerEnvironment } from "./types";
import { sendStoreOwnerOrderEmail } from "./email-service";

const checkoutService = new Hono<WorkerEnvironment>();
const MAX_QUANTITY_PER_PRODUCT = 5;
const FREE_SHIPPING_POLICY =
  "Shipping is free. Delivery estimates are not guaranteed and may be affected by customs, carriers, or circumstances outside the store's control.";

type ShippingOption = {
  id: string;
  name: string;
  minDays: number;
  maxDays: number;
  deliveryEstimate: string;
  code: string;
};

type Variant = {
  id?: string;
  name?: string;
  value?: string;
  price?: string | number | null;
  stock?: string | number | null;
  sku?: string | null;
};

type CheckoutInputItem = { product_id?: unknown; quantity?: unknown; variant_id?: unknown };
type CheckoutLine = {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  quantity: number;
  sellingPrice: number;
  supplierCost: number;
  shippingCost: number;
  otherCost: number;
  total: number;
  profit: number;
  stockSource: "product" | "variant";
  stockBefore: number;
};

function text(value: unknown, max = 500): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validCurrency(value: string): boolean {
  return /^[A-Z]{3}$/.test(value);
}

function variantDisplayName(variant: Variant): string {
  const name = text(variant.name, 100);
  const value = text(variant.value, 100);
  if (name && value && name.toLowerCase() !== value.toLowerCase()) return `${name}: ${value}`;
  return name || value || "Selected option";
}

function optionEstimate(country: string, minDays: number, maxDays: number): string {
  if (minDays === maxDays) return `${minDays} business days`;
  if (minDays > 0 && maxDays > 0) return `${minDays}–${maxDays} business days`;
  const market = country.toUpperCase();
  if (["NG", "GH", "ZA", "KE", "UG", "TZ"].includes(market)) return "Delivery within 10 days";
  if (["US", "USA", "CA", "CAN"].includes(market)) return "Delivery within 16 days";
  return "Delivery estimate confirmed after checkout";
}

async function shippingOptions(
  c: Context<WorkerEnvironment>,
  storeId: string,
  country: string,
): Promise<{ policyText: string; options: ShippingOption[] }> {
  const store = await c.env.DB.prepare(
    `SELECT s.id, s.shipping_fee, s.delivery_estimate, s.owner_customer_id
     FROM stores s LEFT JOIN store_registry_metadata m ON m.store_id=s.id
     WHERE s.id=? AND LOWER(s.status)='active' AND COALESCE(m.archived,0)=0 LIMIT 1`,
  ).bind(storeId).first<{
    id: string; shipping_fee: number | null; delivery_estimate: string | null;
    owner_customer_id: string | null;
  }>();
  if (!store) throw new Error("Store is unavailable.");

  let settings: Record<string, unknown> = {};
  if (store.owner_customer_id) {
    const row = await c.env.DB.prepare(
      `SELECT settings FROM admin_workspace_settings WHERE workspace=? LIMIT 1`,
    ).bind(`${store.owner_customer_id}:global`).first<{ settings: string | null }>();
    settings = parseJson<Record<string, unknown>>(row?.settings, {});
  }
  const shipping = settings.shipping && typeof settings.shipping === "object"
    ? settings.shipping as Record<string, unknown>
    : settings;
  const configured = Array.isArray(shipping.options)
    ? shipping.options.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    : [];
  const options: ShippingOption[] = [];

  if (store.shipping_fee !== null) {
    options.push({
      id: "store-configured", name: "Standard delivery", minDays: 0, maxDays: 0,
      deliveryEstimate: store.delivery_estimate || "Delivery time confirmed by the store", code: "STD",
    });
  }
  for (const [index, item] of configured.entries()) {
    if (item.active === false) continue;
    const id = text(item.id, 40);
    const name = text(item.name, 80);
    const minDays = Number(item.minDays ?? 0);
    const maxDays = Number(item.maxDays ?? minDays);
    if (!id || !name || !Number.isInteger(minDays) || minDays < 0 ||
        !Number.isInteger(maxDays) || maxDays < minDays) continue;
    options.push({
      id, name, minDays, maxDays,
      deliveryEstimate: store.delivery_estimate || optionEstimate(country, minDays, maxDays),
      code: text(item.code, 5).toUpperCase() || `M${index + 1}`,
    });
  }
  if (options.length === 0) {
    options.push(
      { id: "standard", name: "Standard Shipping", minDays: 8, maxDays: 15, deliveryEstimate: store.delivery_estimate || optionEstimate(country, 8, 15), code: "STD" },
      { id: "express", name: "Express Shipping", minDays: 5, maxDays: 8, deliveryEstimate: store.delivery_estimate || optionEstimate(country, 5, 8), code: "EXP" },
    );
  }
  const policyText = text(shipping.policyText, 2000) || FREE_SHIPPING_POLICY;
  return { policyText, options };
}

function stockReservationStatements(
  c: Context<WorkerEnvironment>,
  line: CheckoutLine,
  updatedAt: string,
  assertionId: string,
  orderId: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  if (line.stockSource === "variant" && line.variantId) {
    statements.push(c.env.DB.prepare(
      `UPDATE products
       SET variants=json_set(variants,
         '$[' || (SELECT CAST(key AS INTEGER) FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) || '].stock',
         CAST((SELECT json_extract(value,'$.stock') FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) AS INTEGER)-?),
         updated_at=?
       WHERE id=? AND active=1 AND EXISTS (
         SELECT 1 FROM json_each(COALESCE(variants,'[]'))
         WHERE json_extract(value,'$.id')=? AND CAST(json_extract(value,'$.stock') AS INTEGER)>=?
       )`,
    ).bind(line.variantId, line.variantId, line.quantity, updatedAt, line.productId, line.variantId, line.quantity));
  } else {
    statements.push(c.env.DB.prepare(
      `UPDATE products SET stock=stock-?, updated_at=?
       WHERE id=? AND active=1 AND stock>=?`,
    ).bind(line.quantity, updatedAt, line.productId, line.quantity));
  }
  statements.push(c.env.DB.prepare(
    `INSERT INTO checkout_assertions (id, valid)
     SELECT ?, CASE WHEN changes()=1 THEN 1 ELSE 0 END`,
  ).bind(assertionId));
  statements.push(c.env.DB.prepare(
    `INSERT INTO inventory_movements
     (id, product_id, previous_stock, change_amount, new_stock, reason, note, admin_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'Order reservation', ?, NULL, ?)`,
  ).bind(
    `movement_${crypto.randomUUID()}`, line.productId, line.stockBefore,
    -line.quantity, line.stockBefore - line.quantity,
    `Order ${orderId}${line.variantId ? `; variant ${line.variantId}` : ""}`, updatedAt,
  ));
  return statements;
}

async function expireReservations(c: Context<WorkerEnvironment>): Promise<void> {
  const now = new Date().toISOString();
  const expired = await d1All<{ id: string }>(c.env.DB,
    `SELECT id FROM orders WHERE order_status='payment_pending'
     AND confirmed_at IS NULL AND reservation_released_at IS NULL
     AND reservation_expires_at IS NOT NULL AND reservation_expires_at<=? LIMIT 100`, [now]);
  for (const { id } of expired) {
    const items = await d1All<{ product_id: string; variant_id: string | null; quantity: number; reservation_stock_source: string | null }>(
      c.env.DB,
      `SELECT product_id, variant_id, quantity, reservation_stock_source FROM order_items WHERE order_id=?`,
      [id],
    );
    const assertionId = `assert_release_${crypto.randomUUID()}`;
    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `UPDATE orders SET reservation_released_at=?, order_status='cancelled', updated_at=?
         WHERE id=? AND order_status='payment_pending' AND confirmed_at IS NULL AND reservation_released_at IS NULL`,
      ).bind(now, now, id),
      c.env.DB.prepare(`INSERT INTO checkout_assertions (id, valid) SELECT ?, CASE WHEN changes()=1 THEN 1 ELSE 0 END`).bind(assertionId),
    ];
    for (const item of items) {
      let stockSource = item.reservation_stock_source;
      if (!stockSource && item.variant_id) {
        const product = await d1First<{ variants: string | null }>(c.env.DB, "SELECT variants FROM products WHERE id=?", [item.product_id]);
        const variant = parseJson<Variant[]>(product?.variants, []).find((v) => String(v.id) === item.variant_id);
        if (variant?.stock !== undefined && variant.stock !== null && variant.stock !== "") stockSource = "variant";
      }
      if (stockSource === "variant" && item.variant_id) {
        statements.push(c.env.DB.prepare(
          `UPDATE products SET variants=json_set(variants,
             '$[' || (SELECT CAST(key AS INTEGER) FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) || '].stock',
             CAST((SELECT json_extract(value,'$.stock') FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?) AS INTEGER)+?),
             updated_at=? WHERE id=? AND EXISTS (
               SELECT 1 FROM json_each(COALESCE(variants,'[]')) WHERE json_extract(value,'$.id')=?
             )`,
        ).bind(item.variant_id, item.variant_id, item.quantity, now, item.product_id, item.variant_id));
      } else {
        statements.push(c.env.DB.prepare(`UPDATE products SET stock=COALESCE(stock,0)+?, updated_at=? WHERE id=?`).bind(item.quantity, now, item.product_id));
      }
      statements.push(c.env.DB.prepare(`INSERT INTO inventory_movements
        (id, product_id, previous_stock, change_amount, new_stock, reason, note, admin_id, created_at)
        VALUES (?, ?, 0, ?, 0, 'Reservation released', ?, NULL, ?)`)
        .bind(`movement_${crypto.randomUUID()}`, item.product_id, item.quantity, `Expired order ${id}`, now));
    }
    statements.push(c.env.DB.prepare("DELETE FROM checkout_assertions WHERE id=?").bind(assertionId));
    await c.env.DB.batch(statements);
  }
}

checkoutService.get("/shipping", async (c) => {
  const storeId = text(c.req.query("store_id"), 100);
  const country = text(c.req.query("country"), 2).toUpperCase();
  const currency = text(c.req.query("currency"), 3).toUpperCase();
  if (!storeId || !/^[A-Z]{2}$/.test(country) || !validCurrency(currency)) {
    return c.json({ success: false, error: "Store, country, and currency are required." }, 400);
  }
  try {
    const data = await shippingOptions(c, storeId, country);
    return c.json({ success: true, data: {
      policyText: data.policyText,
      options: data.options.map((option) => ({ ...option, price: 0 })),
    } });
  } catch (error) {
    const status = error instanceof Error && error.message === "Store is unavailable." ? 404 : 500;
    return c.json({ success: false, error: status === 404 ? "Store is unavailable." : "Shipping options are currently unavailable." }, status);
  }
});

checkoutService.post("/", async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const name = text(body.customer_name, 160);
    const email = text(body.customer_email, 254).toLowerCase();
    const phone = text(body.customer_phone, 80) || null;
    const address = text(body.shipping_address, 500);
    const city = text(body.city, 120) || null;
    const state = text(body.state, 120) || null;
    const postalCode = text(body.postal_code, 40) || null;
    const country = text(body.country, 2).toUpperCase();
    const currency = text(body.currency, 3).toUpperCase();
    const storeId = text(body.store_id, 100);
    const methodId = text(body.shipping_method_id, 40);
    const discountCode = text(body.discount_code, 40).toUpperCase().replace(/\s+/g, "");

    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !address ||
        !/^[A-Z]{2}$/.test(country) || !validCurrency(currency) || !storeId || !methodId) {
      return c.json({ success: false, error: "Customer, address, country, currency, store, and delivery option are required." }, 400);
    }
    if (body.workspace !== undefined && body.workspace !== "global") {
      return c.json({ success: false, error: "Only Global checkout is available here." }, 400);
    }
    if (body.shipping_policy_accepted !== true) {
      return c.json({ success: false, error: "Accept the shipping policy before continuing." }, 400);
    }
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      return c.json({ success: false, error: "Your cart is empty or contains too many products." }, 400);
    }

    await expireReservations(c);
    const shipping = await shippingOptions(c, storeId, country);
    const selectedShipping = shipping.options.find((option) => option.id === methodId);
    if (!selectedShipping) return c.json({ success: false, error: "The selected shipping option is unavailable." }, 400);

    const quantities = new Map<string, number>();
    for (const raw of body.items as CheckoutInputItem[]) {
      const productId = text(raw?.product_id, 100);
      const variantId = raw?.variant_id == null ? "" : text(raw.variant_id, 100);
      const quantity = Number(raw?.quantity);
      if (!productId || !Number.isSafeInteger(quantity) || quantity <= 0) {
        return c.json({ success: false, error: "The cart contains an invalid product quantity." }, 400);
      }
      const key = `${productId}\u0000${variantId}`;
      const totalQuantity = (quantities.get(key) ?? 0) + quantity;
      const productQuantity = [...quantities.entries()]
        .filter(([existing]) => existing.startsWith(`${productId}\u0000`))
        .reduce((sum, [, value]) => sum + value, 0) + quantity;
      if (productQuantity > MAX_QUANTITY_PER_PRODUCT) {
        return c.json({ success: false, error: `Checkout is limited to ${MAX_QUANTITY_PER_PRODUCT} units per product.` }, 400);
      }
      quantities.set(key, totalQuantity);
    }

    const lines: CheckoutLine[] = [];
    let subtotal = 0;
    for (const [key, quantity] of quantities) {
      const [productId, variantIdRaw] = key.split("\u0000");
      const variantId = variantIdRaw || null;
      const product = await c.env.DB.prepare(
        `SELECT p.*, sp.price_override FROM products p
         INNER JOIN store_products sp ON sp.product_id=p.id AND sp.store_id=?
         WHERE p.id=? AND p.active=1 LIMIT 1`,
      ).bind(storeId, productId).first<{
        id: string; name: string; price: number; currency: string | null;
        variants: string | null; stock: number | null; active: number;
        supplier_cost: number | null; shipping_cost: number | null; other_cost: number | null;
        price_override: number | null;
      }>();
      if (!product) return c.json({ success: false, error: "A product in your cart is no longer listed in this store." }, 400);

      const variants = parseJson<Variant[]>(product.variants, []);
      let variant: Variant | undefined;
      if (variants.length > 0) {
        if (!variantId) return c.json({ success: false, error: `Please select an option for "${product.name}".` }, 400);
        variant = variants.find((candidate) => String(candidate.id) === variantId);
        if (!variant) return c.json({ success: false, error: `The selected option for "${product.name}" is invalid.` }, 400);
      } else if (variantId) {
        return c.json({ success: false, error: `The selected option for "${product.name}" is unavailable.` }, 400);
      }
      const variantStock = variant?.stock;
      const stockSource: "product" | "variant" = variant && variantStock !== undefined && variantStock !== null && variantStock !== "" ? "variant" : "product";
      const stockBefore = Number(stockSource === "variant" ? variantStock : product.stock);
      if (!Number.isSafeInteger(stockBefore) || stockBefore < quantity) {
        return c.json({ success: false, error: `Insufficient stock for "${product.name}".` }, 409);
      }
      const basePrice = Number(product.price_override ?? product.price);
      let productPrice = product.price_override !== null
        ? basePrice
        : variant?.price == null || String(variant.price).trim() === ""
          ? basePrice
          : Number(variant.price);
      if (!Number.isFinite(productPrice) || productPrice < 0) {
        return c.json({ success: false, error: `The price for "${product.name}" is unavailable.` }, 400);
      }
      const productCurrency = product.currency || "USD";
      const [sellingPrice, supplierCost, shippingCost, otherCost] = await Promise.all([
        convertCurrencyAmount(productPrice, productCurrency, currency),
        convertCurrencyAmount(Number(product.supplier_cost) || 0, productCurrency, currency),
        convertCurrencyAmount(Number(product.shipping_cost) || 0, productCurrency, currency),
        convertCurrencyAmount(Number(product.other_cost) || 0, productCurrency, currency),
      ]);
      const total = sellingPrice * quantity;
      subtotal += total;
      lines.push({
        id: `item_${crypto.randomUUID()}`, productId, productName: product.name,
        variantId, variantName: variant ? variantDisplayName(variant) : null,
        quantity, sellingPrice, supplierCost, shippingCost, otherCost, total,
        profit: total - (supplierCost + shippingCost + otherCost) * quantity,
        stockSource, stockBefore,
      });
    }

    let discount: { id: string; code: string; amount: number } | null = null;
    if (discountCode) {
      const discountLines: DiscountLineInput[] = lines.map((line) => ({
        productId: line.productId, quantity: line.quantity, unitPrice: line.sellingPrice,
      }));
      const evaluation = await evaluateDiscount(c.env.DB, {
        storeId, code: discountCode, subtotal, shipping: 0, customerEmail: email, items: discountLines,
      });
      if (!evaluation.ok) return c.json({ success: false, error: evaluation.error }, evaluation.status);
      discount = { id: evaluation.row.id, code: evaluation.row.code, amount: evaluation.discountAmount };
    }

    const now = new Date().toISOString();
    const orderId = `order_${crypto.randomUUID()}`;
    const confirmationToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const tokenHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(confirmationToken));
    const confirmationTokenHash = Array.from(new Uint8Array(tokenHash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const reservationExpiresAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();
    const shippingFee = 0;
    const discountAmount = discount?.amount ?? 0;
    const total = Math.max(0, subtotal - discountAmount) + shippingFee;
    const orderReference = `ORDER-${selectedShipping.code}-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;
    const assertionIds: string[] = [];
    const statements: D1PreparedStatement[] = [];

    for (const line of lines) {
      const assertionId = `assert_stock_${crypto.randomUUID()}`;
      assertionIds.push(assertionId);
      statements.push(...stockReservationStatements(c, line, now, assertionId, orderId));
    }

    statements.push(c.env.DB.prepare(
      `INSERT INTO orders (
        id, workspace, store_id, order_reference, customer_name, customer_email,
        customer_phone, shipping_address, city, state, postal_code, country, currency,
        subtotal, shipping_fee, total, shipping_method_id, shipping_method_name,
        shipping_method_code, shipping_price_snapshot, shipping_min_days,
        shipping_max_days, shipping_delivery_estimate, shipping_policy_accepted,
        shipping_policy_text_snapshot, shipping_policy_accepted_at, payment_status,
        settlement_status, order_status, fulfillment_mode, payment_method,
        confirmation_token_hash, reservation_expires_at, email_sent, email_claimed,
        created_at, updated_at
      ) VALUES (?, 'global', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?, 'pending', 'pending', 'payment_pending', 'international_dropship', 'online', ?, ?, 0, 0, ?, ?)`,
    ).bind(
      orderId, storeId, orderReference, name, email, phone, address, city, state,
      postalCode, country, currency, subtotal, total, selectedShipping.id,
      selectedShipping.name, selectedShipping.code, selectedShipping.minDays,
      selectedShipping.maxDays, selectedShipping.deliveryEstimate, shipping.policyText,
      now, confirmationTokenHash, reservationExpiresAt, now, now,
    ));

    for (const line of lines) {
      statements.push(c.env.DB.prepare(
        `INSERT INTO order_items (
          id, order_id, product_id, product_name, variant_id, variant_name,
          quantity, selling_price, supplier_cost, shipping_cost, other_cost,
          total, profit, reservation_stock_source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        line.id, orderId, line.productId, line.productName, line.variantId,
        line.variantName, line.quantity, line.sellingPrice, line.supplierCost,
        line.shippingCost, line.otherCost, line.total, line.profit, line.stockSource,
      ));
    }

    if (discount) {
      const usageAssertion = `assert_discount_usage_${crypto.randomUUID()}`;
      const customerAssertion = `assert_discount_customer_${crypto.randomUUID()}`;
      assertionIds.push(usageAssertion, customerAssertion);
      statements.push(c.env.DB.prepare(
        `UPDATE store_discounts SET usage_count=usage_count+1, updated_at=?
         WHERE id=? AND store_id=? AND active=1 AND (usage_limit IS NULL OR usage_count<usage_limit)`,
      ).bind(now, discount.id, storeId));
      statements.push(c.env.DB.prepare(
        `INSERT INTO checkout_assertions (id, valid) SELECT ?, CASE WHEN changes()=1 THEN 1 ELSE 0 END`,
      ).bind(usageAssertion));
      const row = await d1First<{ per_customer_limit: number | null }>(c.env.DB,
        "SELECT per_customer_limit FROM store_discounts WHERE id=? AND store_id=?", [discount.id, storeId]);
      statements.push(c.env.DB.prepare(
        `INSERT INTO store_discount_redemptions (id, discount_id, store_id, order_id, customer_email, redeemed_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR (
           SELECT COUNT(*) FROM store_discount_redemptions
           WHERE discount_id=? AND LOWER(customer_email)=LOWER(?)
         ) < ?`,
      ).bind(
        `redemption_${crypto.randomUUID()}`, discount.id, storeId, orderId, email, now,
        row?.per_customer_limit ?? null, discount.id, email, row?.per_customer_limit ?? null,
      ));
      statements.push(c.env.DB.prepare(
        `INSERT INTO checkout_assertions (id, valid) SELECT ?, CASE WHEN changes()=1 THEN 1 ELSE 0 END`,
      ).bind(customerAssertion));
    }
    for (const assertionId of assertionIds) {
      statements.push(c.env.DB.prepare("DELETE FROM checkout_assertions WHERE id=?").bind(assertionId));
    }

    try {
      await c.env.DB.batch(statements);
    } catch (error) {
      console.warn("D1 checkout batch rejected; stock/order transaction rolled back.", error);
      return c.json({ success: false, error: "Stock, discount, or order details changed while placing your order. Please try again." }, 409);
    }

    try {
      await sendStoreOwnerOrderEmail(c.env, {
        orderId: orderReference, customerName: name, customerEmail: email, total, currency,
      });
    } catch (error) {
      console.warn("Worker new-order notification failed.", error);
    }

    return c.json({
      success: true,
      data: {
        orderId, orderReference, confirmationToken, reservationExpiresAt,
        subtotal, discountAmount, discountCode: discount?.code ?? null,
        shippingFee, total, currency,
        shippingMethod: {
          id: selectedShipping.id, name: selectedShipping.name, code: selectedShipping.code,
          price: 0, deliveryEstimate: selectedShipping.deliveryEstimate,
        },
        shippingPolicyAccepted: true, paymentStatus: "pending", orderStatus: "payment_pending",
        items: lines.map((line) => ({
          id: line.id, order_id: orderId, product_id: line.productId,
          product_name: line.productName, variant_name: line.variantName,
          quantity: line.quantity, selling_price: line.sellingPrice, total: line.total,
        })),
      },
    }, 201);
  } catch (error) {
    console.error("Worker checkout failed:", error);
    return c.json({ success: false, error: "Unable to create checkout order." }, 500);
  }
});

export default checkoutService;
