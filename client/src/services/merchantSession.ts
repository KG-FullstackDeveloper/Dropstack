export const MERCHANT_TOKEN_KEY = "merchant_token";
export const MERCHANT_SESSION_INVALID_EVENT = "meo:merchant-session-invalid";

export function clearMerchantSession(expectedToken?: string): void {
  const currentToken = localStorage.getItem(MERCHANT_TOKEN_KEY);
  if (expectedToken && currentToken !== expectedToken) return;

  localStorage.removeItem(MERCHANT_TOKEN_KEY);
  localStorage.removeItem("merchant_user");
  localStorage.removeItem("meo_profile_name");
  localStorage.removeItem("meo_global_ai_conversation_v1");
}

export function isConfirmedInvalidMerchantSession(
  status: number,
  message: string,
): boolean {
  if (status !== 401) return false;
  return /invalid or expired (merchant )?session|merchant session is no longer valid|invalid or expired token|invalid merchant session/i.test(
    message,
  );
}

export function notifyMerchantSessionInvalid(token: string): void {
  window.dispatchEvent(
    new CustomEvent(MERCHANT_SESSION_INVALID_EVENT, { detail: { token } }),
  );
}
