import { Link, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";

interface ProtectedRouteProps {
  children: React.ReactNode;
  loginPath?: string;
}

export default function ProtectedRoute({
  children,
  loginPath = "/merchant/login",
}: ProtectedRouteProps) {
  const { admin, loading, sessionError, refreshSession } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50">
        <div className="text-center">
          <div className="mx-auto h-9 w-9 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
          <p className="mt-4 text-sm font-medium text-slate-500">Checking your merchant session...</p>
        </div>
      </div>
    );
  }

  if (!admin || admin.role?.trim().toLowerCase() !== "store_owner") {
    if (sessionError) {
      return (
        <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
          <section className="w-full max-w-lg rounded-2xl border border-amber-200 bg-white p-6 shadow-sm">
            <h1 className="text-lg font-bold text-slate-900">Merchant session not verified</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">{sessionError}</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" onClick={() => void refreshSession()} className="rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white">Retry verification</button>
              <Link to={loginPath} state={{ from: location }} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700">Merchant sign in</Link>
            </div>
          </section>
        </main>
      );
    }
    return <Navigate to={loginPath} replace state={{ from: location }} />;
  }

  return (
    <>
      {sessionError && (
        <div role="status" className="fixed inset-x-0 top-0 z-[200] flex items-center justify-center gap-3 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow">
          <span>{sessionError}</span>
          <button type="button" onClick={() => void refreshSession()} className="font-bold underline">Retry</button>
        </div>
      )}
      {children}
    </>
  );
}
