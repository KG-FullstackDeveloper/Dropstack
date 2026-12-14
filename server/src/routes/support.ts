import { Hono } from "hono";

import { db } from "../database/db";
import { authMiddleware } from "../middleware/auth";

const support = new Hono();
support.use("*", authMiddleware);

function isPlatformOwner(c: any): boolean {
  return String(c.get("adminRole") || "").toLowerCase() === "platform_owner";
}

function merchantId(c: any): string | null {
  const role = String(c.get("adminRole") || "").toLowerCase();
  return role === "customer" ? String(c.get("customerId") || "") || null : null;
}

support.get("/messages", (c: any) => {
  const ownerId = merchantId(c);
  if (!ownerId && !isPlatformOwner(c)) {
    return c.json({ success: false, error: "Merchant access required." }, 403);
  }

  const rows = ownerId
    ? db.prepare(`
        SELECT sm.id, sm.name, sm.email, sm.subject, sm.message, sm.status, sm.created_at
        FROM support_messages sm
        INNER JOIN stores s ON s.id = sm.store_id
        WHERE s.owner_customer_id = ?
        ORDER BY datetime(sm.created_at) DESC LIMIT 300
      `).all(ownerId)
    : db.prepare(`
        SELECT id, name, email, subject, message, status, created_at
        FROM support_messages
        ORDER BY datetime(created_at) DESC LIMIT 300
      `).all();

  return c.json({ success: true, data: rows });
});

support.patch("/messages/:id", async (c: any) => {
  const ownerId = merchantId(c);
  if (!ownerId && !isPlatformOwner(c)) {
    return c.json({ success: false, error: "Merchant access required." }, 403);
  }

  const body = await c.req.json().catch(() => null) as { status?: unknown } | null;
  const status = typeof body?.status === "string" ? body.status : "";
  if (!["new", "in_review", "resolved"].includes(status)) {
    return c.json({ success: false, error: "Choose a valid support status." }, 400);
  }

  const permitted = ownerId
    ? db.prepare(`SELECT sm.id FROM support_messages sm
        INNER JOIN stores s ON s.id = sm.store_id
        WHERE sm.id = ? AND s.owner_customer_id = ? LIMIT 1`).get(c.req.param("id"), ownerId)
    : db.prepare("SELECT id FROM support_messages WHERE id = ? LIMIT 1").get(c.req.param("id"));
  if (!permitted) {
    return c.json({ success: false, error: "Support message not found." }, 404);
  }

  db.prepare("UPDATE support_messages SET status = ? WHERE id = ?").run(status, c.req.param("id"));
  const message = db.prepare(`SELECT id, name, email, subject, message, status, created_at
    FROM support_messages WHERE id = ?`).get(c.req.param("id"));
  return c.json({ success: true, data: message });
});

export default support;
