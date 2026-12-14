
import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";

import { loginAdmin, signupAdmin } from "./admin-auth";
import { workerAuthMiddleware } from "./auth";
import { accountAuthMiddleware } from "./auth";
import { createCJRouter } from "../routes/cj";
import aiService from "./ai-service";

import adminService from "./admin-service";
import contactService from "./contact-service";
import productsService from "./products-service";
import storesService from "./stores-service";
import customersService from "./customers-service";
import analyticsService from "./analytics-service";
import inventoryService from "./inventory-service";
import discountsService from "./discounts-service";
import ordersService from "./orders-service";
import settingsService from "./settings-service";
import storeConfigService from "./store-config-service";
import supportService from "./support-service";
import businessHealthService from "./business-health-service";
import mediaService from "./media-service";
import workspacesService from "./workspaces-service";
import checkoutService from "./checkout-service";
import orderConfirmationService from "./order-confirmation-service";
import marketService from "./market-service";
import visitorsService from "./visitors-service";
import trackingService from "./tracking-service";
import authAccountService from "./auth-account-service";

const routes = new Hono<WorkerEnvironment>();
const cjService = createCJRouter<WorkerEnvironment>((c) => c.env.CJ_API_KEY, accountAuthMiddleware);

routes.get("/health", async (c) => {
  try {
    const result = await c.env.DB.prepare("SELECT 1 AS healthy").first<{
      healthy: number;
    }>();

    if (result?.healthy !== 1) {
      throw new Error("D1 health check failed.");
    }

    return c.json({
      success: true,
      status: "ok",
      service: "custom-ecommerce-api",
      runtime: "cloudflare-workers",
      database: "connected",
    });
  } catch (error) {
    console.error("Worker health check failed:", error);

    return c.json(
      { success: false, status: "error", database: "unavailable" },
      503,
    );
  }
});

// Admin authentication
routes.post("/auth/login", loginAdmin);
routes.post("/auth/signup", signupAdmin);
routes.route("/auth", authAccountService);

// The middleware verifies the token, current admin record, and merchant role.
// Return that resolved identity directly instead of repeating DB/role checks.
routes.get("/auth/me", workerAuthMiddleware, async (c) => {
  const adminId = c.get("adminId");
  const email = c.get("adminEmail");
  if (!adminId || !email) {
    return c.json({ success: false, error: "Invalid merchant session." }, 401);
  }

  return c.json({
    success: true,
    data: {
      id: adminId,
      email,
      name: c.get("adminName") ?? null,
      role: "store_owner",
    },
  });
});

// Public contact form.
// Public contact form is separate from authenticated merchant services.
routes.route("/contact", contactService);

// Application services
routes.route("/ai", aiService);
routes.route("/admin", adminService);
routes.route("/media", mediaService);
routes.route("/products", productsService);
routes.route("/stores", storesService);
routes.route("/customers", customersService);
routes.route("/analytics", analyticsService);
routes.route("/inventory", inventoryService);
routes.route("/discounts", discountsService);
routes.route("/orders", ordersService);
routes.route("/settings", settingsService);
routes.route("/store", storeConfigService);
routes.route("/support", supportService);
routes.route("/business-health", businessHealthService);
routes.route("/workspaces", workspacesService);
routes.route("/checkout", checkoutService);
routes.route("/order-confirmation", orderConfirmationService);
routes.route("/market", marketService);
routes.route("/visitors", visitorsService);
routes.route("/tracking", trackingService);
routes.route("/cj", cjService);

export default routes;
