import { Hono } from "hono";
import type { Context } from "hono";
import type { WorkerEnvironment } from "./types";
import { customerAuthMiddleware } from "./auth";

const workspacesService = new Hono<WorkerEnvironment>();

type WorkspaceType =
  | "dropship_meo"
  | "digital_products"
  | "affiliate_marketing"
  | "freelance_hub";

type WorkspaceCatalogRecord = {
  workspace_type: WorkspaceType;
  display_name: string;
  description: string;
  availability_status: "active" | "coming_soon" | "disabled";
  self_service: number;
  sort_order: number;
};

type WorkspacePlanRecord = {
  id: string;
  workspace_type: WorkspaceType;
  plan_code: string;
  display_name: string;
  price_ngn_minor: number | null;
  price_usd_minor: number | null;
  billing_interval: string;
  platform_fee_bps: number;
  entitlements_json: string;
};

type AccountWorkspaceRecord = {
  id: string;
  workspace_type: WorkspaceType;
  display_name: string;
  status: string;
  created_at: string;
  updated_at: string;
  last_accessed_at: string | null;
  subscription_id: string | null;
  subscription_status: string | null;
  billing_currency: string | null;
  amount_minor: number | null;
  subscription_fee_bps: number | null;
  plan_code: string | null;
  plan_name: string | null;
  entitlements_json: string | null;
};

const isWorkspaceType = (value: string): value is WorkspaceType =>
  value === "dropship_meo" ||
  value === "digital_products" ||
  value === "affiliate_marketing" ||
  value === "freelance_hub";

function parseJson(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function addOneMonth(date: Date): Date {
  const next = new Date(date);
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(
    Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0),
  ).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
}

async function getActiveCustomer(c: Context<WorkerEnvironment>) {
  const customerId = c.get("customerId");
  if (!customerId) return null;

  const customer = await c.env.DB.prepare(
    `SELECT id, role, status, plan, current_workspace_type
     FROM platform_customers WHERE id = ? LIMIT 1`,
  )
    .bind(customerId)
    .first<{
      id: string;
      role: string;
      status: string;
      plan: string;
      current_workspace_type: WorkspaceType | null;
    }>();

  if (
    !customer ||
    String(customer.role).toLowerCase() !== "customer" ||
    String(customer.status).toLowerCase() !== "active"
  ) {
    return null;
  }

  return customer;
}

async function ensureFreeSubscription(
  c: Context<WorkerEnvironment>,
  workspaceId: string,
  workspaceType: WorkspaceType,
  now: string,
) {
  const existing = await c.env.DB.prepare(
    "SELECT id FROM workspace_subscriptions WHERE workspace_id = ? LIMIT 1",
  )
    .bind(workspaceId)
    .first<{ id: string }>();

  if (existing) return;

  const freePlan = await c.env.DB.prepare(
    `SELECT id, platform_fee_bps FROM workspace_plan_catalog
     WHERE workspace_type = ? AND plan_code = 'free' AND is_active = 1
     LIMIT 1`,
  )
    .bind(workspaceType)
    .first<{ id: string; platform_fee_bps: number }>();

  if (!freePlan) {
    throw new Error(`The free plan for ${workspaceType} is not configured.`);
  }

  const result = await c.env.DB.prepare(
    `INSERT INTO workspace_subscriptions (
       id, workspace_id, plan_id, status, billing_currency, amount_minor,
       platform_fee_bps, billing_interval, billing_provider,
       current_period_start, current_period_end, cancel_at_period_end,
       created_at, updated_at
     ) VALUES (?, ?, ?, 'free', NULL, 0, ?, 'monthly', 'none', ?, NULL, 0, ?, ?)`,
  )
    .bind(
      `subscription_${crypto.randomUUID()}`,
      workspaceId,
      freePlan.id,
      freePlan.platform_fee_bps,
      now,
      now,
      now,
    )
    .run();

  if (!result.success) {
    throw new Error(
      result.error || "Unable to create the workspace free plan.",
    );
  }
}

workspacesService.use("/*", customerAuthMiddleware);

