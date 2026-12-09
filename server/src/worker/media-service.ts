import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";
import { accountAuthMiddleware } from "./auth";

export type CloudinaryResourceType = "image" | "video";

const normalizeResourceValue = (value: unknown): string => {
  if (typeof value !== "string") return "products";

  const cleaned = value.trim().toLowerCase();
  if (!cleaned) return "products";

  return cleaned
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/\/+$/g, "")
    .replace(/\/{2,}/g, "/")
    .replace(/^\./, "");
};

const normalizePublicId = (value: unknown): string => {
  if (typeof value !== "string") return "";

  const cleaned = value.trim();
  if (!cleaned) return "";

  return cleaned
    .replace(/^\/+/, "")
    .replace(/\\/g, "/")
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9/_-]+/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/^\./, "");
};

export function buildCloudinaryFolder(
  resource: unknown,
  resourceType: CloudinaryResourceType,
): string {
  const scope = normalizeResourceValue(resource);
  const suffix = resourceType === "image" ? "images" : "videos";

  return `zelstack/${scope}/${suffix}`;
}

async function createCloudinarySignature(payload: string): Promise<string> {
  // Cloudinary signatures use SHA-1(params + API secret), not HMAC-SHA1.
  // The payload passed here already contains the API secret at the end.
  const digest = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(payload),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const mediaService = new Hono<WorkerEnvironment>();
mediaService.use("*", accountAuthMiddleware);

mediaService.post("/signature", async (c) => {
  const cloudName = (c.env.CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (c.env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (c.env.CLOUDINARY_API_SECRET || "").trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return c.json(
      {
        success: false,
        error:
          "Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET for the worker environment.",
      },
      503,
    );
  }

  let body: {
    resourceType?: unknown;
    resource?: unknown;
    scope?: unknown;
    publicId?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: "Invalid media request." }, 400);
  }

  const resourceType =
    body.resourceType === "image" || body.resourceType === "video"
      ? body.resourceType
      : null;

  if (!resourceType) {
    return c.json(
      { success: false, error: "Choose an image or video upload." },
      400,
    );
  }

  const scope = normalizeResourceValue(
    body.resource ?? body.scope ?? "products",
  );
  const isCustomer =
    String(c.get("adminRole") || "").toLowerCase() === "customer";
  const folder = isCustomer
    ? `zelstack/customers/${String(c.get("customerId"))}/${scope}/${resourceType === "image" ? "images" : "videos"}`
    : buildCloudinaryFolder(scope, resourceType);
  const publicId = normalizePublicId(body.publicId);
  const timestamp = Math.floor(Date.now() / 1000);
  const payloadParts = [`folder=${folder}`];

  if (publicId) {
    payloadParts.push(`public_id=${publicId}`);
  }

  payloadParts.push(`timestamp=${timestamp}`);
  const payload = `${payloadParts.join("&")}${apiSecret}`;
  const signature = await createCloudinarySignature(payload);

  return c.json({
    success: true,
    data: {
      cloudName,
      apiKey,
      timestamp,
      signature,
      folder,
      resourceType,
      scope,
      ...(publicId ? { publicId } : {}),
    },
  });
});

mediaService.post("/delete", async (c) => {
  const cloudName = (c.env.CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (c.env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (c.env.CLOUDINARY_API_SECRET || "").trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return c.json(
      {
        success: false,
        error:
          "Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET for the worker environment.",
      },
      503,
    );
  }

  let body: {
    publicId?: unknown;
    resourceType?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: "Invalid media request." }, 400);
  }

  const resourceType =
    body.resourceType === "image" || body.resourceType === "video"
      ? body.resourceType
      : null;
  const publicId = normalizePublicId(body.publicId);
  const isCustomer =
    String(c.get("adminRole") || "").toLowerCase() === "customer";
  const customerPrefix = `zelstack/customers/${String(c.get("customerId"))}/`;

  if (isCustomer && !publicId.startsWith(customerPrefix)) {
    return c.json(
      {
        success: false,
        error: "You cannot delete media outside your account.",
      },
      403,
    );
  }

  if (!resourceType || !publicId) {
    return c.json(
      {
        success: false,
        error: "Provide a valid Cloudinary resource type and public ID.",
      },
      400,
    );
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const payload = `public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
  const signature = await createCloudinarySignature(payload);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        public_id: publicId,
        api_key: apiKey,
        timestamp: String(timestamp),
        signature,
      }).toString(),
    },
  );

  const result = (await response.json().catch(() => ({}))) as {
    result?: string;
    error?: { message?: string };
  };

  if (!response.ok || (result.result && result.result !== "ok")) {
    return c.json(
      {
        success: false,
        error:
          result.error?.message ||
          "Cloudinary was unable to delete this asset.",
      },
      500,
    );
  }

  return c.json({
    success: true,
    data: {
      publicId,
      resourceType,
      result: result.result || "ok",
    },
  });
});

export default mediaService;
