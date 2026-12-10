import { Hono } from "hono";
import { db } from "../database/db";
import { authMiddleware } from "../middleware/auth";
import { createId } from "../utils/id";
import { recordAuditEvent } from "../services/auditLogService";

const workspaces = new Hono();
const validTypes = new Set(["dropship_meo", "digital_products", "affiliate_marketing", "freelance_hub"]);

function customerId(c: any): string | null {
  const email = String(c.get("adminEmail") || "").trim().toLowerCase();
  if (!email) return null;
  const row = db.prepare("SELECT id FROM platform_customers WHERE LOWER(email) = ? LIMIT 1")
    .get(email) as { id: string } | undefined;
  return row?.id || null;
}

function parseJson(value: unknown) {
  try { return JSON.parse(String(value || "{}")); } catch { return {}; }
}

function ensureLegacyWorkspace(id: string) {
  const customer = db.prepare("SELECT plan FROM platform_customers WHERE id = ? AND status = 'active' LIMIT 1")
    .get(id) as { plan: string } | undefined;
  if (!customer) return false;
  const now = new Date().toISOString();
  const workspaceId = `workspace_legacy_${id}`;
  db.prepare(`INSERT OR IGNORE INTO account_workspaces
    (id, owner_customer_id, workspace_type, display_name, status, created_at, updated_at)
    VALUES (?, ?, 'dropship_meo', 'Dropshipping / MEO', 'active', ?, ?)`)
    .run(workspaceId, id, now, now);
  db.prepare(`INSERT OR IGNORE INTO workspace_subscriptions
    (id, workspace_id, plan_id, status, amount_minor, platform_fee_bps, created_at, updated_at)
    VALUES (?, ?, 'plan_dropship_free', 'legacy', 0, 0, ?, ?)`)
    .run(`subscription_legacy_${id}`, workspaceId, now, now);
  db.prepare(`INSERT OR IGNORE INTO workspace_members
    (id, workspace_id, customer_id, role, permissions_json, status, created_at, updated_at)
    VALUES (?, ?, ?, 'owner', '{"all":true}', 'active', ?, ?)`)
    .run(`membership_legacy_${id}`, workspaceId, id, now, now);
  return true;
}

workspaces.use("*", authMiddleware);

workspaces.get("/", (c) => {
  const id = customerId(c);
  if (!id || !ensureLegacyWorkspace(id)) {
    return c.json({ success: false, error: "Customer account is unavailable." }, 403);
  }
  const customer = db.prepare("SELECT plan, current_workspace_type FROM platform_customers WHERE id = ?")
    .get(id) as { plan: string; current_workspace_type: string };
  const rows = db.prepare(`SELECT aw.*, ws.status AS subscription_status, ws.billing_currency,
    ws.amount_minor, ws.platform_fee_bps, pc.plan_code, pc.display_name AS plan_name, pc.entitlements_json
    FROM account_workspaces aw
    LEFT JOIN workspace_subscriptions ws ON ws.workspace_id = aw.id
    LEFT JOIN workspace_plan_catalog pc ON pc.id = ws.plan_id
    WHERE aw.owner_customer_id = ? AND aw.status = 'active' ORDER BY aw.created_at`).all(id) as any[];
  const catalog = db.prepare("SELECT * FROM workspace_catalog ORDER BY sort_order").all() as any[];
  const plans = db.prepare("SELECT * FROM workspace_plan_catalog WHERE is_active = 1 ORDER BY workspace_type, sort_order").all() as any[];

  return c.json({ success: true, data: {
    currentWorkspaceType: customer.current_workspace_type || "dropship_meo",
    legacyMerchantPlan: customer.plan,
    workspaceCatalog: catalog.map((row) => ({
      type: row.workspace_type, name: row.display_name, description: row.description,
      status: row.availability_status, canSelfActivate: Boolean(row.self_service),
      activated: rows.some((workspace) => workspace.workspace_type === row.workspace_type),
    })),
    workspaces: rows.map((row) => ({
      id: row.id, type: row.workspace_type, name: row.display_name, status: row.status,
      createdAt: row.created_at, updatedAt: row.updated_at, lastAccessedAt: row.last_accessed_at,
      subscription: row.plan_code ? {
        status: row.subscription_status, planCode: row.plan_code, planName: row.plan_name,
        billingCurrency: row.billing_currency, amountMinor: Number(row.amount_minor || 0),
        platformFeeBps: Number(row.platform_fee_bps || 0), entitlements: parseJson(row.entitlements_json),
        legacyPlanCode: row.subscription_status === "legacy" ? customer.plan : null,
      } : null,
    })),
    plans: plans.map((row) => ({
      id: row.id, workspaceType: row.workspace_type, code: row.plan_code, name: row.display_name,
      priceNgnMinor: row.price_ngn_minor, priceUsdMinor: row.price_usd_minor,
      billingInterval: row.billing_interval, platformFeeBps: Number(row.platform_fee_bps || 0),
      entitlements: parseJson(row.entitlements_json),
    })),
  }});
});