// Returns the account's active workspaces, available workspace types and plan catalogue.
workspacesService.get("/", async (c) => {
  try {
    const customer = await getActiveCustomer(c);
    if (!customer) {
      return c.json(
        {
          success: false,
          error: "Customer account is unavailable or suspended.",
        },
        403,
      );
    }

    const [catalogResult, workspaceResult, planResult] = await Promise.all([
      c.env.DB.prepare(
        `SELECT workspace_type, display_name, description, availability_status,
                self_service, sort_order
         FROM workspace_catalog ORDER BY sort_order ASC`,
      ).all<WorkspaceCatalogRecord>(),
      c.env.DB.prepare(
        `SELECT
           aw.id, aw.workspace_type, aw.display_name, aw.status,
           aw.created_at, aw.updated_at, aw.last_accessed_at,
           ws.id AS subscription_id, ws.status AS subscription_status,
           ws.billing_currency, ws.amount_minor,
           ws.platform_fee_bps AS subscription_fee_bps,
           pc.plan_code, pc.display_name AS plan_name,
           pc.entitlements_json
         FROM account_workspaces aw
         LEFT JOIN workspace_subscriptions ws ON ws.workspace_id = aw.id
         LEFT JOIN workspace_plan_catalog pc ON pc.id = ws.plan_id
         WHERE aw.owner_customer_id = ? AND aw.status = 'active'
         ORDER BY aw.created_at ASC`,
      )
        .bind(customer.id)
        .all<AccountWorkspaceRecord>(),
      c.env.DB.prepare(
        `SELECT id, workspace_type, plan_code, display_name,
                price_ngn_minor, price_usd_minor, billing_interval,
                platform_fee_bps, entitlements_json
         FROM workspace_plan_catalog
         WHERE is_active = 1
         ORDER BY workspace_type, sort_order ASC`,
      ).all<WorkspacePlanRecord>(),
    ]);

    if (
      !catalogResult.success ||
      !workspaceResult.success ||
      !planResult.success
    ) {
      throw new Error("Workspace data query failed.");
    }

    const workspaces = (workspaceResult.results ?? []).map((row) => ({
      id: row.id,
      type: row.workspace_type,
      name: row.display_name,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastAccessedAt: row.last_accessed_at,
      subscription: row.subscription_id
        ? {
            status: row.subscription_status,
            planCode: row.plan_code,
            planName: row.plan_name,
            billingCurrency: row.billing_currency,
            amountMinor: Number(row.amount_minor ?? 0),
            platformFeeBps: Number(row.subscription_fee_bps ?? 0),
            entitlements: parseJson(row.entitlements_json),
            legacyPlanCode:
              row.subscription_status === "legacy" ? customer.plan : null,
          }
        : null,
    }));

    const workspaceCatalog = (catalogResult.results ?? []).map((item) => ({
      type: item.workspace_type,
      name: item.display_name,
      description: item.description,
      status: item.availability_status,
      canSelfActivate: Boolean(item.self_service),
      activated: workspaces.some(
        (workspace) => workspace.type === item.workspace_type,
      ),
    }));

    const plans = (planResult.results ?? []).map((item) => ({
      id: item.id,
      workspaceType: item.workspace_type,
      code: item.plan_code,
      name: item.display_name,
      priceNgnMinor: item.price_ngn_minor,
      priceUsdMinor: item.price_usd_minor,
      billingInterval: item.billing_interval,
      platformFeeBps: Number(item.platform_fee_bps ?? 0),
      entitlements: parseJson(item.entitlements_json),
    }));

    return c.json({
      success: true,
      data: {
        currentWorkspaceType: customer.current_workspace_type || "dropship_meo",
        legacyMerchantPlan: customer.plan,
        workspaceCatalog,
        workspaces,
        plans,
      },
    });
  } catch (error) {
    console.error("Load account workspaces failed:", error);
    return c.json(
      { success: false, error: "Unable to load your workspaces." },
      500,
    );
  }
});

