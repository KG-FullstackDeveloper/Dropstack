import { Hono, type Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";
import { parseJson } from "./db";

const settingsService = new Hono<WorkerEnvironment>();

function scopedKey(c: Context<WorkerEnvironment>, workspace: string): string {
  return String(c.get("adminRole") || "").toLowerCase() === "customer"
    ? `${String(c.get("customerId"))}:${workspace}`
    : workspace;
}

settingsService.get("/:workspace", accountAuthMiddleware, async (c) => {
  const workspace = c.req.param("workspace");
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    if (role === "customer" && !c.get("customerId")) {
      return c.json({ success: false, error: "Merchant authentication is required." }, 401);
    }
    if (role !== "customer" && role !== "platform_owner") {
      return c.json({ success: false, error: "Settings access is not available for this account." }, 403);
    }
    const key = scopedKey(c, workspace);
    const row = await c.env.DB.prepare(
      `SELECT workspace, settings, updated_at FROM admin_workspace_settings WHERE workspace = ? LIMIT 1`,
    ).bind(key).first<{ workspace: string; settings: string | null; updated_at: string | null }>();
    return c.json({ success: true, data: {
      workspace,
      settings: row ? parseJson<Record<string, unknown>>(row.settings, {}) : {},
      updated_at: row?.updated_at ?? null,
    }});
  } catch (error) {
    console.error("Worker settings read failed:", error);
    return c.json({ success: false, error: "Unable to load workspace settings." }, 500);
  }
});

settingsService.patch("/:workspace", accountAuthMiddleware, async (c) => {
  const workspace = c.req.param("workspace");
  try {
    const role = String(c.get("adminRole") || "").toLowerCase();
    if (role === "customer" && !c.get("customerId")) {
      return c.json({ success: false, error: "Merchant authentication is required." }, 401);
    }
    if (role !== "customer" && role !== "platform_owner") {
      return c.json({ success: false, error: "Settings access is not available for this account." }, 403);
    }
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const key = scopedKey(c, workspace);
    const row = await c.env.DB.prepare(
      "SELECT settings FROM admin_workspace_settings WHERE workspace = ? LIMIT 1",
    ).bind(key).first<{ settings: string | null }>();
    const existing = row ? parseJson<Record<string, unknown>>(row.settings, {}) : {};
    const incoming = body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
      ? body.settings as Record<string, unknown>
      : body;
    const merged = { ...existing, ...incoming };
    const updatedAt = new Date().toISOString();
    const result = await c.env.DB.prepare(
      `INSERT INTO admin_workspace_settings (workspace, settings, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(workspace) DO UPDATE SET settings=excluded.settings, updated_at=excluded.updated_at`,
    ).bind(key, JSON.stringify(merged), updatedAt).run();
    if (!result.success) throw new Error(result.error || "Settings save failed.");
    return c.json({ success: true, data: { workspace, settings: merged, updated_at: updatedAt } });
  } catch (error) {
    console.error("Worker settings update failed:", error);
    return c.json({ success: false, error: "Unable to update workspace settings." }, 500);
  }
});

export default settingsService;
