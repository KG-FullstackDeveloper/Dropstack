import { Hono, type Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware, workerAuthMiddleware } from "./auth";
import { parseJson } from "./db";
import { ensureOwnerStore } from "./stores-service";

const storeConfigService = new Hono<WorkerEnvironment>();

type ConfigRow = {
  id: string;
  name: string | null;
  description: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  theme_id: string | null;
  navigation: string | null;
  settings: string | null;
  primary_color: string | null;
  accent_color: string | null;
  font_family: string | null;
  updated_at: string | null;
};

function serialize(
  row: ConfigRow,
  slug?: string | null,
  domain?: string | null,
) {
  const savedSettings = parseJson<Record<string, unknown>>(row.settings, {});
  const extras =
    savedSettings.__zelstackStoreConfigExtras &&
    typeof savedSettings.__zelstackStoreConfigExtras === "object"
      ? (savedSettings.__zelstackStoreConfigExtras as Record<string, unknown>)
      : {};
  const settings = { ...savedSettings };
  delete settings.__zelstackStoreConfigExtras;
  return {
    id: row.id,
    slug: slug ?? undefined,
    name: row.name || "My Store",
    description: row.description || "",
    logoUrl: row.logo_url || undefined,
    faviconUrl: row.favicon_url || undefined,
    themeId: row.theme_id || "meo-default",
    navigation: parseJson(row.navigation, []),
    settings,
    primaryColor: row.primary_color || "#064e3b",
    accentColor: row.accent_color || "#10b981",
    fontFamily: row.font_family || "Inter",
    domain: domain || undefined,
    updatedAt: row.updated_at || undefined,
    ...extras,
  };
}

