import { createVerify, X509Certificate, type KeyObject } from "node:crypto";

/**
 * Verifies Firebase Auth ID tokens without the Admin SDK.
 *
 * The checks follow Firebase's "verify ID tokens using a third-party JWT
 * library" contract: RS256 over Google's securetoken keys, `aud` is the
 * project id, `iss` is the securetoken issuer for that project, `exp` is in
 * the future, `iat` and `auth_time` are in the past, and `sub` is the uid.
 */

export const GOOGLE_SECURETOKEN_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

/** Tolerated clock drift between this computer and Google, in seconds. */
const CLOCK_SKEW_SECONDS = 60;
/** Firebase caps a uid at 128 characters. */
const MAX_UID_LENGTH = 128;

export interface VerifiedIdentity {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** Token expiry, epoch seconds. */
  expiresAt: number;
}

export type IdTokenVerificationErrorCode =
  | "malformed"
  | "unsupported_algorithm"
  | "unknown_key"
  | "bad_signature"
  | "expired"
  | "issued_in_future"
  | "wrong_audience"
  | "wrong_issuer"
  | "missing_subject"
  | "keys_unavailable";

export class IdTokenVerificationError extends Error {
  readonly name = "IdTokenVerificationError";
  constructor(
    readonly code: IdTokenVerificationErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface SigningKeySource {
  /** Returns the public key for `kid`, or null when Google does not publish it. */
  getKey(kid: string): Promise<KeyObject | null>;
}

export interface FirebaseIdTokenVerifier {
  readonly projectId: string;
  verify(idToken: string): Promise<VerifiedIdentity>;
}

export function createFirebaseIdTokenVerifier(input: {
  projectId: string;
  keys: SigningKeySource;
  now?: () => number;
}): FirebaseIdTokenVerifier {
  const projectId = input.projectId.trim();
  if (!projectId) {
    throw new Error("A Firebase project id is required to verify ID tokens");
  }
  const nowSeconds = () => Math.floor((input.now ?? Date.now)() / 1000);
  const issuer = `https://securetoken.google.com/${projectId}`;

  return {
    projectId,
    async verify(idToken) {
      const parts = idToken.split(".");
      if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
        throw new IdTokenVerificationError("malformed", "ID token is not a JWT");
      }
      const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
      const header = decodeJsonSegment(encodedHeader);
      const payload = decodeJsonSegment(encodedPayload);

      if (header.alg !== "RS256") {
        throw new IdTokenVerificationError("unsupported_algorithm", "ID token is not RS256");
      }
      if (typeof header.kid !== "string" || header.kid.length === 0) {
        throw new IdTokenVerificationError("malformed", "ID token has no key id");
      }

      const key = await input.keys.getKey(header.kid);
      if (!key) {
        throw new IdTokenVerificationError("unknown_key", "ID token key is not published");
      }
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${encodedHeader}.${encodedPayload}`);
      verifier.end();
      if (!verifier.verify(key, Buffer.from(encodedSignature, "base64url"))) {
        throw new IdTokenVerificationError("bad_signature", "ID token signature is invalid");
      }

      const now = nowSeconds();
      const exp = numericClaim(payload, "exp");
      const iat = numericClaim(payload, "iat");
      const authTime = numericClaim(payload, "auth_time");
      if (exp <= now) {
        throw new IdTokenVerificationError("expired", "ID token has expired");
      }
      if (iat > now + CLOCK_SKEW_SECONDS || authTime > now + CLOCK_SKEW_SECONDS) {
        throw new IdTokenVerificationError("issued_in_future", "ID token is from the future");
      }
      if (payload.aud !== projectId) {
        throw new IdTokenVerificationError("wrong_audience", "ID token is for another project");
      }
      if (payload.iss !== issuer) {
        throw new IdTokenVerificationError("wrong_issuer", "ID token has the wrong issuer");
      }
      const uid = payload.sub;
      if (typeof uid !== "string" || uid.length === 0 || uid.length > MAX_UID_LENGTH) {
        throw new IdTokenVerificationError("missing_subject", "ID token has no user id");
      }

      const email = typeof payload.email === "string" && payload.email ? payload.email : null;
      return {
        uid,
        email,
        emailVerified: email !== null && payload.email_verified === true,
        expiresAt: exp,
      };
    },
  };
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new IdTokenVerificationError("malformed", "ID token segment is not JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IdTokenVerificationError("malformed", "ID token segment is not an object");
  }
  return value as Record<string, unknown>;
}

function numericClaim(payload: Record<string, unknown>, claim: string): number {
  const value = payload[claim];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new IdTokenVerificationError("malformed", `ID token has no ${claim}`);
  }
  return value;
}

export interface FetchedResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** Reads `max-age` from a Cache-Control header, in seconds. */
export function parseCacheControlMaxAge(header: string | null): number | null {
  if (!header) return null;
  for (const directive of header.split(",")) {
    const [name, value] = directive.trim().split("=");
    if (name?.toLowerCase() !== "max-age" || value === undefined) continue;
    const seconds = Number.parseInt(value, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }
  return null;
}

/**
 * Google's securetoken certificates, cached for as long as Google's
 * Cache-Control allows. A key id that is not in the cache refetches at most
 * once a minute, so a rotated key is picked up without hammering Google.
 */
export function createGoogleSecureTokenKeySource(input?: {
  fetch?: (url: string) => Promise<FetchedResponse>;
  now?: () => number;
  parseCertificate?: (pem: string) => KeyObject;
  url?: string;
}): SigningKeySource {
  const fetchImpl = input?.fetch ?? ((url: string) => fetch(url));
  const now = input?.now ?? Date.now;
  const parseCertificate =
    input?.parseCertificate ?? ((pem: string) => new X509Certificate(pem).publicKey);
  const url = input?.url ?? GOOGLE_SECURETOKEN_CERTS_URL;
  const MISSING_KEY_REFETCH_MS = 60_000;

  let cache: { keys: Map<string, KeyObject>; expiresAt: number; fetchedAt: number } | null = null;
  let inflight: Promise<Map<string, KeyObject>> | null = null;

  async function load(): Promise<Map<string, KeyObject>> {
    if (inflight) return inflight;
    inflight = (async () => {
      let response: FetchedResponse;
      try {
        response = await fetchImpl(url);
      } catch {
        throw new IdTokenVerificationError("keys_unavailable", "Couldn't fetch Google keys");
      }
      if (!response.ok) {
        throw new IdTokenVerificationError(
          "keys_unavailable",
          `Google keys request failed (${response.status})`,
        );
      }
      const body = await response.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new IdTokenVerificationError("keys_unavailable", "Google keys are malformed");
      }
      const keys = new Map<string, KeyObject>();
      for (const [kid, pem] of Object.entries(body as Record<string, unknown>)) {
        if (typeof pem !== "string") continue;
        try {
          keys.set(kid, parseCertificate(pem));
        } catch {
          // Skip a certificate Node can't read; the others still verify.
        }
      }
      const fetchedAt = now();
      const maxAge = parseCacheControlMaxAge(response.headers.get("cache-control")) ?? 0;
      cache = { keys, fetchedAt, expiresAt: fetchedAt + maxAge * 1000 };
      return keys;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  return {
    async getKey(kid) {
      const current = cache;
      if (current && current.expiresAt > now()) {
        const key = current.keys.get(kid);
        if (key) return key;
        if (now() - current.fetchedAt < MISSING_KEY_REFETCH_MS) return null;
      }
      const keys = await load();
      return keys.get(kid) ?? null;
    },
  };
}
