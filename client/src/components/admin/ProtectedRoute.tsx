
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowCustomer?: boolean;
  loginPath?: string;
}

export default function ProtectedRoute({
  children,
  allowCustomer = false,
  loginPath = "/merchant/login",
}: ProtectedRouteProps) {
  const { admin, customer, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50">
        <div className="text-center">
          <div className="mx-auto h-9 w-9 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
          <p className="mt-4 text-sm font-medium text-slate-500">
            Loading your workspace...
          </p>
        </div>
      </div>
    );
  }

  // No authenticated account: send the visitor to login.
  if (!admin && !customer) {
    return (
      <Navigate
        to={loginPath}
        replace
        state={{ from: location }}
      />
    );
  }

  // Customer accounts must never enter administrator routes.
  if (customer && !admin) {
    if (!allowCustomer) {
      return (
        <Navigate
          to="/merchant/login"
          replace
          state={{ from: location }}
        />
      );
    }

    return <>{children}</>;
  }

  const role = String(admin?.role ?? "")
    .trim()
    .toLowerCase();

  // Reject unexpected or missing administrator roles.
  if (role !== "store_owner") {
    return <Navigate to="/merchant/login" replace />;
  }
return <>{children}</>;
}
