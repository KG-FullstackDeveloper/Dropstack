import { Hono } from "hono";

import { accountAuthMiddleware } from "./auth";
import type { WorkerEnvironment } from "./types";

const supportService = new Hono<WorkerEnvironment>();
supportService.use("/*", accountAuthMiddleware);

function role(c: any): string {
  return String(c.get("adminRole") || "").toLowerCase();
}

supportService.get("/messages", async (c) => {
  try {
    const accountRole = role(c);
    const customerId = c.get("customerId");
    if (accountRole !== "platform_owner" && (accountRole !== "customer" || !customerId)) {
      return c.json({ success: false, error: "Merchant access required." }, 403);
    }

    const query = accountRole === "platform_owner"
      ? c.env.DB.prepare(`SELECT id, name, email, subject, message, status, created_at
          FROM support_messages ORDER BY created_at DESC LIMIT 300`)
      : c.env.DB.prepare(`SELECT sm.id, sm.name, sm.email, sm.subject, sm.message, sm.status, sm.created_at
          FROM support_messages sm INNER JOIN stores s ON s.id = sm.store_id
          WHERE s.owner_customer_id = ? ORDER BY sm.created_at DESC LIMIT 300`).bind(customerId);
    const result = await query.all();
    if (!result.success) throw new Error(result.error || "Support message query failed.");
    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Load merchant support inbox failed:", error);
    return c.json({ success: false, error: "Unable to load support messages." }, 500);
  }
});

supportService.patch("/messages/:id", async (c) => {
  try {
    const accountRole = role(c);
    const customerId = c.get("customerId");
    if (accountRole !== "platform_owner" && (accountRole !== "customer" || !customerId)) {
      return c.json({ success: false, error: "Merchant access required." }, 403);
    }
    const body = await c.req.json<{ status?: unknown }>();
    const status = typeof body.status === "string" ? body.status : "";
    if (!["new", "in_review", "resolved"].includes(status)) {
      return c.json({ success: false, error: "Choose a valid support status." }, 400);
    }

    const permitted = accountRole === "platform_owner"
      ? await c.env.DB.prepare("SELECT id FROM support_messages WHERE id = ? LIMIT 1")
          .bind(c.req.param("id")).first<{ id: string }>()
      : await c.env.DB.prepare(`SELECT sm.id FROM support_messages sm
          INNER JOIN stores s ON s.id = sm.store_id
          WHERE sm.id = ? AND s.owner_customer_id = ? LIMIT 1`)
          .bind(c.req.param("id"), customerId).first<{ id: string }>();
    if (!permitted) return c.json({ success: false, error: "Support message not found." }, 404);

    const updated = await c.env.DB.prepare(
      "UPDATE support_messages SET status = ?, updated_at = ? WHERE id = ?",
    ).bind(status, new Date().toISOString(), c.req.param("id")).run();
    if (!updated.success) throw new Error(updated.error || "Support status update failed.");
    const message = await c.env.DB.prepare(`SELECT id, name, email, subject, message, status, created_at
      FROM support_messages WHERE id = ?`).bind(c.req.param("id")).first();
    return c.json({ success: true, data: message });
  } catch (error) {
    console.error("Update merchant support message failed:", error);
    return c.json({ success: false, error: "Unable to update support message." }, 500);
  }
});

export default supportService;
