import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  createFirebaseIdTokenVerifier,
  createGoogleSecureTokenKeySource,
  IdTokenVerificationError,
  parseCacheControlMaxAge,
  type FetchedResponse,
  type SigningKeySource,
} from "./firebase-id-token.js";

const PROJECT_ID = "demo-project";
const NOW_MS = Date.UTC(2026, 10, 15, 12, 0, 0);
const NOW = Math.floor(NOW_MS / 1000);

const signingPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherPair = generateKeyPairSync("rsa", { modulusLength: 2048 });

function keySource(keys: Record<string, KeyObject>): SigningKeySource {
  return { getKey: async (kid) => keys[kid] ?? null };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(input: {
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  privateKey?: KeyObject;
}): string {
  const header = { alg: "RS256", kid: "key-1", typ: "JWT", ...input.header };
  const claims = {
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    sub: "uid-alice",
    iat: NOW - 60,
    auth_time: NOW - 600,
    exp: NOW + 3000,
    email: "alice@example.com",
    email_verified: true,
    ...input.claims,
  };
  const signingInput = `${encode(header)}.${encode(claims)}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(input.privateKey ?? signingPair.privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

function verifier() {
  return createFirebaseIdTokenVerifier({
    projectId: PROJECT_ID,
    keys: keySource({ "key-1": signingPair.publicKey }),
    now: () => NOW_MS,
  });
}

async function rejectionCode(token: string): Promise<string> {
  try {
    await verifier().verify(token);
  } catch (error) {
    if (error instanceof IdTokenVerificationError) return error.code;
    throw error;
  }
  throw new Error("Expected the token to be rejected");
}

describe("Firebase ID token verification", () => {
  test("a valid token yields the uid, email and verified flag", async () => {
    await expect(verifier().verify(signToken({}))).resolves.toEqual({
      uid: "uid-alice",
      email: "alice@example.com",
      emailVerified: true,
      expiresAt: NOW + 3000,
    });
  });

  test("an expired token is rejected", async () => {
    expect(await rejectionCode(signToken({ claims: { exp: NOW - 1 } }))).toBe("expired");
  });

  test("a token for another project is rejected", async () => {
    expect(await rejectionCode(signToken({ claims: { aud: "other-project" } }))).toBe(
      "wrong_audience",
    );
  });

  test("a token from another issuer is rejected", async () => {
    expect(
      await rejectionCode(
        signToken({ claims: { iss: "https://securetoken.google.com/other-project" } }),
      ),
    ).toBe("wrong_issuer");
  });

  test("a token signed by another key is rejected", async () => {
    expect(await rejectionCode(signToken({ privateKey: otherPair.privateKey }))).toBe(
      "bad_signature",
    );
  });

  test("a tampered payload fails the signature check", async () => {
    const [header, , signature] = signToken({}).split(".");
    const forged = `${header}.${encode({ sub: "uid-mallory", aud: PROJECT_ID })}.${signature}`;
    expect(await rejectionCode(forged)).toBe("bad_signature");
  });

  test("an unverified email is returned but not marked verified", async () => {
    await expect(
      verifier().verify(signToken({ claims: { email_verified: false } })),
    ).resolves.toMatchObject({
      uid: "uid-alice",
      email: "alice@example.com",
      emailVerified: false,
    });
  });

  test("an unknown key id is rejected", async () => {
    expect(await rejectionCode(signToken({ header: { kid: "rotated-away" } }))).toBe("unknown_key");
  });

  test("a non-RS256 token is rejected", async () => {
    expect(await rejectionCode(signToken({ header: { alg: "HS256" } }))).toBe(
      "unsupported_algorithm",
    );
  });

  test("a token issued in the future is rejected", async () => {
    expect(await rejectionCode(signToken({ claims: { iat: NOW + 3600 } }))).toBe(
      "issued_in_future",
    );
    expect(await rejectionCode(signToken({ claims: { auth_time: NOW + 3600 } }))).toBe(
      "issued_in_future",
    );
  });

  test("a token without a subject is rejected", async () => {
    expect(await rejectionCode(signToken({ claims: { sub: "" } }))).toBe("missing_subject");
  });

  test("garbage is rejected as malformed", async () => {
    expect(await rejectionCode("not-a-jwt")).toBe("malformed");
  });
});

describe("Google securetoken key source", () => {
  function response(input: { body: unknown; cacheControl?: string }): FetchedResponse {
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name) =>
          name.toLowerCase() === "cache-control" ? (input.cacheControl ?? null) : null,
      },
      json: async () => input.body,
    };
  }

  test("caches keys for the Cache-Control max-age", async () => {
    let now = NOW_MS;
    const fetched: string[] = [];
    const source = createGoogleSecureTokenKeySource({
      now: () => now,
      parseCertificate: () => signingPair.publicKey,
      fetch: async (url) => {
        fetched.push(url);
        return response({ body: { "key-1": "pem" }, cacheControl: "public, max-age=600" });
      },
    });

    expect(await source.getKey("key-1")).toBe(signingPair.publicKey);
    now += 599_000;
    expect(await source.getKey("key-1")).toBe(signingPair.publicKey);
    expect(fetched).toHaveLength(1);
    now += 2_000;
    await source.getKey("key-1");
    expect(fetched).toHaveLength(2);
  });

  test("an unknown key id refetches at most once a minute", async () => {
    let now = NOW_MS;
    let fetches = 0;
    const source = createGoogleSecureTokenKeySource({
      now: () => now,
      parseCertificate: () => signingPair.publicKey,
      fetch: async () => {
        fetches += 1;
        return response({ body: { "key-1": "pem" }, cacheControl: "max-age=3600" });
      },
    });
    await source.getKey("key-1");
    expect(await source.getKey("key-2")).toBeNull();
    expect(fetches).toBe(1);
    now += 61_000;
    expect(await source.getKey("key-2")).toBeNull();
    expect(fetches).toBe(2);
  });

  test("parses max-age", () => {
    expect(parseCacheControlMaxAge("public, max-age=19302, must-revalidate")).toBe(19302);
    expect(parseCacheControlMaxAge("no-cache")).toBeNull();
    expect(parseCacheControlMaxAge(null)).toBeNull();
  });
});
