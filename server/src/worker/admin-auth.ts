import bcrypt from "bcryptjs";
import type { Context } from "hono";
import type { WorkerEnvironment, AdminRecord } from "./types";
import { createWorkerToken, findMerchantWorkspaceCustomer } from "./auth";

export async function loginAdmin(c: Context<WorkerEnvironment>) {
  try {
    const body = await c.req.json<{
      email?: string;
      password?: string;
    }>();

    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password || password.length > 1024) {
      return c.json(
        { success: false, error: "Email and password are required." },
        400,
      );
    }

    if (email.length > 254) {
      return c.json(
        { success: false, error: "Invalid email or password." },
        401,
      );
    }

    const admin = await c.env.DB.prepare(
      `SELECT id, email, password_hash, name, role
         FROM admin_users
         WHERE LOWER(email) = ?
         LIMIT 1`,
    )
      .bind(email)
      .first<AdminRecord>();

    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
      return c.json(
        { success: false, error: "Invalid email or password." },
        401,
      );
    }

    if (
      String(admin.role || "store_owner").trim().toLowerCase() !==
      "store_owner"
    ) {
      return c.json(
        { success: false, error: "Merchant access required." },
        403,
      );
    }

    const workspaceCustomer = await findMerchantWorkspaceCustomer(
      c.env.DB,
      admin.email,
    );
    if (!workspaceCustomer) {
      return c.json(
        { success: false, error: "Merchant workspace is not linked to this account." },
        403,
      );
    }

    const secret = c.env.JWT_SECRET;

    if (!secret || secret.length < 32) {
      return c.json(
        { success: false, error: "Authentication is not configured." },
        503,
      );
    }

    const token = await createWorkerToken(
      {
        sub: admin.id,
        email: admin.email,
        name: admin.name ?? admin.email.split("@")[0],
        role: "store_owner",
      },
      secret,
      60 * 60 * 12, // 12-hour session lifetime
    );

    return c.json({
      success: true,
      data: {
        token,
        admin: {
          id: admin.id,
          email: admin.email,
          name: admin.name ?? null,
          role: "store_owner",
        },
      },
    });
  } catch (error) {
    console.error("Worker admin login failed:", error);

    return c.json(
      { success: false, error: "Unable to sign in right now." },
      500,
    );
  }
}

