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
  logout as apiLogout,
  getMe,
  type AdminUser,
} from "../services/adminApi";

import {
  getCustomerSession,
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
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  admin: null,
  customer: null,
  loading: true,
  login: async () => {},
  signup: async () => {},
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
      const merchantToken = localStorage.getItem("merchant_token");

      // Merchant and shopper tokens are independent; never substitute one for
      // the other when restoring a session.
      if (merchantToken) {
        try {
          const restoredMerchant = await getMe();

          // Ignore results from an outdated request or changed session.
          if (requestId !== sessionRequestId.current) return;

          if (localStorage.getItem("merchant_token") !== merchantToken) {
            return;
          }

          setAdmin({
            ...restoredMerchant,
            role: normalizeRole(restoredMerchant.role),
          });
          setCustomer(null);
          return;
        } catch {
          if (requestId !== sessionRequestId.current) return;

          if (localStorage.getItem("merchant_token") === merchantToken) {
            localStorage.removeItem("merchant_token");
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
            localStorage.removeItem("customer_token");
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
    const handleMerchantAuthChange = () => {
      void refreshSession();
    };

    window.addEventListener(
      "meo:customer-auth-changed",
      handleCustomerAuthChange,
    );
    window.addEventListener(
      "meo:merchant-auth-changed",
      handleMerchantAuthChange,
    );

    return () => {
      window.removeEventListener(
        "meo:customer-auth-changed",
        handleCustomerAuthChange,
      );
      window.removeEventListener(
        "meo:merchant-auth-changed",
        handleMerchantAuthChange,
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
      // Switching active accounts must not reuse a shopper's credentials.
      localStorage.removeItem("customer_token");

      const result = await apiLogin(email, password);

      setAdmin({
        ...result.admin,
        role: normalizeRole(result.admin.role),
      });

      setCustomer(null);
    } finally {
      setLoading(false);
    }
  }

  async function signup(name: string, email: string, password: string) {
    sessionRequestId.current++;
    setLoading(true);

    try {
      localStorage.removeItem("customer_token");
      const result = await apiSignup(name, email, password);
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

    localStorage.removeItem("merchant_token");

    setAdmin(null);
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
        signup,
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
