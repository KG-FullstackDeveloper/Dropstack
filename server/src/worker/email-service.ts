import type { WorkerEnvironment } from "./types";

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] as string);
}

export async function sendOrderConfirmationEmail(
  env: WorkerEnvironment["Bindings"],
  input: {
    orderId: string; orderReference: string; customerName: string; customerEmail: string;
    total: number; currency: string; shippingAddress: string;
    items: Array<{ productName: string; quantity: number; total: number }>;
  },
): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return false;
  const rows = input.items.map((item) => `<tr><td>${escapeHtml(item.productName)} × ${item.quantity}</td><td>${escapeHtml(item.total.toFixed(2))} ${escapeHtml(input.currency)}</td></tr>`).join("");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `zelstack-order-confirmation/${input.orderId}`,
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.customerEmail],
      subject: `Order received: ${input.orderReference}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#111827;line-height:1.6"><h1>Order received</h1><p>Hello ${escapeHtml(input.customerName)},</p><p>We received order <strong>${escapeHtml(input.orderReference)}</strong>.</p><p>Payment status: pending verification. Payment has not been marked as paid.</p><table style="width:100%;border-collapse:collapse"><tbody>${rows}</tbody></table><p><strong>Total: ${escapeHtml(input.total.toFixed(2))} ${escapeHtml(input.currency)}</strong></p><p>Delivery estimate: as shown at checkout. Shipping is free.</p><p>Shipping address: ${escapeHtml(input.shippingAddress)}</p></div>`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const error = await response.text().catch(() => "");
    throw new Error(`Transactional email provider returned ${response.status}: ${error.slice(0, 300)}`);
  }
  return true;
}

export async function sendStoreOwnerOrderEmail(
  env: WorkerEnvironment["Bindings"],
  input: { orderId: string; customerName: string; customerEmail: string; total: number; currency: string },
): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !env.STORE_OWNER_EMAIL) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `zelstack-new-order/${input.orderId}`,
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [env.STORE_OWNER_EMAIL],
      subject: `New order ${input.orderId}`,
      html: `<p>New Global order received.</p><p>Customer: ${escapeHtml(input.customerName)} (${escapeHtml(input.customerEmail)})</p><p>Total: ${escapeHtml(input.total.toFixed(2))} ${escapeHtml(input.currency)}</p>`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Transactional email provider returned ${response.status}.`);
  return true;
}

export async function sendVerificationCode(
  env: WorkerEnvironment["Bindings"],
  input: { recipient: string; code: string; purpose: "password_reset" },
): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.EMAIL_FROM, to: [input.recipient],
      subject: "Zelstack password reset code",
      html: `<p>Your password reset code is <strong>${escapeHtml(input.code)}</strong>.</p><p>It expires in 10 minutes. If you didn't request this code, you can ignore this message.</p>`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Transactional email provider returned ${response.status}.`);
  return true;
}