// A user can activate any available workspace without creating another login.
workspacesService.post("/activate", async (c) => {
  try {
    const customer = await getActiveCustomer(c);
    if (!customer) {
      return c.json(
        {
          success: false,
          error: "Customer account is unavailable or suspended.",
        },
        403,
      );
    }

    const body = await c.req.json<{ workspaceType?: string }>();
    const requestedType = String(body.workspaceType ?? "").trim();
    if (!isWorkspaceType(requestedType)) {
      return c.json(
        { success: false, error: "Select a valid workspace." },
        400,
      );
    }

    const definition = await c.env.DB.prepare(
      `SELECT workspace_type, display_name, availability_status, self_service
       FROM workspace_catalog WHERE workspace_type = ? LIMIT 1`,
    )
      .bind(requestedType)
      .first<{
        workspace_type: WorkspaceType;
        display_name: string;
        availability_status: string;
        self_service: number;
      }>();

    if (
      !definition ||
      definition.availability_status !== "active" ||
      !definition.self_service
    ) {
      return c.json(
        { success: false, error: "This workspace is not available yet." },
        409,
      );
    }

    const existing = await c.env.DB.prepare(
      `SELECT id FROM account_workspaces
       WHERE owner_customer_id = ? AND workspace_type = ? LIMIT 1`,
    )
      .bind(customer.id, requestedType)
      .first<{ id: string }>();

    const now = new Date().toISOString();
    let workspaceId = existing?.id;

    if (!workspaceId) {
      workspaceId = `workspace_${crypto.randomUUID()}`;
      const freePlan = await c.env.DB.prepare(
        `SELECT id, platform_fee_bps FROM workspace_plan_catalog
         WHERE workspace_type = ? AND plan_code = 'free' AND is_active = 1
         LIMIT 1`,
      )
        .bind(requestedType)
        .first<{ id: string; platform_fee_bps: number }>();

      if (!freePlan) {
        return c.json(
          {
            success: false,
            error: "The free starting plan is not configured.",
          },
          500,
        );
      }

      const results = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO account_workspaces (
             id, owner_customer_id, workspace_type, display_name,
             status, created_at, updated_at, last_accessed_at
           ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        ).bind(
          workspaceId,
          customer.id,
          requestedType,
          definition.display_name,
          now,
          now,
          now,
        ),
        c.env.DB.prepare(
          `INSERT INTO workspace_members (
             id, workspace_id, customer_id, role, permissions_json, created_at
           ) VALUES (?, ?, ?, 'owner', '{"all":true}', ?)`,
        ).bind(
          `membership_${crypto.randomUUID()}`,
          workspaceId,
          customer.id,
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
          `subscription_${crypto.randomUUID()}`,
          workspaceId,
          freePlan.id,
          freePlan.platform_fee_bps,
          now,
          now,
          now,
        ),
      ]);

      if (results.some((result) => !result.success)) {
        throw new Error("Workspace activation could not be completed.");
      }
    } else {
      await ensureFreeSubscription(c, workspaceId, requestedType, now);
      await c.env.DB.prepare(
        `UPDATE account_workspaces
         SET status = 'active', last_accessed_at = ?, updated_at = ?
         WHERE id = ? AND owner_customer_id = ?`,
      )
        .bind(now, now, workspaceId, customer.id)
        .run();
    }

    await c.env.DB.prepare(
      `UPDATE platform_customers
       SET current_workspace_type = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(requestedType, now, customer.id)
      .run();

    return c.json(
      {
        success: true,
        message: `${definition.display_name} is now active on your Zelstack account.`,
        data: {
          workspaceId,
          workspaceType: requestedType,
          name: definition.display_name,
        },
      },
      201,
    );
  } catch (error) {
    console.error("Workspace activation failed:", error);
    return c.json(
      {
        success: false,
        error: "Unable to activate this workspace. Please try again.",
      },
      500,
    );
  }
});

// Stores the user's preferred workspace. This does not change subscriptions.
workspacesService.post("/:workspaceType/select", async (c) => {
  try {
    const customer = await getActiveCustomer(c);
    if (!customer) {
      return c.json(
        {
          success: false,
          error: "Customer account is unavailable or suspended.",
        },
        403,
      );
    }

    const workspaceType = c.req.param("workspaceType");
    if (!isWorkspaceType(workspaceType)) {
      return c.json(
        { success: false, error: "Select a valid workspace." },
        400,
      );
    }

    const workspace = await c.env.DB.prepare(
      `SELECT id FROM account_workspaces
       WHERE owner_customer_id = ? AND workspace_type = ? AND status = 'active'
       LIMIT 1`,
    )
      .bind(customer.id, workspaceType)
      .first<{ id: string }>();

    if (!workspace) {
      return c.json(
        { success: false, error: "Activate this workspace first." },
        404,
      );
    }

    const now = new Date().toISOString();
    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE account_workspaces SET last_accessed_at = ?, updated_at = ? WHERE id = ?`,
      ).bind(now, now, workspace.id),
      c.env.DB.prepare(
        `UPDATE platform_customers SET current_workspace_type = ?, updated_at = ? WHERE id = ?`,
      ).bind(workspaceType, now, customer.id),
    ]);

    if (results.some((result) => !result.success)) {
      throw new Error("Unable to save the selected workspace.");
    }

    return c.json({ success: true, data: { workspaceType } });
  } catch (error) {
    console.error("Select workspace failed:", error);
    return c.json(
      { success: false, error: "Unable to switch workspaces." },
      500,
    );
  }
});

