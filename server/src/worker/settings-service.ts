import { Hono, type Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";
import { parseJson } from "./db";

const settingsService = new Hono<WorkerEnvironment>();

function scopedKey(c: Context<WorkerEnvironment>, workspace: string): string {
  const customerId = c.get("customerId");
  if (!customerId) throw new Error("Merchant workspace is not linked to this account.");
  return `${customerId}:${workspace}`;
}

async function readWorkspaceSettings(
  c: Context<WorkerEnvironment>,
  workspace: string,
): Promise<Record<string, unknown>> {
  const row = await c.env.DB.prepare(
    `SELECT settings FROM admin_workspace_settings WHERE workspace = ? LIMIT 1`,
  ).bind(workspace).first<{ settings: string | null }>();
  return parseJson<Record<string, unknown>>(row?.settings, {});
}

settingsService.get("/:workspace", accountAuthMiddleware, async (c) => {
  const workspace = c.req.param("workspace");
  try {
    const key = scopedKey(c, workspace);
    const settings = await readWorkspaceSettings(c, key);
    const row = await c.env.DB.prepare(
      `SELECT updated_at FROM admin_workspace_settings WHERE workspace = ?`,
    ).bind(key).first<{ updated_at: string | null }>();
    return c.json({ success: true, data: {
      workspace,
      settings,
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
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const key = scopedKey(c, workspace);
    const existing = await readWorkspaceSettings(c, key);
    const incoming = body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
      ? body.settings as Record<string, unknown>
      : body;
    const merged = { ...existing, ...incoming };
    const updatedAt = new Date().toISOString();
    const result = await c.env.DB.prepare(
      `INSERT INTO admin_workspace_settings (workspace, settings, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(workspace) DO UPDATE SET
         settings=excluded.settings, updated_at=excluded.updated_at`,
    ).bind(key, JSON.stringify(merged), updatedAt).run();
    if (!result.success) throw new Error(result.error || "Settings save failed.");
    return c.json({ success: true, data: { workspace, settings: merged, updated_at: updatedAt } });
  } catch (error) {
    console.error("Worker settings update failed:", error);
    return c.json({ success: false, error: "Unable to update workspace settings." }, 500);
  }
});

export default settingsService;
