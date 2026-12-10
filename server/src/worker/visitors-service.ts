import { Hono } from "hono";
import { accountAuthMiddleware } from "./auth";
import type { WorkerEnvironment } from "./types";

const service = new Hono<WorkerEnvironment>();

service.get("/", accountAuthMiddleware, async (c) => {
  try {
    const customerId = c.get("customerId");
    const result = await c.env.DB.prepare(`
      SELECT country, city, region, latitude, longitude, visitors, last_seen_at AS lastSeenAt
      FROM visitor_locations WHERE store_id IN (SELECT id FROM stores WHERE owner_customer_id=?)
      ORDER BY visitors DESC LIMIT 250
    `).bind(customerId).all<Record<string, unknown>>();
    return c.json({ success: true, data: result.results ?? [] });
  } catch (error) {
    console.error("Worker visitor analytics read failed:", error);
    return c.json({ success: false, error: "Unable to load visitor activity." }, 500);
  }
});

service.post("/track", async (c) => {
  try {
    const body = await c.req.json<{ storeId?: unknown; page?: unknown }>().catch(() => ({} as { storeId?: unknown; page?: unknown }));
    const storeId = typeof body.storeId === "string" ? body.storeId.trim().slice(0, 100) : "";
    const page = typeof body.page === "string" ? body.page.slice(0, 500) : "/";
    if (!storeId) return c.json({ success: false, error: "Store ID is required." }, 400);
    const store = await c.env.DB.prepare(
      "SELECT id FROM stores WHERE id=? AND LOWER(status)='active' LIMIT 1",
    ).bind(storeId).first<{ id: string }>();
    if (!store) return c.json({ success: false, error: "Store is unavailable." }, 404);

    const request = c.req.raw as Request & { cf?: { country?: string; city?: string; region?: string; latitude?: string; longitude?: string } };
    const cf = request.cf;
    const country = (cf?.country || "Unknown").slice(0, 2).toUpperCase();
    const city = (cf?.city || "Unknown").slice(0, 100);
    const region = (cf?.region || "Unknown").slice(0, 100);
    const latitude = Number(cf?.latitude);
    const longitude = Number(cf?.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return c.json({ success: true, data: null, message: "Visitor location is unavailable." });
    }

    const now = new Date().toISOString();
    let sessionId = c.req.header("cookie")?.match(/(?:^|;\s*)zelstack_visitor=([a-f0-9-]{36})/)?.[1];
    const newSession = !sessionId;
    if (!sessionId) sessionId = crypto.randomUUID();
    const statements = [
      c.env.DB.prepare(`INSERT INTO visitors (id, store_id, session_id, page, referrer, country, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM visitors WHERE store_id=? AND session_id=? AND created_at>=?
        )`).bind(`visitor_${crypto.randomUUID()}`, storeId, sessionId, page,
          c.req.header("referer")?.slice(0, 1000) ?? null, country, now,
          storeId, sessionId, new Date(Date.now() - 30 * 60 * 1000).toISOString()),
      c.env.DB.prepare(`INSERT INTO visitor_locations
        (store_id, country, city, region, latitude, longitude, visitors, last_seen_at)
        SELECT ?, ?, ?, ?, ?, ?, 1, ? WHERE changes()=1
        ON CONFLICT(store_id, country, city, region) DO UPDATE SET
          visitors=visitor_locations.visitors+1, last_seen_at=excluded.last_seen_at`)
        .bind(storeId, country, city, region, latitude, longitude, now),
    ];
    await c.env.DB.batch(statements);
    if (newSession) c.header("Set-Cookie", `zelstack_visitor=${sessionId}; Path=/; Max-Age=1800; SameSite=Lax; Secure; HttpOnly`);
    return c.json({ success: true, data: { country, city, region, latitude, longitude } });
  } catch (error) {
    console.error("Worker visitor tracking failed:", error);
    return c.json({ success: false, error: "Unable to track visitor activity." }, 500);
  }
});

export default service;
