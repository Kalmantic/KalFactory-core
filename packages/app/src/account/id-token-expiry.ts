/**
 * Expiry of a Firebase ID token, in epoch milliseconds, or null when it can't
 * be read. This only decodes the payload; the daemon verifies the signature.
 */
export function idTokenExpiresAtMs(idToken: string): number | null {
  const payload = idToken.split(".")[1];
  if (!payload) return null;
  try {
    const base64 = payload.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const claims: unknown = JSON.parse(atob(padded));
    if (typeof claims !== "object" || claims === null) return null;
    const exp = (claims as { exp?: unknown }).exp;
    return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Refresh a token this long before it expires. */
export const ID_TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