async function loadForStore(
  db: WorkerEnvironment["Bindings"]["DB"],
  storeId: string,
) {
  let row = await db
    .prepare("SELECT * FROM store_config WHERE id=? LIMIT 1")
    .bind(storeId)
    .first<ConfigRow>();
  if (!row) {
    const store = await db
      .prepare("SELECT name FROM stores WHERE id=? LIMIT 1")
      .bind(storeId)
      .first<{ name: string }>();
    if (!store) return null;
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT OR IGNORE INTO store_config (id,name,description,navigation,settings,updated_at)
       VALUES (?,?,?,?,?,?)`,
      )
      .bind(storeId, store.name, `${store.name} storefront`, "[]", "{}", now)
      .run();
    row = await db
      .prepare("SELECT * FROM store_config WHERE id=? LIMIT 1")
      .bind(storeId)
      .first<ConfigRow>();
  }
  if (!row) return null;
  const store = await db
    .prepare("SELECT slug,domain FROM stores WHERE id=? LIMIT 1")
    .bind(storeId)
    .first<{ slug: string; domain: string | null }>();
  return serialize(row, store?.slug, store?.domain);
}

async function currentOwnerStore(c: Context<WorkerEnvironment>) {
  const customerId = c.get("customerId");
  if (!customerId) return null;
  await ensureOwnerStore(c, customerId);
  return c.env.DB.prepare(
    `SELECT id FROM stores WHERE owner_customer_id=? ORDER BY created_at ASC LIMIT 1`,
  )
    .bind(customerId)
    .first<{ id: string }>();
}

async function saveConfig(
  db: WorkerEnvironment["Bindings"]["DB"],
  storeId: string,
  body: Record<string, unknown>,
) {
  const current = await db
    .prepare("SELECT * FROM store_config WHERE id=? LIMIT 1")
    .bind(storeId)
    .first<ConfigRow>();
  if (!current) return null;
  const now = new Date().toISOString();
  const existingSettings = parseJson<Record<string, unknown>>(
    current.settings,
    {},
  );
  const incomingSettings =
    body.settings &&
    typeof body.settings === "object" &&
    !Array.isArray(body.settings)
      ? (body.settings as Record<string, unknown>)
      : {};
  const extras = {
    ...((existingSettings.__zelstackStoreConfigExtras as
      | Record<string, unknown>
      | undefined) || {}),
  };
  for (const key of [
    "homeSections",
    "productSections",
    "collectionSections",
    "pageSections",
    "themeSettings",
    "customCss",
    "published",
    "publishedAt",
  ]) {
    if (key in body) extras[key] = body[key];
  }
  const settings = { ...incomingSettings, __zelstackStoreConfigExtras: extras };
  const navigation = Array.isArray(body.navigation)
    ? JSON.stringify(body.navigation)
    : current.navigation || "[]";
  const statements = [
    db
    .prepare(
      `UPDATE store_config SET name=?, description=?, logo_url=?, favicon_url=?, theme_id=?, navigation=?, settings=?,
      primary_color=?, accent_color=?, font_family=?, updated_at=? WHERE id=?`,
    )
    .bind(
      typeof body.name === "string" ? body.name.trim() : current.name,
      typeof body.description === "string"
        ? body.description
        : current.description,
      typeof body.logoUrl === "string" ? body.logoUrl : current.logo_url,
      typeof body.faviconUrl === "string"
        ? body.faviconUrl
        : current.favicon_url,
      typeof body.themeId === "string" ? body.themeId : current.theme_id,
      navigation,
      JSON.stringify(settings),
      typeof body.primaryColor === "string"
        ? body.primaryColor
        : current.primary_color,
      typeof body.accentColor === "string"
        ? body.accentColor
        : current.accent_color,
      typeof body.fontFamily === "string"
        ? body.fontFamily
        : current.font_family,
      now,
      storeId,
      ),
    ];
    if (storeId !== "default" && typeof body.name === "string") {
      statements.push(
        db
          .prepare("UPDATE stores SET name=?, updated_at=? WHERE id=?")
          .bind(body.name.trim(), now, storeId),
      );
    }
    const results = await db.batch(statements);
    if (results.some((result) => !result.success)) {
      throw new Error("Store configuration update failed.");
    }
  return loadForStore(db, storeId);
}

// CEO/platform-owner access to the legacy default store configuration.
storeConfigService.get("/", accountAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "platform_owner") {
    return c.json(
      { success: false, error: "Platform owner access required." },
      403,
    );
  }
  try {
    const data = await loadForStore(c.env.DB, "default");
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Load default store config failed:", error);
    return c.json(
      { success: false, error: "Unable to load store configuration." },
      500,
    );
  }
});

storeConfigService.put("/", accountAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "platform_owner") {
    return c.json(
      { success: false, error: "Platform owner access required." },
      403,
    );
  }
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const data = await saveConfig(c.env.DB, "default", body);
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Save default store config failed:", error);
    return c.json(
      { success: false, error: "Unable to save store configuration." },
      500,
    );
  }
});

storeConfigService.get("/mine/:id", workerAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "store_owner") {
    return c.json({ success: false, error: "Merchant access required." }, 403);
  }
  try {
    const customerId = c.get("customerId");
    const store = customerId
      ? await c.env.DB.prepare(
          "SELECT id FROM stores WHERE id=? AND owner_customer_id=? LIMIT 1",
        )
          .bind(c.req.param("id"), customerId)
          .first<{ id: string }>()
      : null;
    if (!store)
      return c.json({ success: false, error: "Store not found." }, 404);
    const data = await loadForStore(c.env.DB, store.id);
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Load merchant store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to load store configuration." },
      500,
    );
  }
});

// Merchant configuration is always resolved through the authenticated owner.
storeConfigService.get("/mine", workerAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "store_owner") {
    return c.json({ success: false, error: "Merchant access required." }, 403);
  }
  try {
    const store = await currentOwnerStore(c);
    if (!store)
      return c.json(
        {
          success: false,
          error: "Activate your Dropship workspace to create a storefront.",
        },
        404,
      );
    const data = await loadForStore(c.env.DB, store.id);
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Load merchant store config failed:", error);
    return c.json(
      { success: false, error: "Unable to load your store configuration." },
      500,
    );
  }
});

storeConfigService.get("/:id", accountAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "platform_owner") {
    return c.json(
      { success: false, error: "Platform owner access required." },
      403,
    );
  }
  try {
    const data = await loadForStore(c.env.DB, c.req.param("id"));
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Load platform store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to load store configuration." },
      500,
    );
  }
});

storeConfigService.put("/mine", workerAuthMiddleware, async (c) => {
  if (String(c.get("adminRole") || "").toLowerCase() !== "store_owner") {
    return c.json({ success: false, error: "Merchant access required." }, 403);
  }
  try {
    const store = await currentOwnerStore(c);
    if (!store)
      return c.json(
        {
          success: false,
          error: "Activate your Dropship workspace to create a storefront.",
        },
        404,
      );
    const body = await c.req.json<Record<string, unknown>>();
    const data = await saveConfig(c.env.DB, store.id, body);
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Save merchant store config failed:", error);
    return c.json(
      { success: false, error: "Unable to save your store configuration." },
      500,
    );
  }
});

export default storeConfigService;
