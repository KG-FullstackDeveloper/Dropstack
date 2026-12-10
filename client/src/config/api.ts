const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();

if (!configuredApiUrl) {
  throw new Error(
    "VITE_API_URL is required. Configure the Cloudflare Worker API origin before starting or building Zelstack.",
  );
}

const normalized = configuredApiUrl.replace(/\/+$/, "").replace(/\/api$/i, "");
let parsed: URL;

try {
  parsed = new URL(normalized);
} catch {
  throw new Error("VITE_API_URL must be a valid absolute Worker URL.");
}

if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
  throw new Error("VITE_API_URL must be the Worker origin without a path, query, or fragment.");
}

const localHosts = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);
const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
const isLocal = localHosts.has(hostname);

if (import.meta.env.PROD && (isLocal || parsed.protocol !== "https:")) {
  throw new Error("Production builds require an HTTPS Cloudflare Worker URL.");
}
if (import.meta.env.PROD && (hostname === "pages.dev" || hostname.endsWith(".pages.dev"))) {
  throw new Error("VITE_API_URL must point to a Worker API, not the Cloudflare Pages site.");
}

export const API_ORIGIN = normalized;
export const API_URL = `${API_ORIGIN}/api`;

