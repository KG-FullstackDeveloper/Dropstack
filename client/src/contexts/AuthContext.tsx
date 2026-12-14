import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  login as apiLogin,
  signup as apiSignup,
  getMe,
  ApiError,
  type AdminUser,
} from "../services/adminApi";
import {
  clearMerchantSession,
  isConfirmedInvalidMerchantSession,
  MERCHANT_SESSION_INVALID_EVENT,
  MERCHANT_TOKEN_KEY,
} from "../services/merchantSession";

function normalizeRole(role: string | null | undefined): string | null {
  if (typeof role !== "string") return null;
  return role.trim().toLowerCase() || null;
}

interface AuthContextValue {
  admin: AdminUser | null;
  loading: boolean;
  sessionError: string | null;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  admin: null,
  loading: true,
  sessionError: null,
  login: async () => {},
  signup: async () => {},
  logout: () => {},
  refreshSession: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  // One generation covers restoration and account-switch requests. Only the
  // newest operation may commit session state or storage.
  const requestGeneration = useRef(0);
  const verifiedSessionToken = useRef<string | null>(null);

  async function refreshSession() {
    const generation = ++requestGeneration.current;
    const token = localStorage.getItem(MERCHANT_TOKEN_KEY);
    setLoading(true);
    setSessionError(null);

    if (!token) {
      verifiedSessionToken.current = null;
      setAdmin(null);
      setLoading(false);
      return;
    }

    try {
      const restored = await getMe();
      if (generation !== requestGeneration.current) return;
      if (localStorage.getItem(MERCHANT_TOKEN_KEY) !== token) return;
      if (normalizeRole(restored.role) !== "store_owner") {
        verifiedSessionToken.current = null;
        setAdmin(null);
        setSessionError("This account does not have merchant access.");
        return;
      }
      const verified = { ...restored, role: "store_owner" };
      verifiedSessionToken.current = token;
      setAdmin(verified);
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      if (localStorage.getItem(MERCHANT_TOKEN_KEY) !== token) return;

      const status = error instanceof ApiError ? error.status : 0;
      const message = error instanceof Error ? error.message : "";
      if (isConfirmedInvalidMerchantSession(status, message)) {
        clearMerchantSession(token);
        verifiedSessionToken.current = null;
        setAdmin(null);
        setSessionError("Your merchant session expired. Please sign in again.");
        return;
      }

      const transient =
        !(error instanceof ApiError) ||
        error.status >= 500 ||
        error.status === 408 ||
        error.status === 429;
      if (transient) {
        if (verifiedSessionToken.current !== token) {
          verifiedSessionToken.current = null;
          setAdmin(null);
        }
        setSessionError("We couldn't verify your merchant session. Your token is retained, but the dashboard stays locked until the Worker confirms it. Retry when the service is reachable.");
      } else {
        // Keep the token for non-auth permission errors, but don't grant a
        // dashboard view until the Worker verifies the merchant identity.
        verifiedSessionToken.current = null;
        setAdmin(null);
        setSessionError(message || "Your account could not be verified for merchant access.");
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }

  useEffect(() => {
    void refreshSession();

    const handleInvalidSession = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string }>).detail;
      const currentToken = localStorage.getItem(MERCHANT_TOKEN_KEY);
      if (!currentToken || detail?.token !== currentToken) return;
      requestGeneration.current++;
      clearMerchantSession(currentToken);
      verifiedSessionToken.current = null;
      setAdmin(null);
      setLoading(false);
      setSessionError("Your merchant session expired. Please sign in again.");
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== MERCHANT_TOKEN_KEY) return;
      requestGeneration.current++;
      if (event.newValue) {
        if (verifiedSessionToken.current !== event.newValue) {
          verifiedSessionToken.current = null;
          setAdmin(null);
        }
        void refreshSession();
      } else {
        clearMerchantSession();
        verifiedSessionToken.current = null;
        setAdmin(null);
        setLoading(false);
        setSessionError(null);
      }
    };
    window.addEventListener(MERCHANT_SESSION_INVALID_EVENT, handleInvalidSession);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(MERCHANT_SESSION_INVALID_EVENT, handleInvalidSession);
      window.removeEventListener("storage", handleStorage);
      requestGeneration.current++;
    };
  }, []);

  async function runAccountSwitch(
    action: () => ReturnType<typeof apiLogin>,
  ): Promise<void> {
    const generation = ++requestGeneration.current;
    clearMerchantSession();
    verifiedSessionToken.current = null;
    setAdmin(null);
    setSessionError(null);
    setLoading(true);
    try {
      const result = await action();
      if (generation !== requestGeneration.current) return;
      if (!result.token || normalizeRole(result.admin?.role) !== "store_owner") {
        throw new Error("The server did not return a valid merchant session.");
      }

      // The login/signup payload is provisional. Do not persist or expose its
      // token until the Worker confirms the merchant account and workspace via
      // the same protected endpoint used during a page refresh.
      const verifiedAdmin = await getMe(result.token);
      if (generation !== requestGeneration.current) return;
      if (
        normalizeRole(verifiedAdmin.role) !== "store_owner" ||
        verifiedAdmin.id !== result.admin.id ||
        verifiedAdmin.email.trim().toLowerCase() !== result.admin.email.trim().toLowerCase()
      ) {
        throw new Error("The Worker could not verify this merchant workspace.");
      }

      localStorage.setItem(MERCHANT_TOKEN_KEY, result.token);
      verifiedSessionToken.current = result.token;
      setAdmin({ ...verifiedAdmin, role: "store_owner" });
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      throw error;
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }

  function login(email: string, password: string) {
    return runAccountSwitch(() => apiLogin(email, password));
  }

  function signup(name: string, email: string, password: string) {
    return runAccountSwitch(() => apiSignup(name, email, password));
  }

  function logout() {
    requestGeneration.current++;
    clearMerchantSession();
    verifiedSessionToken.current = null;
    setAdmin(null);
    setSessionError(null);
    setLoading(false);
  }

  return (
    <AuthContext.Provider value={{ admin, loading, sessionError, login, signup, logout, refreshSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
