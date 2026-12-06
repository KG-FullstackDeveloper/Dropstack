const API_ORIGIN = (import.meta.env.VITE_API_URL || "http://localhost:4000")
  .replace(/\/+$/, "")
  .replace(/\/api$/i, "");

const API_URL = `${API_ORIGIN}/api`;

interface ApiResponse<T> {
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
  details?: string;
}

export type WorkspaceType =
  | "dropship_meo"
  | "digital_products"
  | "affiliate_marketing"
  | "freelance_hub";

export interface CustomerSession {
  id: string;
  name: string;
  email: string;
  company?: string | null;
  plan: string;
  role: string;
  status: string;
  subscriptionExpiresAt?: string | null;
  storeLimit: number;
  storesUsed: number;
  currentWorkspaceType?: WorkspaceType;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkspaceCatalogItem {
  type: WorkspaceType;
  name: string;
  description: string;
  status: "active" | "coming_soon" | "disabled";
  canSelfActivate: boolean;
  activated: boolean;
}

export interface WorkspacePlan {
  id: string;
  workspaceType: WorkspaceType;
  code: string;
  name: string;
  priceNgnMinor: number | null;
  priceUsdMinor: number | null;
  billingInterval: string;
  platformFeeBps: number;
  entitlements: Record<string, unknown>;
}

export interface AccountWorkspace {
  id: string;
  type: WorkspaceType;
  name: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt?: string | null;
  subscription: {
    status: string | null;
    planCode: string | null;
    planName: string | null;
    billingCurrency: "NGN" | "USD" | null;
    amountMinor: number;
    platformFeeBps: number;
    entitlements: Record<string, unknown>;
    legacyPlanCode?: string | null;
  } | null;
}

export interface AccountWorkspacesResponse {
  currentWorkspaceType: WorkspaceType;
  legacyMerchantPlan: string;
  workspaceCatalog: WorkspaceCatalogItem[];
  workspaces: AccountWorkspace[];
  plans: WorkspacePlan[];
}

function getToken(): string | null {
  return localStorage.getItem("customer_token");
}

function notifyCustomerAuthChanged(): void {
  window.dispatchEvent(new Event("meo:customer-auth-changed"));
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers);

  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });

  const contentType = response.headers.get("content-type") || "";
  let result: unknown;

  if (contentType.includes("application/json")) {
    result = await response.json();
  } else {
    result = await response.text();
  }

  if (!response.ok) {
    let errorMessage = `Request failed with status ${response.status}.`;
    let details = "";

    if (result && typeof result === "object") {
      const body = result as ApiResponse<unknown>;

      if (body.error) {
        errorMessage = body.error;
      } else if (body.message) {
        errorMessage = body.message;
      }

      if (typeof body.details === "string") {
        details = body.details.trim();
      }
    }

    if (response.status === 401) {
      localStorage.removeItem("customer_token");
      notifyCustomerAuthChanged();
    }

    throw new Error(details ? `${errorMessage} ${details}` : errorMessage);
  }

  if (result && typeof result === "object") {
    const body = result as ApiResponse<T>;

    if (body.success === false) {
      throw new Error(body.error || body.message || "Request failed.");
    }

    if ("data" in body) {
      return body.data as T;
    }
  }

  return result as T;
}

export async function registerCustomer(input: {
  name: string;
  email: string;
  password: string;
  company?: string | null;
  workspaceType?: Exclude<WorkspaceType, "freelance_hub">;
}): Promise<{ token: string; customer: CustomerSession; workspace?: { id: string; type: WorkspaceType; name: string; planCode: string } }> {
  const result = await request<{
    token: string;
    customer: CustomerSession;
    workspace?: { id: string; type: WorkspaceType; name: string; planCode: string };
  }>("/auth/customer/register", {
    method: "POST",
    body: JSON.stringify(input),
  });

  if (result.token) {
    // Keep a customer session separate from administrator sessions.
    localStorage.removeItem("admin_token");
    localStorage.setItem("customer_token", result.token);
    notifyCustomerAuthChanged();
  }

  return result;
}

export async function loginCustomer(input: {
  email: string;
  password: string;
}): Promise<{ token: string; customer: CustomerSession }> {
  const result = await request<{
    token: string;
    customer: CustomerSession;
  }>("/auth/customer/login", {
    method: "POST",
    body: JSON.stringify(input),
  });

  if (result.token) {
    localStorage.removeItem("admin_token");
    localStorage.setItem("customer_token", result.token);
    notifyCustomerAuthChanged();
  }

  return result;
}

export async function getCustomerSession(): Promise<CustomerSession> {
  return request<CustomerSession>("/customers/me");
}

export async function getCustomerDashboard(): Promise<{
  id: string;
  name: string;
  email: string;
  company?: string | null;
  plan: string;
  status: string;
  storeLimit: number;
  storesUsed: number;
  subscriptionExpiresAt?: string | null;
  currentWorkspaceType?: WorkspaceType;
  createdAt?: string;
}> {
  return request("/customers/dashboard");
}

export async function getAccountWorkspaces(): Promise<AccountWorkspacesResponse> {
  return request<AccountWorkspacesResponse>("/workspaces");
}

export async function activateWorkspace(
  workspaceType: Exclude<WorkspaceType, "freelance_hub">,
): Promise<{ workspaceId: string; workspaceType: WorkspaceType; name: string }> {
  return request("/workspaces/activate", {
    method: "POST",
    body: JSON.stringify({ workspaceType }),
  });
}

export async function selectWorkspace(
  workspaceType: WorkspaceType,
): Promise<{ workspaceType: WorkspaceType }> {
  return request(`/workspaces/${encodeURIComponent(workspaceType)}/select`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function mockChangeWorkspacePlan(input: {
  workspaceType: Exclude<WorkspaceType, "freelance_hub">;
  planCode: string;
  billingCurrency?: "NGN" | "USD";
}): Promise<{
  workspaceType: WorkspaceType;
  planCode: string;
  planName: string;
  status: string;
  billingCurrency: "NGN" | "USD" | null;
  amountMinor: number;
  platformFeeBps: number;
  billingProvider: "mock";
}> {
  return request(`/workspaces/${encodeURIComponent(input.workspaceType)}/mock-plan`, {
    method: "POST",
    body: JSON.stringify({
      planCode: input.planCode,
      billingCurrency: input.billingCurrency,
    }),
  });
}

export function logoutCustomer(): void {
  localStorage.removeItem("customer_token");
  notifyCustomerAuthChanged();
}
