import { useState } from "react";
import { Link } from "react-router-dom";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";

type Kind = "privacy" | "terms" | "returns";
const defaults: Record<
  Kind,
  {
    title: string;
    intro: string;
    sections: { heading: string; body: string }[];
  }
> = {
  privacy: {
    title: "Privacy Policy",
    intro:
      "This editable starter policy explains the kinds of information a store may collect and how it should be handled. Review it against your actual practices before launch.",
    sections: [
      {
        heading: "Information we collect",
        body: "We may collect information you provide when placing an order or contacting support, such as your name, email address, phone number, shipping address and order details.",
      },
      {
        heading: "How information is used",
        body: "Order information is used to process purchases, arrange delivery, provide support, prevent fraud and meet legal obligations. Do not collect information you do not need.",
      },
      {
        heading: "Sharing and retention",
        body: "Information may be shared with payment, hosting, email and fulfillment providers only as needed to operate the store. Set retention periods and document your providers before publishing this policy.",
      },
      {
        heading: "Your choices",
        body: "Contact the store using the contact details on this website to ask about access, correction or deletion where applicable law permits.",
      },
    ],
  },
  terms: {
    title: "Terms of Service",
    intro:
      "These terms are a starting point. Review them for the countries where you sell before treating them as final legal terms.",
    sections: [
      {
        heading: "Orders",
        body: "An order request is subject to product availability, address validation and confirmation by the store. Product information and availability may change.",
      },
      {
        heading: "Pricing and payment",
        body: "Prices, currencies, delivery fees and applicable taxes should be displayed before purchase. Orders are processed only in accordance with the store’s payment and order-confirmation process.",
      },
      {
        heading: "Shipping",
        body: "Delivery dates are estimates unless explicitly guaranteed. Supplier and carrier delays may affect delivery; the store should communicate material updates.",
      },
      {
        heading: "Contact",
        body: "For questions about an order or these terms, contact customer support using the contact information published on the website.",
      },
    ],
  },
  returns: {
    title: "Refunds & Returns",
    intro:
      "Replace these defaults with the actual return window, product exclusions, return address and refund timing that your dropshipping supplier can support.",
    sections: [
      {
        heading: "Requesting a return",
        body: "Contact customer support with your order number and a description of the issue before sending any item back. Do not ship returns to a supplier without return authorization.",
      },
      {
        heading: "Eligible issues",
        body: "Requests for damaged, incorrect, missing or materially misdescribed items should be reviewed promptly. Eligibility, return shipping responsibility and exclusions must be stated clearly in the final policy.",
      },
      {
        heading: "Refund processing",
        body: "Approved refunds should be sent through the original payment method where possible. Processing times can depend on the payment provider and bank.",
      },
      {
        heading: "Dropshipping note",
        body: "Confirm the supplier’s return address, evidence requirements, deadlines and restocking rules before publishing a final policy.",
      },
    ],
  },
};
export default function TrustPage({ kind }: { kind: Kind }) {
  const [content, setContent] = useState(defaults[kind]);
  return (
    <>
      <Navbar />
      <main className="mx-auto min-h-[65vh] max-w-4xl px-6 py-14">
        <p className="text-xs font-bold uppercase tracking-[.2em] text-emerald-700">
          Zelstack Global Ecommerce · Customer information
        </p>
        <h1 className="mt-3 text-4xl font-black tracking-tight text-slate-950">
          {content.title}
        </h1>
        <p className="mt-5 leading-7 text-slate-600">{content.intro}</p>
        <div className="mt-10 space-y-8">
          {content.sections.map((section, index) => (
            <section key={section.heading}>
              <h2 className="text-xl font-bold text-slate-900">
                {section.heading}
              </h2>
              <p className="mt-2 leading-7 text-slate-600">{section.body}</p>
              {import.meta.env.DEV && (
                <label className="mt-3 block text-xs text-slate-500">
                  Edit default text (development preview only)
                  <textarea
                    value={section.body}
                    onChange={(e) =>
                      setContent((prev) => ({
                        ...prev,
                        sections: prev.sections.map((s, i) =>
                          i === index ? { ...s, body: e.target.value } : s,
                        ),
                      }))
                    }
                    className="mt-1 block w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-800"
                    rows={3}
                  />
                </label>
              )}
            </section>
          ))}
        </div>
        <p className="mt-10 rounded-xl bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          Before launch, replace the sample policy text with terms that
          accurately reflect your business and applicable law. Edits on this
          page are currently a local preview and are not saved to the database.
        </p>
        <Link
          to="/contact"
          className="mt-6 inline-flex font-semibold text-emerald-800 underline"
        >
          Contact support
        </Link>
      </main>
      <Footer />
    </>
  );
}
export function OrderTracking() {
  const [order, setOrder] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<{
    orderId: string;
    status: string;
    paymentStatus: string;
    createdAt: string;
    trackingNumber: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  return (
    <>
      <Navbar />
      <main className="mx-auto min-h-[65vh] max-w-2xl px-6 py-16">
        <p className="text-xs font-bold uppercase tracking-[.2em] text-emerald-700">
          MEO Store
        </p>
        <h1 className="mt-3 text-4xl font-black tracking-tight">
          Track your order
        </h1>
        <p className="mt-4 leading-7 text-slate-600">
          Enter your order number and the email used at checkout to view the
          latest order and tracking status.
        </p>
        <form
          className="mt-8 space-y-4 rounded-2xl border border-slate-200 bg-white p-6"
          onSubmit={async (e) => {
            e.preventDefault();
            setLoading(true);
            setMessage("");
            setResult(null);
            try {
              const response = await fetch(
                `${import.meta.env.VITE_API_URL || "http://localhost:4000"}/api/tracking/lookup`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ orderId: order, email }),
                },
              );
              const data = await response.json();
              if (!response.ok || !data.success)
                throw new Error(data.error || "Unable to find this order.");
              setResult(data.data);
            } catch (err) {
              setMessage(
                err instanceof Error
                  ? err.message
                  : "Unable to look up your order.",
              );
            } finally {
              setLoading(false);
            }
          }}
        >
          <label className="block text-sm font-semibold">
            Order number
            <input
              required
              value={order}
              onChange={(e) => setOrder(e.target.value)}
              className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal"
              placeholder="Enter your order ID"
            />
          </label>
          <label className="block text-sm font-semibold">
            Checkout email
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal"
              placeholder="you@example.com"
            />
          </label>
          <button
            disabled={loading}
            className="w-full rounded-xl bg-slate-950 px-4 py-3 font-semibold text-white disabled:opacity-60"
          >
            {loading ? "Looking up…" : "Find order"}
          </button>
          {message && (
            <p role="alert" className="text-sm text-red-700">
              {message}
            </p>
          )}
          {result && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
              <h2 className="font-bold text-emerald-950">
                Order {result.orderId}
              </h2>
              <p className="mt-2">
                Status: <strong>{result.status.replaceAll("_", " ")}</strong>
              </p>
              <p className="mt-1">
                Payment: <strong>{result.paymentStatus}</strong>
              </p>
              <p className="mt-1">
                Placed: {new Date(result.createdAt).toLocaleDateString()}
              </p>
              <p className="mt-1">
                Tracking number:{" "}
                <strong>{result.trackingNumber || "Not assigned yet"}</strong>
              </p>
            </div>
          )}
        </form>
      </main>
      <Footer />
    </>
  );
}
