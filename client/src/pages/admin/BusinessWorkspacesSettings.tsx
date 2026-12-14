import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  BadgeCheck,
  BriefcaseBusiness,
  Check,
  CircleDollarSign,
  FileText,
  Loader2,
  Package,
  RefreshCw,
  Settings2,
  Users,
  X,
} from "lucide-react";
import {
  activateWorkspace,
  getAccountWorkspaces,
  mockChangeWorkspacePlan,
  selectWorkspace,
  type AccountWorkspace,
  type AccountWorkspacesResponse,
  type WorkspaceCatalogItem,
  type WorkspacePlan,
  type WorkspaceType,
} from "../../services/workspaceApi";

const businessRoutes: Record<WorkspaceType, string> = {
  dropship_meo: "/admin",
  digital_products: "/digital-products",
  affiliate_marketing: "/affiliate",
  freelance_hub: "/admin",
};

const businessDescriptions: Record<WorkspaceType, string> = {
  dropship_meo: "Your existing physical-product stores, orders, inventory and supplier operations.",
  digital_products: "Create and sell ebooks, PDFs, templates, courses and other downloadable products.",
  affiliate_marketing: "Promote eligible products and manage referral links, commissions and payouts.",
  freelance_hub: "A future workspace for professional services and client projects.",
};

function BusinessIcon({ type, size = 20 }: { type: WorkspaceType; size?: number }) {
  if (type === "dropship_meo") return <Package size={size} />;
  if (type === "digital_products") return <FileText size={size} />;
  if (type === "affiliate_marketing") return <Users size={size} />;
  return <BriefcaseBusiness size={size} />;
}

function formatMoney(minor: number, currency: "NGN" | "USD") {
  return new Intl.NumberFormat(currency === "NGN" ? "en-NG" : "en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "NGN" ? 0 : 2,
  }).format(minor / 100);
}

function formatPlanPrice(plan: WorkspacePlan) {
  if (plan.priceNgnMinor === 0 && plan.priceUsdMinor === 0) return "Free";
  const prices: string[] = [];
  if (plan.priceNgnMinor !== null) prices.push(formatMoney(plan.priceNgnMinor, "NGN"));
  if (plan.priceUsdMinor !== null) prices.push(formatMoney(plan.priceUsdMinor, "USD"));
  return prices.length ? `${prices.join(" / ")} per month` : "Existing plan";
}

