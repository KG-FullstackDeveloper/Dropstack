import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const testDirectory = mkdtempSync(path.join(tmpdir(), "zelstack-workspaces-"));
process.env.DATABASE_PATH = path.join(testDirectory, "test.db");
process.env.JWT_SECRET =
  "workspace-security-test-secret-more-than-32-characters";
process.env.NODE_ENV = "test";

const [{ db }, { default: admin }, { default: workspaces }, jwt] =
  await Promise.all([
    import("../src/database/db.ts"),
    import("../src/routes/admin.ts"),
    import("../src/routes/workspaces.ts"),
    import("jsonwebtoken"),
  ]);

const now = new Date().toISOString();
db.prepare(
  `INSERT INTO platform_customers
  (id, name, email, plan, status, store_limit, stores_used, password_hash, role, created_at, updated_at)
  VALUES (?, ?, ?, 'starter', 'active', 1, 0, 'unused', 'customer', ?, ?)`,
).run(
  "customer-security-test",
  "Business Owner",
  "business@example.invalid",
  now,
  now,
);

const merchantToken = jwt.default.sign(
  {
    id: "admin-security-test",
    sub: "admin-security-test",
    email: "business@example.invalid",
    name: "Business Owner",
    role: "store_owner",
  },
  process.env.JWT_SECRET,
);
const customerToken = jwt.default.sign(
  { sub: "customer-security-test", email: "business@example.invalid", role: "customer" },
  process.env.JWT_SECRET,
);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

test("admin router does not expose global reset or platform audit endpoints", async () => {
  for (const path of ["/system-reset", "/platform-owner/audit-logs"]) {
    const response = await admin.request(path, {
      headers: auth(customerToken),
    });
    assert.equal(response.status, 403);
  }

  const merchantDashboard = await admin.request("/stats", {
    headers: auth(customerToken),
  });
  assert.equal(merchantDashboard.status, 403);
});

test("customer role tokens cannot access merchant workspace routes", async () => {
  const response = await workspaces.request("/", { headers: auth(customerToken) });
  assert.equal(response.status, 403);
});

test("Freelance Hub cannot be activated in phase one", async () => {
  const response = await workspaces.request("/activate", {
    method: "POST",
    headers: { ...auth(merchantToken), "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceType: "freelance_hub" }),
  });
  assert.equal(response.status, 400);
});

test("business workspace activation is independent and audited", async () => {
  const response = await workspaces.request("/activate", {
    method: "POST",
    headers: { ...auth(merchantToken), "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceType: "digital_products" }),
  });
  assert.equal(response.status, 201);

  const activated = db
    .prepare(
      `SELECT workspace_type FROM account_workspaces
    WHERE owner_customer_id = ? ORDER BY workspace_type`,
    )
    .all("customer-security-test") as Array<{ workspace_type: string }>;
  assert.deepEqual(
    activated.map((row) => row.workspace_type),
    ["digital_products"],
  );

  const affiliate = db
    .prepare(
      `SELECT 1 FROM account_workspaces
    WHERE owner_customer_id = ? AND workspace_type = 'affiliate_marketing'`,
    )
    .get("customer-security-test");
  assert.equal(affiliate, undefined);

  const audit = db
    .prepare(
      `SELECT action FROM audit_logs
    WHERE actor_id = ? AND action = 'workspace.activated'`,
    )
    .get("customer-security-test") as { action: string } | undefined;
  assert.equal(audit?.action, "workspace.activated");
});

after(() => {
  db.close();
  rmSync(testDirectory, { recursive: true, force: true });
});
