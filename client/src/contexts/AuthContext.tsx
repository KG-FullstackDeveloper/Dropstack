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
  logout as apiLogout,
  getMe,
  type AdminUser,
} from "../services/adminApi";

import {
  getCustomerSession,
  logoutCustomer,
  type CustomerSession,
} from "../services/customerApi";

function normalizeRole(role: string | null | undefined): string | null {
  if (typeof role !== "string") return null;

  const normalized = role.trim().toLowerCase();
  return normalized || null;
}

interface AuthContextValue {
  admin: AdminUser | null;
  customer: CustomerSession | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  admin: null,
  customer: null,
  loading: true,
  login: async () => {},
  logout: () => {},
  refreshSession: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [customer, setCustomer] = useState<CustomerSession | null>(null);
  const [loading, setLoading] = useState(true);

  // Prevent older authentication requests from overwriting newer sessions.
  const sessionRequestId = useRef(0);

  async function refreshSession() {
    const requestId = ++sessionRequestId.current;

    setLoading(true);

    try {
      const adminToken = localStorage.getItem("admin_token");
      const customerToken = localStorage.getItem("customer_token");

      // Restore the administrator session when it is still current.
      if (adminToken && !customerToken) {
        try {
          const restoredAdmin = await getMe();

          // Ignore results from an outdated request or changed session.
          if (requestId !== sessionRequestId.current) return;

          const currentAdminToken = localStorage.getItem("admin_token");
          const currentCustomerToken = localStorage.getItem("customer_token");

          if (currentAdminToken !== adminToken || currentCustomerToken) {
            return;
          }

          setAdmin({
            ...restoredAdmin,
            role: normalizeRole(restoredAdmin.role),
          });

          setCustomer(null);
          return;
        } catch {
          if (requestId !== sessionRequestId.current) return;

          // Only clear the token if it is still the token we checked.
          if (localStorage.getItem("admin_token") === adminToken) {
            localStorage.removeItem("admin_token");
          }

          setAdmin(null);
        }
      }

      // Restore the normal customer account and its business workspaces.
      const currentCustomerToken = localStorage.getItem("customer_token");

      if (currentCustomerToken) {
        try {
          const restoredCustomer = await getCustomerSession();

          if (requestId !== sessionRequestId.current) return;

          // Make sure a newer login has not replaced this session.
          if (localStorage.getItem("customer_token") !== currentCustomerToken) {
            return;
          }

          setCustomer({
            ...restoredCustomer,
            role: "customer",
          });

          setAdmin(null);
          return;
        } catch {
          if (requestId !== sessionRequestId.current) return;

          if (localStorage.getItem("customer_token") === currentCustomerToken) {
            logoutCustomer();
          }

          setCustomer(null);
        }
      }

      if (requestId === sessionRequestId.current) {
        setAdmin(null);
        setCustomer(null);
      }
    } finally {
      // An older request must not change the loading state of a newer one.
      if (requestId === sessionRequestId.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void refreshSession();

    const handleCustomerAuthChange = () => {
      void refreshSession();
    };

    window.addEventListener(
      "meo:customer-auth-changed",
      handleCustomerAuthChange,
    );

    return () => {
      window.removeEventListener(
        "meo:customer-auth-changed",
        handleCustomerAuthChange,
      );

      // Invalidate pending requests when the provider unmounts.
      sessionRequestId.current++;
    };
  }, []);

  async function login(email: string, password: string) {
    // Invalidate any session restoration already in progress.
    sessionRequestId.current++;

    setLoading(true);

    try {
      // Keep administrator authentication separate from customer sessions.
      logoutCustomer();

      const result = await apiLogin(email, password);

      localStorage.setItem("admin_token", result.token);

      setAdmin({
        ...result.admin,
        role: normalizeRole(result.admin.role),
      });

      setCustomer(null);
    } finally {
      setLoading(false);
    }
  }

  function logout() {
    // Prevent pending requests from restoring a logged-out session.
    sessionRequestId.current++;

    localStorage.removeItem("admin_token");
    logoutCustomer();

    setAdmin(null);
    setCustomer(null);
    setLoading(false);

    void apiLogout().catch(() => {});
  }

  return (
    <AuthContext.Provider
      value={{
        admin,
        customer,
        loading,
        login,
        logout,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