export async function signupAdmin(c: Context<WorkerEnvironment>) {
  try {
    const body = await c.req.json<{
      name?: string;
      email?: string;
      password?: string;
    }>();

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password) {
      return c.json(
        { success: false, error: "Email and password are required." },
        400,
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return c.json(
        { success: false, error: "Please provide a valid email address." },
        400,
      );
    }


    if (password.length < 8 || password.length > 128) {
      return c.json(
        {
          success: false,
          error: "Password must be between 8 and 128 characters.",
        },
        400,
      );
    }

    const secret = c.env.JWT_SECRET;

    if (!secret || secret.length < 32) {
      return c.json(
        { success: false, error: "Authentication is not configured." },
        503,
      );
    }

    const existing = await c.env.DB.prepare(
      `SELECT id FROM admin_users WHERE LOWER(email) = ? LIMIT 1`,
    )
      .bind(email)
      .first<{ id: string }>();

    if (existing) {
      return c.json(
        { success: false, error: "An account with this email already exists." },
        409,
      );
    }

    const linkedCustomer = await c.env.DB.prepare(
      `SELECT id
       FROM platform_customers
       WHERE LOWER(email) = ?
       LIMIT 1`,
    )
      .bind(email)
      .first<{ id: string }>();

    if (linkedCustomer) {
      return c.json(
        {
          success: false,
          error:
            "An account with this email already exists.",
        },
        409,
      );
    }

    const now = new Date().toISOString();
    const id = `admin_${globalThis.crypto.randomUUID()}`;
    const customerId = `customer_${globalThis.crypto.randomUUID()}`;
    const workspaceId = `workspace_${globalThis.crypto.randomUUID()}`;
    const passwordHash = await bcrypt.hash(password, 12);

    const statements = [
      c.env.DB.prepare(
        `INSERT INTO admin_users (
        id,
        email,
        password_hash,
        name,
        phone,
        role,
        two_factor_enabled,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        email,
        passwordHash,
        name || email.split("@")[0],
        null,
        "store_owner",
        0,
        now,
        now,
      ),
    ];

    if (!linkedCustomer) {
      const workspace = await c.env.DB.prepare(
        `SELECT display_name FROM workspace_catalog
         WHERE workspace_type = 'dropship_meo'
           AND availability_status = 'active'
           AND self_service = 1
         LIMIT 1`,
      ).first<{ display_name: string }>();
      const freePlan = await c.env.DB.prepare(
        `SELECT id, platform_fee_bps FROM workspace_plan_catalog
         WHERE workspace_type = 'dropship_meo'
           AND plan_code = 'free'
           AND is_active = 1
         LIMIT 1`,
      ).first<{ id: string; platform_fee_bps: number }>();

      if (!workspace || !freePlan) {
        return c.json(
          {
            success: false,
            error: "Merchant workspace setup is not configured.",
          },
          503,
        );
      }

      statements.push(
        c.env.DB.prepare(
          `INSERT INTO platform_customers (
            id, name, email, company, plan, role, status,
            subscription_expires_at, store_limit, stores_used,
            current_workspace_type, created_at, updated_at
          ) VALUES (?, ?, ?, NULL, 'starter', 'customer', 'active', NULL, 1, 0, 'dropship_meo', ?, ?)`,
        ).bind(
          customerId,
          name || email.split("@")[0],
          email,
          now,
          now,
        ),
        c.env.DB.prepare(
          `INSERT INTO account_workspaces (
            id, owner_customer_id, workspace_type, display_name,
            status, created_at, updated_at, last_accessed_at
          ) VALUES (?, ?, 'dropship_meo', ?, 'active', ?, ?, ?)`,
        ).bind(
          workspaceId,
          customerId,
          workspace.display_name,
          now,
          now,
          now,
        ),
        c.env.DB.prepare(
          `INSERT INTO workspace_members (
            id, workspace_id, customer_id, role, permissions_json, created_at
          ) VALUES (?, ?, ?, 'owner', '{"all":true}', ?)`,
        ).bind(
          `membership_${globalThis.crypto.randomUUID()}`,
          workspaceId,
          customerId,
          now,
        ),
        c.env.DB.prepare(
          `INSERT INTO workspace_subscriptions (
            id, workspace_id, plan_id, status, billing_currency, amount_minor,
            platform_fee_bps, billing_interval, billing_provider,
            current_period_start, current_period_end, cancel_at_period_end,
            created_at, updated_at
          ) VALUES (?, ?, ?, 'free', NULL, 0, ?, 'monthly', 'none', ?, NULL, 0, ?, ?)`,
        ).bind(
          `subscription_${globalThis.crypto.randomUUID()}`,
          workspaceId,
          freePlan.id,
          freePlan.platform_fee_bps,
          now,
          now,
          now,
        ),
      );
    }

    const results = await c.env.DB.batch(statements);
    if (results.some((result) => !result.success)) {
      throw new Error("Merchant account could not be created.");
    }

    const workspaceCustomer = await findMerchantWorkspaceCustomer(
      c.env.DB,
      email,
    );
    if (!workspaceCustomer || workspaceCustomer.id !== customerId) {
      return c.json(
        { success: false, error: "Merchant workspace setup could not be verified." },
        503,
      );
    }

    const token = await createWorkerToken(
      {
        sub: id,
        email,
        name: name || email.split("@")[0],
        role: "store_owner",
      },
      secret,
      60 * 60 * 12, // 12-hour session lifetime
    );

    return c.json({
      success: true,
      data: {
        token,
        admin: {
          id,
          email,
          name: name || email.split("@")[0],
          role: "store_owner",
        },
      },
    }, 201);
  } catch (error) {
    console.error("Worker admin signup failed:", error);
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("unique") || message.includes("constraint")) {
      return c.json(
        { success: false, error: "An account with this email already exists." },
        409,
      );
    }
    return c.json(
      { success: false, error: "Unable to create your account right now." },
      500,
    );
  }
}
