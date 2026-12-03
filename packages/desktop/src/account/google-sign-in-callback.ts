import { AccountServiceError } from "./account-session.js";

export const OPENFACTORY_GOOGLE_AUTH_SCHEME = "openfactory";
export const OPENFACTORY_GOOGLE_AUTH_HOST = "auth";
export const OPENFACTORY_GOOGLE_AUTH_PATH = "/google";
export const GOOGLE_AUTH_CONTINUE_URL = "https://factory.openfactoryai.co/";

export function googleAuthContinueUrl(): string {
  return GOOGLE_AUTH_CONTINUE_URL;
}

/** State is opaque, single-valued, and unrelated to provider selection. */
export function oauthStateFromUrl(url: URL): string | null {
  const states = [
    ...url.searchParams.getAll("state"),
    ...new URLSearchParams(url.hash.slice(1)).getAll("state"),
  ];
  return states.length === 1 && states[0]?.trim() ? states[0] : null;
}

/** Auth URLs are consumed before navigation and must never enter raw argv logs. */
export function isDesktopAuthNamespace(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "openfactory:" || url.protocol === "openkals:") &&
      url.hostname.toLowerCase() === "auth"
    );
  } catch {
    return /^(?:openfactory|openkals):\/\/auth(?:[/:?#]|$)/i.test(value);
  }
}

export function partitionDesktopAuthArguments(argv: string[]): {
  hasAuth: boolean;
  callback: string | null;
  safeArgv: string[];
} {
  return {
    hasAuth: argv.some(isDesktopAuthNamespace),
    callback: parseOpenFactoryGoogleAuthReturnFromArgv(argv),
    safeArgv: argv.filter((arg) => !isDesktopAuthNamespace(arg)),
  };
}

export function parseOpenFactoryGoogleAuthReturn(urlString: string): URL | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  if (url.protocol.toLowerCase() !== `${OPENFACTORY_GOOGLE_AUTH_SCHEME}:`) return null;
  if (url.hostname.toLowerCase() !== OPENFACTORY_GOOGLE_AUTH_HOST) return null;
  if (normalizePath(url.pathname).toLowerCase() !== OPENFACTORY_GOOGLE_AUTH_PATH) return null;
  const continueUrl = new URL(googleAuthContinueUrl());
  continueUrl.search = url.search;
  continueUrl.hash = url.hash;
  if (url.searchParams.has("error") || url.searchParams.has("code") || tokenFromRedirect(url)) {
    return continueUrl;
  }
  return null;
}

export function parseOpenFactoryGoogleAuthReturnFromArgv(argv: string[]): string | null {
  for (const arg of argv) {
    if (parseOpenFactoryGoogleAuthReturn(arg)) return arg;
  }
  return null;
}

export function googleSignInCallbackError(url: URL): boolean {
  return url.searchParams.has("error");
}

export function googleSignInCallbackHasCredential(url: URL): boolean {
  if (url.searchParams.has("code")) return true;
  return tokenFromRedirect(url) !== null;
}

export function microsoftSignInCallbackHasCode(url: URL): boolean {
  const fragment = new URLSearchParams(url.hash.slice(1));
  const tokenKeys = [
    "access_token",
    "accessToken",
    "id_token",
    "idToken",
    "oauthAccessToken",
    "oauthIdToken",
  ];
  return (
    Boolean(url.searchParams.get("code")?.trim()) &&
    !tokenKeys.some((key) => url.searchParams.has(key) || fragment.has(key))
  );
}

export function requireHttpsGoogleAuthUri(authUri: string): string {
  let auth: URL;
  try {
    auth = new URL(authUri);
  } catch {
    throw new AccountServiceError("google_unavailable", "Google sign-in is unavailable");
  }
  if (auth.protocol !== "https:") {
    throw new AccountServiceError("google_unavailable", "Google sign-in is unavailable");
  }
  return auth.href;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function tokenFromRedirect(url: URL): string | null {
  const fromQuery = url.searchParams.get("id_token") ?? url.searchParams.get("idToken");
  if (fromQuery) return fromQuery;
  const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  const params = new URLSearchParams(hash);
  return params.get("id_token") ?? params.get("idToken");
}
