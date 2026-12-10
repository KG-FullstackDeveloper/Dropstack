import { API_URL } from "../config/api";
import { isConfirmedInvalidMerchantSession, notifyMerchantSessionInvalid } from "./merchantSession";

interface ApiResponse<T> { success?: boolean; data?: T; error?: string; message?: string; details?: string }

export type WorkspaceType =
  | "dropship_meo"
  | "digital_products"
  | "affiliate_marketing"
  | "freelance_hub";

export interface WorkspaceCatalogItem {
  type: WorkspaceType; name: string; description: string;
  status: "active" | "coming_soon" | "disabled"; canSelfActivate: boolean; activated: boolean;
}
export interface WorkspacePlan {
  id: string; workspaceType: WorkspaceType; code: string; name: string;
  priceNgnMinor: number | null; priceUsdMinor: number | null;
  billingInterval: string; platformFeeBps: number; entitlements: Record<string, unknown>;
}
export interface AccountWorkspace {
  id: string; type: WorkspaceType; name: string; status: string;
  createdAt: string; updatedAt: string; lastAccessedAt?: string | null;
  subscription: {
    status: string | null; planCode: string | null; planName: string | null;
    billingCurrency: "NGN" | "USD" | null; amountMinor: number;
    platformFeeBps: number; entitlements: Record<string, unknown>; legacyPlanCode?: string | null;
  } | null;
}
export interface AccountWorkspacesResponse {
  currentWorkspaceType: WorkspaceType; legacyMerchantPlan: string;
  workspaceCatalog: WorkspaceCatalogItem[]; workspaces: AccountWorkspace[]; plans: WorkspacePlan[];
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem("merchant_token");
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${API_URL}${path}`, { ...options, headers, credentials: "include" });
  const contentType = response.headers.get("content-type") || "";
  const result: unknown = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  const body = result && typeof result === "object" ? result as ApiResponse<T> : null;
  const errorMessage = body?.error || body?.message || `Request failed with status ${response.status}.`;
  if (!response.ok) {
    if (token && isConfirmedInvalidMerchantSession(response.status, errorMessage)) {
      notifyMerchantSessionInvalid(token);
    }
    throw new Error(errorMessage);
  }
  if (body?.success === false) throw new Error(body.error || body.message || "Request failed.");
  return body && "data" in body ? body.data as T : result as T;
}

export function getAccountWorkspaces(): Promise<AccountWorkspacesResponse> {
  return request<AccountWorkspacesResponse>("/workspaces");
}
export function activateWorkspace(workspaceType: Exclude<WorkspaceType, "freelance_hub">): Promise<{
  workspaceId: string; workspaceType: WorkspaceType; name: string;
}> {
  return request("/workspaces/activate", { method: "POST", body: JSON.stringify({ workspaceType }) });
}
export function selectWorkspace(workspaceType: WorkspaceType): Promise<{ workspaceType: WorkspaceType }> {
  return request(`/workspaces/${encodeURIComponent(workspaceType)}/select`, {
    method: "POST", body: JSON.stringify({}),
  });
}
export function mockChangeWorkspacePlan(input: {
  workspaceType: Exclude<WorkspaceType, "freelance_hub">; planCode: string; billingCurrency?: "NGN" | "USD";
}): Promise<{
  workspaceType: WorkspaceType; planCode: string; planName: string; status: string;
  billingCurrency: "NGN" | "USD" | null; amountMinor: number; platformFeeBps: number; billingProvider: "mock";
}> {
  return request(`/workspaces/${encodeURIComponent(input.workspaceType)}/mock-plan`, {
    method: "POST", body: JSON.stringify({ planCode: input.planCode, billingCurrency: input.billingCurrency }),
  });
}
