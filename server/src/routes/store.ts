import { Hono } from "hono";
import { db } from "../database/db";
import { authMiddleware } from "../middleware/auth";

const store = new Hono();

type StoreConfigRow = {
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

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function readConfig() {
  const row = db
    .prepare(
      `SELECT id, name, description, logo_url, favicon_url, theme_id, navigation,
            settings, primary_color, accent_color, font_family, updated_at
     FROM store_config WHERE id='default' LIMIT 1`,
    )
    .get() as StoreConfigRow | undefined;
  if (!row) return null;

  const saved = parseJson<Record<string, unknown>>(row.settings, {});
  const extras =
    saved.__zelstackStoreConfigExtras &&
    typeof saved.__zelstackStoreConfigExtras === "object"
      ? (saved.__zelstackStoreConfigExtras as Record<string, unknown>)
      : {};
  const settings = { ...saved };
  delete settings.__zelstackStoreConfigExtras;

  return {
    id: row.id,
    name: row.name || "MEO Store",
    description: row.description || "",
    logoUrl: row.logo_url || undefined,
    faviconUrl: row.favicon_url || undefined,
    themeId: row.theme_id || "meo-default",
    navigation: parseJson(row.navigation, []),
    settings,
    primaryColor: row.primary_color || "#0f172a",
    accentColor: row.accent_color || "#3b82f6",
    fontFamily: row.font_family || "Inter",
    updatedAt: row.updated_at || undefined,
    ...extras,
  };
}

store.use("*", authMiddleware);

// GET /api/store — return the single default storefront configuration.
const getDefaultStoreConfig = (c: any) => {
  if (String(c.get("adminRole") || "").toLowerCase() === "customer") {
    return c.json(
      { success: false, error: "Administrator access required." },
      403,
    );
  }
  try {
    const data = readConfig();
    if (!data)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Load store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to load store configuration." },
      500,
    );
  }
};
store.get("/", getDefaultStoreConfig);
store.get("", getDefaultStoreConfig);

// Customer storefront settings are isolated from the platform owner's default store.
store.get("/mine", (c: any) => {
  const customerId = String(c.get("customerId") || "").trim();
  if (!customerId)
    return c.json({ success: false, error: "Customer sign-in required." }, 401);
  try {
    const row = db
      .prepare(
        "SELECT config_json FROM customer_store_config WHERE customer_id = ?",
      )
      .get(customerId) as { config_json: string } | undefined;
    return c.json({
      success: true,
      data: row ? parseJson(row.config_json, {}) : readConfig(),
    });
  } catch (error) {
    console.error("Load customer store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to load store configuration." },
      500,
    );
  }
});

store.put("/mine", async (c: any) => {
  const customerId = String(c.get("customerId") || "").trim();
  if (!customerId)
    return c.json({ success: false, error: "Customer sign-in required." }, 401);
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const now = new Date().toISOString();
    const data = { ...body, id: customerId, updatedAt: now };
    db.prepare(
      `INSERT INTO customer_store_config (customer_id, config_json, updated_at)
      VALUES (?, ?, ?) ON CONFLICT(customer_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
    ).run(customerId, JSON.stringify(data), now);
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Save customer store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to save store configuration." },
      500,
    );
  }
});

// PUT /api/store — update only the store configuration, never the store registry.
const saveDefaultStoreConfig = async (c: any) => {
  if (String(c.get("adminRole") || "").toLowerCase() === "customer") {
    return c.json(
      { success: false, error: "Administrator access required." },
      403,
    );
  }
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const current = db
      .prepare(`SELECT * FROM store_config WHERE id='default' LIMIT 1`)
      .get() as StoreConfigRow | undefined;
    if (!current)
      return c.json(
        { success: false, error: "Store configuration not found." },
        404,
      );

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
    const settings = {
      ...incomingSettings,
      __zelstackStoreConfigExtras: extras,
    };
    const navigation = Array.isArray(body.navigation)
      ? JSON.stringify(body.navigation)
      : current.navigation || "[]";
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE store_config SET name=?, description=?, logo_url=?, favicon_url=?, theme_id=?,
       navigation=?, settings=?, primary_color=?, accent_color=?, font_family=?, updated_at=?
       WHERE id='default'`,
    ).run(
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
    );

    const data = readConfig();
    return c.json({ success: true, data });
  } catch (error) {
    console.error("Save store configuration failed:", error);
    return c.json(
      { success: false, error: "Unable to save store configuration." },
      500,
    );
  }
};
store.put("/", saveDefaultStoreConfig);
store.put("", saveDefaultStoreConfig);

export default store;
