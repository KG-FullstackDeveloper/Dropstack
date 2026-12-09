
import type { Context, MiddlewareHandler } from "hono";
import type { WorkerEnvironment } from "./types";

interface JwtPayload {
  sub?: string;
  id?: string;
  email?: string;
  role?: string | null;
  name?: string | null;
  exp?: number;
  iat?: number;
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(value.length + ((4 - (value.length % 4)) % 4), "=");

  const binary = atob(normalized);

  return Uint8Array.from(binary, (character) =>
    character.charCodeAt(0),
  );
}

async function importSigningKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) {
    throw new Error("JWT_SECRET must contain at least 32 characters.");
  }

  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function setMerchantCustomerId(
  c: Context<WorkerEnvironment>,
  email: string,
): Promise<void> {
  const customer = await c.env.DB.prepare(
    `SELECT id FROM platform_customers
     WHERE LOWER(email) = ?
     LIMIT 1`,
  )
    .bind(email.trim().toLowerCase())
    .first<{ id: string }>();

  if (customer) {
    c.set("customerId", customer.id);
  }
}

export async function createWorkerToken(
  payload: JwtPayload,
  secret: string,
  lifetimeSeconds = 3600,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);

  const header = { alg: "HS256", typ: "JWT" };

  const claims = {
    ...payload,
    iat: now,
    exp: now + lifetimeSeconds,
  };

  const encodedHeader = encodeBase64Url(JSON.stringify(header));
  const encodedPayload = encodeBase64Url(JSON.stringify(claims));
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;

  const key = await importSigningKey(secret);

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(unsignedToken),
  );

  const signatureBytes = new Uint8Array(signature);
  let binary = "";

  for (const byte of signatureBytes) {
    binary += String.fromCharCode(byte);
  }

  const encodedSignature = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  return `${unsignedToken}.${encodedSignature}`;
}

export async function verifyWorkerToken(
  token: string,
  secret: string,
): Promise<JwtPayload | null> {
  try {
    const parts = token.split(".");

    if (parts.length !== 3) return null;

    const [encodedHeader, encodedPayload, encodedSignature] = parts;

    const header = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(encodedHeader)),
    ) as { alg?: string; typ?: string };

    if (header.alg !== "HS256" || header.typ !== "JWT") {
      return null;
    }

    const key = await importSigningKey(secret);
    const signature = decodeBase64Url(encodedSignature);

    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signature as BufferSource,
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );

    if (!valid) return null;

    const payload = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(encodedPayload)),
    ) as JwtPayload;

    const now = Math.floor(Date.now() / 1000);
    const accountId = payload.sub ?? payload.id;

    if (
      typeof accountId !== "string" ||
      !accountId ||
      typeof payload.email !== "string" ||
      !payload.email ||
      typeof payload.exp !== "number" ||
      payload.exp <= now
    ) {
      return null;
    }

    return {
      ...payload,
      sub: accountId,
      id: accountId,
      role:
        typeof payload.role === "string"
          ? payload.role.trim()
          : null,
      name:
        typeof payload.name === "string" && payload.name.trim()
          ? payload.name.trim()
          : null,
    };
  } catch {
    return null;
  }
}

// Admin and store-owner authentication.
// Only recognized administrator roles are accepted.
export const workerAuthMiddleware: MiddlewareHandler<
  WorkerEnvironment
> = async (c, next) => {
  const authorization = c.req.header("Authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);

  if (!match) {
    return c.json(
      { success: false, error: "Authentication required." },
      401,
    );
  }

  const secret = c.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    return c.json(
      { success: false, error: "Authentication is not configured." },
      503,
    );
  }

  const payload = await verifyWorkerToken(match[1], secret);

  if (!payload) {
    return c.json(
      { success: false, error: "Invalid or expired session." },
      401,
    );
  }

  const adminId = payload.sub ?? payload.id;
  const role =
    typeof payload.role === "string" && payload.role.trim()
      ? payload.role.trim().toLowerCase()
      : "";

  if (!adminId || !payload.email) {
    return c.json(
      { success: false, error: "Invalid session." },
      401,
    );
  }

  if (role !== "store_owner") {
    return c.json(
      { success: false, error: "Administrator access required." },
      403,
    );
  }

  c.set("adminId", adminId);
  c.set("adminEmail", payload.email);
  c.set("adminName", payload.name ?? payload.email.split("@")[0]);
  c.set("adminRole", role);
  await setMerchantCustomerId(c, payload.email);

  await next();
};

// Customer authentication.
// Only signed customer tokens can access customer endpoints.
export const customerAuthMiddleware: MiddlewareHandler<
  WorkerEnvironment
> = async (c, next) => {
  const authorization = c.req.header("Authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);

  if (!match) {
    return c.json(
      { success: false, error: "Authentication required." },
      401,
    );
  }

  const secret = c.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    return c.json(
      { success: false, error: "Authentication is not configured." },
      503,
    );
  }

  const payload = await verifyWorkerToken(match[1], secret);

  if (!payload) {
    return c.json(
      { success: false, error: "Invalid or expired session." },
      401,
    );
  }

  const customerId = payload.sub ?? payload.id;
  const role =
    typeof payload.role === "string"
      ? payload.role.trim().toLowerCase()
      : "";

  if (!customerId || !payload.email) {
    return c.json(
      { success: false, error: "Invalid session." },
      401,
    );
  }

  if (role !== "customer") {
    return c.json(
      { success: false, error: "Customer access required." },
      403,
    );
  }

  c.set("adminId", customerId);
  c.set("adminEmail", payload.email);
  c.set("adminName", payload.name ?? payload.email.split("@")[0]);
  c.set("adminRole", "customer");
  c.set("customerId", customerId);
  c.set("customerRole", "customer");

  await next();
}

export function getAuthenticatedAdmin(
  c: Context<WorkerEnvironment>,
) {
  return {
    id: c.get("adminId"),
    email: c.get("adminEmail"),
  };
}

/**
 * Authenticates a customer or merchant account.
 * Services using this middleware MUST branch on adminRole and scope every
 * customer query to customerId. It never upgrades a customer token to admin.
 */
export const accountAuthMiddleware: MiddlewareHandler<
  WorkerEnvironment
> = async (c, next) => {
  const authorization = c.req.header("Authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);

  if (!match) {
    return c.json(
      { success: false, error: "Authentication required." },
      401,
    );
  }

  const secret = c.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    return c.json(
      { success: false, error: "Authentication is not configured." },
      503,
    );
  }

  const payload = await verifyWorkerToken(match[1], secret);

  if (!payload) {
    return c.json(
      {
        success: false,
        error: "Your session has expired. Please log in again.",
      },
      401,
    );
  }

  const id = payload.sub ?? payload.id;
  const role = String(payload.role ?? "").trim().toLowerCase();

  if (
    !id ||
    !payload.email ||
    !["customer", "store_owner"].includes(role)
  ) {
    return c.json(
      { success: false, error: "Invalid session." },
      401,
    );
  }

  c.set("adminId", id);
  c.set("adminEmail", payload.email);
  c.set("adminName", payload.name ?? payload.email.split("@")[0]);
  c.set("adminRole", role);

  if (role === "customer") {
    c.set("customerId", id);
    c.set("customerRole", "customer");
  } else {
    await setMerchantCustomerId(c, payload.email);
  }

  await next();
};
