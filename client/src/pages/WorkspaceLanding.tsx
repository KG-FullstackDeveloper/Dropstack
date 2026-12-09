import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  FilePlus2,
  Link2,
  PackageCheck,
  ShoppingBag,
  Wallet,
} from "lucide-react";

import {
  getAccountWorkspaces,
  selectWorkspace,
  type AccountWorkspace,
} from "../services/customerApi";

const content: Record<
  "digital_products" | "affiliate_marketing",
  {
    title: string;
    eyebrow: string;
    description: string;
    features: Array<{
      title: string;
      description: string;
      icon: typeof FilePlus2;
    }>;
    emptyTitle: string;
    emptyDescription: string;
  }
> = {
  digital_products: {
    title: "Digital Products",
    eyebrow: "Creator workspace",
    description:
      "Build your digital product business with one place for products, storefront sales and delivery.",
    features: [
      {
        title: "Digital products",
        description: "Ebooks, PDFs, templates, courses and downloadable files.",
        icon: FilePlus2,
      },
      {
        title: "Storefront and orders",
        description: "Publish products and keep purchases organised.",
        icon: ShoppingBag,
      },
      {
        title: "Customer delivery",
        description: "Manage product access and download delivery settings.",
        icon: PackageCheck,
      },
      {
        title: "Sales performance",
        description: "Understand product sales and creator revenue.",
        icon: BarChart3,
      },
    ],
    emptyTitle: "Your digital business starts here",
    emptyDescription:
      "The digital workspace account and plan are active. Product publishing, checkout and secure delivery are the next feature modules being built into this workspace.",
  },
  affiliate_marketing: {
    title: "Affiliate Marketing",
    eyebrow: "Affiliate workspace",
    description:
      "Discover eligible products, share referral links and follow your commission performance.",
    features: [
      {
        title: "Discover products",
        description: "Find merchant products that accept affiliate promotion.",
        icon: ShoppingBag,
      },
      {
        title: "Referral links",
        description: "Create trackable links for approved products.",
        icon: Link2,
      },
      {
        title: "Clicks and sales",
        description: "See which referrals lead to eligible purchases.",
        icon: BarChart3,
      },
      {
        title: "Commissions and payouts",
        description: "Review earned commissions and payout status.",
        icon: Wallet,
      },
    ],
    emptyTitle: "Your affiliate workspace is ready",
    emptyDescription:
      "Your free affiliate workspace is active. Product discovery, referral tracking, commission records and payout tools are being built as the next feature modules.",
  },
};

export default function WorkspaceLanding({
  workspaceType,
}: {
  workspaceType: "digital_products" | "affiliate_marketing";
}) {
  const navigate = useNavigate();
  const page = content[workspaceType];
  const [workspace, setWorkspace] = useState<AccountWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const result = await getAccountWorkspaces();
        if (!mounted) return;
        const activeWorkspace =
          result.workspaces.find((item) => item.type === workspaceType) || null;
        if (!activeWorkspace) {
          navigate("/admin?settings=businesses", { replace: true });
          return;
        }
        setWorkspace(activeWorkspace);
        if (result.currentWorkspaceType !== workspaceType) {
          await selectWorkspace(workspaceType);
        }
      } catch (err) {
        if (mounted)
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load this workspace.",
          );
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void load();
    return () => {
      mounted = false;
    };
  }, [navigate, workspaceType]);

  async function returnToWorkspaces() {
    try {
      await selectWorkspace("dropship_meo");
    } catch {
      // Keep the account inside the existing MEO dashboard if selection cannot be saved.
    }
    navigate("/admin?settings=businesses");
  }

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-950">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <p className="text-sm font-black">Zelstack Global</p>
            <p className="mt-1 text-[11px] text-slate-500">{page.title}</p>
          </div>
          <button
            type="button"
            onClick={() => void returnToWorkspaces()}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
          >
            <ArrowLeft size={14} /> Manage businesses
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-9 sm:px-6">
        {loading ? (
          <div className="py-20 text-center text-sm text-slate-500">
            Loading workspace...
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
            {error}
          </div>
        ) : (
          <>
            <p className="text-[11px] font-black uppercase tracking-[0.2em] text-indigo-600">
              {page.eyebrow}
            </p>
            <div className="mt-2 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
              <div>
                <h1 className="text-3xl font-black tracking-tight">
                  {page.title}
                </h1>
                <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-500">
                  {page.description}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Current plan
                </p>
                <p className="mt-1 font-bold text-slate-900">
                  {workspace?.subscription?.planName || "Free"}
                </p>
              </div>
            </div>

            <section className="mt-8 grid gap-4 sm:grid-cols-2">
              {page.features.map((feature) => {
                const Icon = feature.icon;
                return (
                  <article
                    key={feature.title}
                    className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700">
                      <Icon size={19} />
                    </span>
                    <h2 className="mt-4 text-sm font-black">{feature.title}</h2>
                    <p className="mt-2 text-xs leading-5 text-slate-500">
                      {feature.description}
                    </p>
                  </article>
                );
              })}
            </section>

            <section className="mt-6 rounded-2xl border border-indigo-100 bg-indigo-50/70 p-6 sm:p-8">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-indigo-700">
                  <BookOpen size={19} />
                </span>
                <div>
                  <h2 className="text-base font-black">{page.emptyTitle}</h2>
                  <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
                    {page.emptyDescription}
                  </p>
                </div>
              </div>
              <p className="mt-5 text-[11px] font-semibold text-indigo-700">
                This is the workspace shell. Its working business tools will be
                completed in the next build stages before launch.
              </p>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
