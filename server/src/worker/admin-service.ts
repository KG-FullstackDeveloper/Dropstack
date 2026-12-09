import { Hono } from "hono";
import type { WorkerEnvironment, AdminRecord } from "./types";
import { workerAuthMiddleware } from "./auth";

// Merchant account profile endpoint only. The previous CEO portal,
// platform-customer management and Support Inbox endpoints have been removed.
const adminService = new Hono<WorkerEnvironment>();
adminService.use("*", workerAuthMiddleware);

adminService.get("/profile", async (c) => {
  try {
    const admin = await c.env.DB.prepare(
      `SELECT id, email, name, role FROM admin_users WHERE id = ? LIMIT 1`,
    )
      .bind(c.get("adminId"))
      .first<Omit<AdminRecord, "password_hash">>();

    if (!admin || admin.role !== "store_owner") {
      return c.json({ success: false, error: "Merchant account not found." }, 404);
    }

    return c.json({
      success: true,
      data: {
        id: admin.id,
        email: admin.email,
        name: admin.name ?? null,
        role: "store_owner",
      },
    });
  } catch (error) {
    console.error("Worker merchant profile failed:", error);
    return c.json({ success: false, error: "Unable to load account profile." }, 500);
  }
});

export default adminService;