workspaces.post("/activate", async (c) => {
  const id = customerId(c);
  const body = await c.req.json<{ workspaceType?: string }>();
  const type = String(body.workspaceType || "");
  if (!id) return c.json({ success: false, error: "Customer sign-in required." }, 401);
  if (!validTypes.has(type) || type === "freelance_hub") {
    return c.json({ success: false, error: "This workspace is not available." }, 400);
  }
  const definition = db.prepare("SELECT display_name FROM workspace_catalog WHERE workspace_type = ? AND self_service = 1 AND availability_status = 'active'")
    .get(type) as { display_name: string } | undefined;
  if (!definition) return c.json({ success: false, error: "This workspace cannot be activated." }, 400);
  const now = new Date().toISOString();
  let row = db.prepare("SELECT id FROM account_workspaces WHERE owner_customer_id = ? AND workspace_type = ?")
    .get(id, type) as { id: string } | undefined;
  if (!row) {
    row = { id: createId("workspace") };
    const plan = db.prepare("SELECT id, platform_fee_bps FROM workspace_plan_catalog WHERE workspace_type = ? AND plan_code = 'free'")
      .get(type) as { id: string; platform_fee_bps: number };
    db.transaction(() => {
      db.prepare(`INSERT INTO account_workspaces
        (id, owner_customer_id, workspace_type, display_name, status, created_at, updated_at, last_accessed_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`).run(row!.id, id, type, definition.display_name, now, now, now);
      db.prepare(`INSERT INTO workspace_subscriptions
        (id, workspace_id, plan_id, status, amount_minor, platform_fee_bps, created_at, updated_at)
        VALUES (?, ?, ?, 'free', 0, ?, ?, ?)`).run(createId("subscription"), row!.id, plan.id, plan.platform_fee_bps, now, now);
      db.prepare(`INSERT INTO workspace_members
        (id, workspace_id, customer_id, role, permissions_json, status, created_at, updated_at)
        VALUES (?, ?, ?, 'owner', '{"all":true}', 'active', ?, ?)`)
        .run(createId("membership"), row!.id, id, now, now);
    })();
  }
  db.prepare("UPDATE platform_customers SET current_workspace_type = ?, updated_at = ? WHERE id = ?").run(type, now, id);
  recordAuditEvent({ actorId: id, actorRole: "customer", workspaceId: row.id,
    action: "workspace.activated", resourceType: "workspace", resourceId: row.id,
    metadata: { workspaceType: type } });
  return c.json({ success: true, data: { workspaceId: row.id, workspaceType: type, name: definition.display_name } }, 201);
});

workspaces.post("/:workspaceType/select", (c) => {
  const id = customerId(c);
  const type = c.req.param("workspaceType");
  if (!id || !validTypes.has(type)) return c.json({ success: false, error: "Invalid workspace." }, 400);
  const row = db.prepare("SELECT id FROM account_workspaces WHERE owner_customer_id = ? AND workspace_type = ? AND status = 'active'")
    .get(id, type) as { id: string } | undefined;
  if (!row) return c.json({ success: false, error: "Activate this workspace first." }, 404);
  const now = new Date().toISOString();
  db.prepare("UPDATE account_workspaces SET last_accessed_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
  db.prepare("UPDATE platform_customers SET current_workspace_type = ?, updated_at = ? WHERE id = ?").run(type, now, id);
  recordAuditEvent({ actorId: id, actorRole: "customer", workspaceId: row.id,
    action: "workspace.selected", resourceType: "workspace", resourceId: row.id,
    metadata: { workspaceType: type } });
  return c.json({ success: true, data: { workspaceType: type } });
});

workspaces.post("/:workspaceType/mock-plan", async (c) => {
  if (process.env.NODE_ENV === "production") return c.json({ success: false, error: "Mock plan switching is disabled in production." }, 403);
  const id = customerId(c);
  const type = c.req.param("workspaceType");
  const body = await c.req.json<{ planCode?: string; billingCurrency?: string }>();
  const workspace = db.prepare("SELECT id FROM account_workspaces WHERE owner_customer_id = ? AND workspace_type = ? AND status = 'active'")
    .get(id, type) as { id: string } | undefined;
  const plan = db.prepare("SELECT * FROM workspace_plan_catalog WHERE workspace_type = ? AND plan_code = ? AND is_active = 1")
    .get(type, body.planCode) as any;
  if (!workspace || !plan) return c.json({ success: false, error: "Workspace or plan not found." }, 404);
  const currency = body.billingCurrency === "NGN" ? "NGN" : "USD";
  const amount = currency === "NGN" ? plan.price_ngn_minor : plan.price_usd_minor;
  if (amount == null) return c.json({ success: false, error: `This plan is not priced in ${currency}.` }, 400);
  const existing = db.prepare("SELECT plan_id, status FROM workspace_subscriptions WHERE workspace_id = ?")
    .get(workspace.id) as { plan_id: string; status: string } | undefined;
  const nextStatus = Number(amount) === 0 ? "free" : "active";
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(`UPDATE workspace_subscriptions SET plan_id = ?, status = ?, billing_currency = ?,
      amount_minor = ?, platform_fee_bps = ?, billing_provider = 'mock', updated_at = ? WHERE workspace_id = ?`)
      .run(plan.id, nextStatus, currency, amount, plan.platform_fee_bps, now, workspace.id);
    db.prepare(`INSERT INTO subscription_history
      (id, workspace_id, previous_plan_id, next_plan_id, previous_status, next_status,
       billing_currency, amount_minor, change_reason, changed_by_id, changed_by_role, effective_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local_mock_switch', ?, 'customer', ?, ?)`)
      .run(createId("subscription_event"), workspace.id, existing?.plan_id || null, plan.id,
        existing?.status || null, nextStatus, currency, amount, id, now, now);
  })();
  recordAuditEvent({ actorId: id, actorRole: "customer", workspaceId: workspace.id,
    action: "subscription.mock_plan_changed", resourceType: "subscription", resourceId: workspace.id,
    metadata: { workspaceType: type, previousPlanId: existing?.plan_id || null, nextPlanId: plan.id } });
  return c.json({ success: true, data: { workspaceType: type, planCode: plan.plan_code } });
});

export default workspaces;