// Simulated subscription changes are available in local development only.
// Real Paystack checkout and recurring billing are intentionally not wired here.
workspacesService.post("/:workspaceType/mock-plan", async (c) => {
  try {
    const environment = String(
      c.env.ENVIRONMENT ?? "development",
    ).toLowerCase();
    if (
      environment === "production" &&
      c.env.ALLOW_MOCK_PLAN_SWITCH !== "true"
    ) {
      return c.json(
        {
          success: false,
          error: "Mock plan switching is disabled in production.",
        },
        403,
      );
    }

    const customer = await getActiveCustomer(c);
    if (!customer) {
      return c.json(
        {
          success: false,
          error: "Customer account is unavailable or suspended.",
        },
        403,
      );
    }

    const workspaceType = c.req.param("workspaceType");
    if (!isWorkspaceType(workspaceType) || workspaceType === "freelance_hub") {
      return c.json(
        { success: false, error: "This workspace cannot change plans." },
        400,
      );
    }

    const body = await c.req.json<{
      planCode?: string;
      billingCurrency?: "NGN" | "USD";
    }>();
    const planCode = String(body.planCode ?? "")
      .trim()
      .toLowerCase();
    const currency =
      body.billingCurrency === "NGN" || body.billingCurrency === "USD"
        ? body.billingCurrency
        : null;

    const [workspace, plan] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id FROM account_workspaces
         WHERE owner_customer_id = ? AND workspace_type = ? AND status = 'active'
         LIMIT 1`,
      )
        .bind(customer.id, workspaceType)
        .first<{ id: string }>(),
      c.env.DB.prepare(
        `SELECT id, plan_code, display_name, price_ngn_minor, price_usd_minor,
                billing_interval, platform_fee_bps
         FROM workspace_plan_catalog
         WHERE workspace_type = ? AND plan_code = ? AND is_active = 1
         LIMIT 1`,
      )
        .bind(workspaceType, planCode)
        .first<WorkspacePlanRecord>(),
    ]);

    if (!workspace) {
      return c.json(
        { success: false, error: "Activate this workspace first." },
        404,
      );
    }
    if (!plan) {
      return c.json(
        {
          success: false,
          error: "That plan is not available for this workspace.",
        },
        404,
      );
    }

    const isFree =
      Number(plan.price_ngn_minor ?? 0) === 0 &&
      Number(plan.price_usd_minor ?? 0) === 0;
    if (!isFree && !currency) {
      return c.json(
        { success: false, error: "Choose NGN or USD for this subscription." },
        400,
      );
    }

    const amountMinor = isFree
      ? 0
      : currency === "NGN"
        ? plan.price_ngn_minor
        : plan.price_usd_minor;

    if (amountMinor === null || amountMinor === undefined) {
      return c.json(
        {
          success: false,
          error: `This plan is not currently priced in ${currency}.`,
        },
        400,
      );
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const periodEnd = isFree ? null : addOneMonth(nowDate).toISOString();
    const status = isFree ? "free" : "active";

    const result = await c.env.DB.prepare(
      `INSERT INTO workspace_subscriptions (
         id, workspace_id, plan_id, status, billing_currency, amount_minor,
         platform_fee_bps, billing_interval, billing_provider,
         provider_subscription_id, current_period_start, current_period_end,
         cancel_at_period_end, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mock', NULL, ?, ?, 0, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         plan_id = excluded.plan_id,
         status = excluded.status,
         billing_currency = excluded.billing_currency,
         amount_minor = excluded.amount_minor,
         platform_fee_bps = excluded.platform_fee_bps,
         billing_interval = excluded.billing_interval,
         billing_provider = 'mock',
         provider_subscription_id = NULL,
         current_period_start = excluded.current_period_start,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = 0,
         updated_at = excluded.updated_at`,
    )
      .bind(
        `subscription_${crypto.randomUUID()}`,
        workspace.id,
        plan.id,
        status,
        isFree ? null : currency,
        Number(amountMinor),
        plan.platform_fee_bps,
        plan.billing_interval,
        now,
        periodEnd,
        now,
        now,
      )
      .run();

    if (!result.success) {
      throw new Error(result.error || "Unable to apply the simulated plan.");
    }

    return c.json({
      success: true,
      message: `${plan.display_name} has been applied as a simulated subscription. No payment was taken.`,
      data: {
        workspaceType,
        planCode: plan.plan_code,
        planName: plan.display_name,
        status,
        billingCurrency: isFree ? null : currency,
        amountMinor: Number(amountMinor),
        platformFeeBps: Number(plan.platform_fee_bps ?? 0),
        billingProvider: "mock",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
    });
  } catch (error) {
    console.error("Mock workspace plan change failed:", error);
    return c.json(
      { success: false, error: "Unable to change this workspace plan." },
      500,
    );
  }
});

export default workspacesService;
