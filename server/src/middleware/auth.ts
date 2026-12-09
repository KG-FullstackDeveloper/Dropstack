import type { MiddlewareHandler } from "hono";
import jwt from "jsonwebtoken";

export interface AuthVariables {
  adminId: string;
  adminEmail: string;
  adminName: string;
  adminRole: string;
  customerId?: string;
  customerRole?: string;
}

interface AdminJwtPayload {
  id?: string;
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

    const adminId = decoded.id ?? decoded.sub;

    if (!adminId) {
      return c.json(
        { success: false, error: "Unauthorized. Invalid session payload." },
        401,
      );
    }

    const normalizedRole = String(decoded.role || "store_owner").trim().toLowerCase();

    if (normalizedRole !== "store_owner" && normalizedRole !== "customer") {
      return c.json({ success: false, error: "Administrator access required." }, 403);
    }

    c.set("adminId", adminId);
    c.set("adminEmail", decoded.email);
    c.set("adminName", decoded.name);
    c.set("adminRole", normalizedRole);

    if (normalizedRole.toLowerCase() === "customer") {
      c.set("customerId", adminId);
      c.set("customerRole", "customer");
    }

    await next();
  } catch {
    return c.json(
      { success: false, error: "Unauthorized. Invalid or expired token." },
      401,
    );
  }
};