function formatStorage(bytes: number) {
  if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(1))} GB storage`;
  return `${Math.round(bytes / 1024 ** 2)} MB storage`;
}

function getPlanHighlights(plan: WorkspacePlan): string[] {
  const data = plan.entitlements || {};
  const highlights: string[] = [];
  const addLimit = (key: string, label: string) => {
    const value = data[key];
    if (typeof value === "number") {
      highlights.push(value < 0 ? `Unlimited ${label}` : value === 0 ? `No ${label}` : `${value} ${label}`);
    }
  };
  const addFlag = (key: string, label: string) => {
    if (data[key] === true) highlights.push(label);
  };

  addLimit("max_live_products", "live products");
  addLimit("max_draft_products", "draft products");
  addLimit("max_live_stores", "live stores");
  addLimit("max_staff_members", "staff members");
  addLimit("max_affiliates_per_store", "affiliates per store");
  if (typeof data.max_file_bytes === "number") highlights.push(formatStorage(data.max_file_bytes));
  else if (typeof data.max_r2_bytes === "number") highlights.push(formatStorage(data.max_r2_bytes));

  addFlag("can_publish_store", "Publish a storefront");
  addFlag("custom_domain", "Custom domain");
  addFlag("supplier_directory", "Supplier directory");
  addFlag("profit_expense_analytics", "Profit and expense analytics");
  addFlag("cross_store_analytics", "Cross-store analytics");
  addFlag("download_delivery", "Digital file delivery");
  addFlag("secure_expiring_downloads", "Secure expiring downloads");
  addFlag("order_bumps", "Order bumps");
  addFlag("course_modules", "Course modules");
  addFlag("referral_links", "Referral links");
  addFlag("click_tracking", "Click tracking");
  addFlag("conversion_tracking", "Conversion tracking");
  addFlag("commission_dashboard", "Commission dashboard");
  addFlag("payout_requests", "Payout requests");

  return highlights.slice(0, 7);
}

function workspacePlanLabel(workspace: AccountWorkspace) {
  if (workspace.subscription?.status === "legacy") {
    return `Existing MEO plan (${workspace.subscription.legacyPlanCode || "preserved"})`;
  }
  return workspace.subscription?.planName || "Free plan";
}

export default function BusinessWorkspacesSettings() {
  const navigate = useNavigate();
  const [data, setData] = useState<AccountWorkspacesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyType, setBusyType] = useState<WorkspaceType | null>(null);
  const [selectedType, setSelectedType] = useState<WorkspaceType | null>(null);
  const [currency, setCurrency] = useState<"NGN" | "USD">("NGN");

  const fetchWorkspaces = useCallback(async () => {
    return getAccountWorkspaces();
  }, []);

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await fetchWorkspaces());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load your businesses.");
    } finally {
      setLoading(false);
    }
  }, [fetchWorkspaces]);

  useEffect(() => {
    let active = true;

    void fetchWorkspaces()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Unable to load your businesses.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [fetchWorkspaces]);

  const activatedWorkspaces = useMemo(() => data?.workspaces ?? [], [data]);
  const availableBusinesses = useMemo(
    () => (data?.workspaceCatalog ?? []).filter((item) => item.type !== "dropship_meo"),
    [data],
  );
  const selectedWorkspace = selectedType
    ? activatedWorkspaces.find((item) => item.type === selectedType) ?? null
    : null;
  const selectedPlans = selectedType
    ? (data?.plans ?? []).filter((plan) => plan.workspaceType === selectedType)
    : [];

  function openPlanOptions(type: WorkspaceType) {
    setError("");
    setNotice("");
    setSelectedType(type);
  }

  async function openBusiness(type: WorkspaceType) {
    setBusyType(type);
    setError("");
    try {
      await selectWorkspace(type);
      if (type === "dropship_meo") {
        window.dispatchEvent(new CustomEvent("meo:navigate", { detail: { page: "Overview" } }));
      }
      navigate(businessRoutes[type]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to open this business.");
      setBusyType(null);
    }
  }

  async function continueWithPlan(plan: WorkspacePlan) {
    if (!selectedType || selectedType === "freelance_hub") return;

    const isFree = plan.priceNgnMinor === 0 && plan.priceUsdMinor === 0;
    const isLocalTest = import.meta.env.DEV;
    const alreadyActive = Boolean(selectedWorkspace);

    if (!isFree && !isLocalTest) {
      setError("Paid checkout will be connected during the final payment integration phase. You can continue with the Free plan now.");
      return;
    }

    setBusyType(selectedType);
    setError("");
    setNotice("");

    try {
      if (!alreadyActive) {
        await activateWorkspace(selectedType as Exclude<WorkspaceType, "freelance_hub">);
      }

      if (!isFree) {
        const planHasNgn = plan.priceNgnMinor !== null;
        const planHasUsd = plan.priceUsdMinor !== null;
        const selectedCurrency = currency === "NGN" && planHasNgn
          ? "NGN"
          : planHasUsd
            ? "USD"
            : "NGN";
        await mockChangeWorkspacePlan({
          workspaceType: selectedType as Exclude<WorkspaceType, "freelance_hub">,
          planCode: plan.code,
          billingCurrency: selectedCurrency,
        });
        setNotice(`${plan.name} applied in local simulation. No payment was taken.`);
      }

      await selectWorkspace(selectedType);
      setSelectedType(null);
      await loadWorkspaces();
      navigate(businessRoutes[selectedType]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to activate this business.");
    } finally {
      setBusyType(null);
    }
  }

  const selectedCatalogItem = selectedType
    ? (data?.workspaceCatalog ?? []).find((item) => item.type === selectedType) ?? null
    : null;

  return (
    <div className="space-y-7">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.18em] text-indigo-600">Account settings</p>
          <h1 className="mt-2 text-2xl font-black tracking-tight text-slate-950">My Businesses</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            Activate another business with this same account, manage its plan, or open one you already use. Each business keeps its own data and subscription.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadWorkspaces()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}

      {loading ? (
        <div className="flex min-h-48 items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white text-sm text-slate-500">
          <Loader2 size={18} className="animate-spin" /> Loading your businesses…
        </div>
      ) : (
        <>
          <section>
            <div className="mb-3">
              <h2 className="text-base font-black text-slate-950">Your activated businesses</h2>
              <p className="mt-1 text-xs text-slate-500">Open a business to work in it, or manage its subscription.</p>
            </div>

            <div className="grid gap-4 xl:grid-cols-2">
              {activatedWorkspaces.map((workspace) => {
                const isCurrent = workspace.type === data?.currentWorkspaceType;
                const isLegacy = workspace.subscription?.status === "legacy";
                return (
                  <article key={workspace.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="flex items-start gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                        <BusinessIcon type={workspace.type} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-black text-slate-950">{workspace.name}</h3>
                          {isCurrent && <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">Current business</span>}
                        </div>
                        <p className="mt-1 text-xs leading-5 text-slate-500">{businessDescriptions[workspace.type]}</p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-3">
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Subscription</p>
                        <p className="mt-1 text-xs font-bold text-slate-800">
                          {workspace.subscription?.amountMinor && workspace.subscription.billingCurrency
                            ? `${workspacePlanLabel(workspace)} · ${formatMoney(workspace.subscription.amountMinor, workspace.subscription.billingCurrency)}/month`
                            : workspacePlanLabel(workspace)}
                        </p>
                      </div>
                      <BadgeCheck size={17} className="shrink-0 text-emerald-600" />
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void openBusiness(workspace.type)}
                        disabled={busyType === workspace.type || (workspace.type === "dropship_meo" && isCurrent)}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-indigo-700 disabled:cursor-default disabled:bg-slate-100 disabled:text-slate-500"
                      >
                        {busyType === workspace.type ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} />}
                        {workspace.type === "dropship_meo" && isCurrent ? "You are in MEO" : `Open ${workspace.name}`}
                      </button>
                      {workspace.type !== "dropship_meo" && !isLegacy && (
                        <button
                          type="button"
                          onClick={() => openPlanOptions(workspace.type)}
                          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-bold text-slate-600 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
                        >
                          <Settings2 size={14} /> Manage plan
                        </button>
                      )}
                      {isLegacy && <span className="self-center text-[10px] font-semibold text-slate-400">Existing MEO plan preserved</span>}
                    </div>
                  </article>
                );
              })}
              {activatedWorkspaces.length === 0 && (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-7 text-sm text-slate-500 xl:col-span-2">
                  Your existing MEO business will appear here once your account workspace records are loaded.
                </div>
              )}
            </div>
          </section>

          <section>
            <div className="mb-3">
              <h2 className="text-base font-black text-slate-950">Activate another business</h2>
              <p className="mt-1 text-xs text-slate-500">No new account or sign-in is needed.</p>
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              {availableBusinesses.map((item: WorkspaceCatalogItem) => {
                const active = activatedWorkspaces.some((workspace) => workspace.type === item.type);
                const comingSoon = item.status === "coming_soon";
                return (
                  <article key={item.type} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="flex items-start gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700">
                        <BusinessIcon type={item.type} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-black text-slate-950">{item.name}</h3>
                          {comingSoon ? (
                            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-bold text-amber-700">Coming Soon</span>
                          ) : active ? (
                            <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">Activated</span>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600">Available</span>
                          )}
                        </div>
                        <p className="mt-1 text-xs leading-5 text-slate-500">{item.description}</p>
                      </div>
                    </div>
                    {!comingSoon && !active && item.canSelfActivate && (
                      <button
                        type="button"
                        onClick={() => openPlanOptions(item.type)}
                        className="mt-4 inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-bold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                      >
                        <CircleDollarSign size={14} /> Activate business
                      </button>
                    )}
                    {active && (
                      <p className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-emerald-700">
                        <Check size={14} /> This business is already active in your account
                      </p>
                    )}
                    {comingSoon && (
                      <p className="mt-4 text-xs text-slate-400">Freelance Hub is planned for a later phase for every plan.</p>
                    )}
                  </article>
                );
              })}
            </div>
          </section>

          {selectedType && (
            <section className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-[0.18em] text-indigo-600">Business subscription</p>
                  <h2 className="mt-1 text-lg font-black text-slate-950">
                    {selectedWorkspace ? `Manage ${selectedWorkspace.name}` : `Choose a plan for ${selectedCatalogItem?.name || "your business"}`}
                  </h2>
                  <p className="mt-1 text-xs leading-5 text-slate-500">Choose a plan now, or continue with Free. Paid checkout will be connected in the final payment phase.</p>
                </div>
                <button type="button" onClick={() => setSelectedType(null)} aria-label="Close plan options" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                  <X size={18} />
                </button>
              </div>

              {selectedPlans.some((plan) => (plan.priceNgnMinor ?? 0) > 0 && (plan.priceUsdMinor ?? 0) > 0) && (
                <div className="mt-4 flex items-center gap-3">
                  <label htmlFor="business-plan-currency" className="text-xs font-semibold text-slate-500">Billing currency</label>
                  <select
                    id="business-plan-currency"
                    value={currency}
                    onChange={(event) => setCurrency(event.target.value as "NGN" | "USD")}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700"
                  >
                    <option value="NGN">NGN</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
              )}

              {selectedPlans.length === 0 ? (
                <p className="mt-5 rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No subscription plans are configured for this business yet.</p>
              ) : (
                <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {selectedPlans.map((plan) => {
                    const isFree = plan.priceNgnMinor === 0 && plan.priceUsdMinor === 0;
                    const isCurrentPlan = selectedWorkspace?.subscription?.planCode === plan.code;
                    const highlights = getPlanHighlights(plan);
                    const paidDisabled = !isFree && !import.meta.env.DEV;
                    return (
                      <article key={plan.id} className={`flex flex-col rounded-xl border p-4 ${isCurrentPlan ? "border-indigo-300 bg-indigo-50/40" : "border-slate-200 bg-white"}`}>
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-sm font-black text-slate-950">{plan.name}</h3>
                          {isCurrentPlan && <span className="rounded-full bg-indigo-100 px-2 py-1 text-[9px] font-bold text-indigo-700">Current plan</span>}
                        </div>
                        <p className="mt-2 text-base font-black text-slate-950">{formatPlanPrice(plan)}</p>
                        <p className="mt-1 text-[11px] text-slate-500">Platform fee: {(plan.platformFeeBps / 100).toFixed(2)}%</p>
                        {highlights.length > 0 && (
                          <ul className="mt-4 flex-1 space-y-2">
                            {highlights.map((highlight) => (
                              <li key={highlight} className="flex items-start gap-2 text-[11px] leading-4 text-slate-600">
                                <Check size={13} className="mt-0.5 shrink-0 text-emerald-600" /> {highlight}
                              </li>
                            ))}
                          </ul>
                        )}
                        <button
                          type="button"
                          onClick={() => void continueWithPlan(plan)}
                          disabled={Boolean(busyType) || paidDisabled || (isCurrentPlan && !isFree)}
                          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-950 px-3 py-2.5 text-xs font-bold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          {busyType === selectedType ? <Loader2 size={13} className="animate-spin" /> : null}
                          {isFree
                            ? selectedWorkspace ? "Continue with Free & Open" : "Continue with Free & Open"
                            : import.meta.env.DEV ? "Use for local testing" : "Paid checkout coming soon"}
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
              {import.meta.env.DEV && (
                <p className="mt-4 text-[10px] leading-4 text-indigo-700">Local development only: paid plans can be simulated for permission testing. No payment is collected.</p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
