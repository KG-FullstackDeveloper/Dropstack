import type { MiddlewareHandler } from "hono";
import jwt from "jsonwebtoken";

export interface AuthVariables {
  adminId: string;
  adminEmail: string;
  adminName: string;
  adminRole: string;
  customerId?: string;
}

interface AdminJwtPayload {
  sub?: string;
  email: string;
  name: string;
  role?: string | null;
}

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error(
    "JWT_SECRET is required. Configure it in the server environment before starting the API.",
  );
}

export const authMiddleware: MiddlewareHandler<{
  Variables: AuthVariables;
}> = async (c, next) => {
  const authHeader = c.req.header("Authorization");

  if (!authHeader?.startsWith("Bearer ")) {
    return c.json(
      {
        success: false,
        error: "Unauthorized. Missing or invalid Authorization header.",
      },
      401,
    );
  }

  try {
    const decoded = jwt.verify(
      authHeader.slice(7),
      JWT_SECRET,
    ) as AdminJwtPayload;

    const adminId = decoded.sub;

    if (!adminId) {
      return c.json(
        { success: false, error: "Unauthorized. Invalid session payload." },
        401,
      );
    }

    const normalizedRole = String(decoded.role || "").trim().toLowerCase();

    if (normalizedRole !== "store_owner") {
      return c.json({ success: false, error: "Merchant access required." }, 403);
    }

    if (typeof decoded.email !== "string" || !decoded.email.trim()) {
      return c.json({ success: false, error: "Invalid merchant session." }, 401);
    }

    c.set("adminId", adminId);
    c.set("adminEmail", decoded.email.trim().toLowerCase());
    c.set("adminName", typeof decoded.name === "string" ? decoded.name : "");
    c.set("adminRole", normalizedRole);

    await next();
  } catch {
    return c.json(
      { success: false, error: "Unauthorized. Invalid or expired token." },
      401,
    );
  }
};
