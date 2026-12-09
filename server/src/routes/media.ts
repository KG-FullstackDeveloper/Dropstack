import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";

export type CloudinaryResourceType = "image" | "video";

type CloudinaryBindings = {
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
};

type MediaContext = {
  env: CloudinaryBindings;
};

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

function getCloudinaryConfig(context: MediaContext) {
  // Cloudflare Worker secrets/vars are available on context.env.
  // process.env is retained for the local Node.js development server.
  const workerEnv = context.env || {};
  const nodeEnv = typeof process !== "undefined" ? process.env : undefined;

  return {
    cloudName: String(
      workerEnv.CLOUDINARY_CLOUD_NAME ?? nodeEnv?.CLOUDINARY_CLOUD_NAME ?? "",
    ).trim(),
    apiKey: String(
      workerEnv.CLOUDINARY_API_KEY ?? nodeEnv?.CLOUDINARY_API_KEY ?? "",
    ).trim(),
    apiSecret: String(
      workerEnv.CLOUDINARY_API_SECRET ?? nodeEnv?.CLOUDINARY_API_SECRET ?? "",
    ).trim(),
  };
}

function missingCloudinarySettings(
  config: ReturnType<typeof getCloudinaryConfig>,
) {
  const missing: string[] = [];
  if (!config.cloudName) missing.push("CLOUDINARY_CLOUD_NAME");
  if (!config.apiKey) missing.push("CLOUDINARY_API_KEY");
  if (!config.apiSecret) missing.push("CLOUDINARY_API_SECRET");
  return missing;
}

async function createCloudinarySignature(
  params: Record<string, string>,
  apiSecret: string,
): Promise<string> {
  // Cloudinary requires signed parameters in alphabetical order.
  const payload = Object.entries(params)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");

  // Web Crypto works in both Cloudflare Workers and modern Node.js.
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(`${payload}${apiSecret}`),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function buildCloudinaryFolder(
  resource: unknown,
  resourceType: CloudinaryResourceType,
): string {
  const scope = normalizeResourceValue(resource);
  const suffix = resourceType === "image" ? "images" : "videos";

  return `zelstack/${scope}/${suffix}`;
}

const media = new Hono<{ Bindings: CloudinaryBindings }>();
media.use("*", authMiddleware);

media.post("/signature", async (c) => {
  const config = getCloudinaryConfig(c);
  const missing = missingCloudinarySettings(config);

  if (missing.length) {
    return c.json(
      {
        success: false,
        error: "Cloudinary upload is not configured on this server.",
        details: `Missing configuration: ${missing.join(", ")}.`,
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
  const folder = buildCloudinaryFolder(scope, resourceType);
  const publicId = normalizePublicId(body.publicId);
  const timestamp = Math.floor(Date.now() / 1000);
  const signedParams: Record<string, string> = {
    folder,
    timestamp: String(timestamp),
  };

  if (publicId) signedParams.public_id = publicId;

  const signature = await createCloudinarySignature(
    signedParams,
    config.apiSecret,
  );

  return c.json({
    success: true,
    data: {
      cloudName: config.cloudName,
      apiKey: config.apiKey,
      timestamp,
      signature,
      folder,
      resourceType,
      scope,
      ...(publicId ? { publicId } : {}),
    },
  });
});

media.post("/delete", async (c) => {
  const config = getCloudinaryConfig(c);
  const missing = missingCloudinarySettings(config);

  if (missing.length) {
    return c.json(
      {
        success: false,
        error: "Cloudinary media management is not configured on this server.",
        details: `Missing configuration: ${missing.join(", ")}.`,
      },
      503,
    );
  }

  let body: { resourceType?: unknown; publicId?: unknown };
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
  const signature = await createCloudinarySignature(
    { public_id: publicId, timestamp: String(timestamp) },
    config.apiSecret,
  );

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/${resourceType}/destroy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        public_id: publicId,
        api_key: config.apiKey,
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
    data: { publicId, resourceType, result: result.result || "ok" },
  });
});

export default media;
