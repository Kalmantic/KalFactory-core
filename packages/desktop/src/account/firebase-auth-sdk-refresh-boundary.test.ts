import { describe, expect, it } from "vitest";
import { createFirebaseAuthSdk } from "./firebase-auth-sdk.js";

const validTokens = {
  user_id: "synthetic-user",
  refresh_token: "synthetic-rotated-refresh",
  id_token: "synthetic-refreshed-id",
};

const invalidFields = ["user_id", "refresh_token", "id_token"].flatMap((field) =>
  [17, true, { unexpected: true }, ["unexpected"]].map((value) => ({ field, value })),
);

describe("Firebase refresh response boundary", () => {
  it.each(invalidFields)(
    "rejects truthy non-string $field=$value before profile lookup",
    async ({ field, value }) => {
      const requests: string[] = [];
      const auth = createFirebaseAuthSdk({
        fetch: responsePort({ ...validTokens, [field]: value }, requests),
      });

      await expect(auth.restoreWithRefreshToken("synthetic-old-refresh")).rejects.toMatchObject({
        code: "unavailable",
        message: "Account session was incomplete",
      });
      expect(requests).toEqual(["/v1/token"]);
    },
  );

  it.each([null, true, "unexpected", ["unexpected"], {}, { ...validTokens, id_token: "" }])(
    "rejects malformed successful token body %j with the account error contract",
    async (body) => {
      const requests: string[] = [];
      const auth = createFirebaseAuthSdk({ fetch: responsePort(body, requests) });

      await expect(auth.restoreWithRefreshToken("synthetic-old-refresh")).rejects.toMatchObject({
        code: "unavailable",
        message: "Account session was incomplete",
      });
      expect(requests).toEqual(["/v1/token"]);
    },
  );

  it("preserves valid token rotation and typed profile lookup", async () => {
    const requests: string[] = [];
    const auth = createFirebaseAuthSdk({ fetch: responsePort(validTokens, requests) });

    await expect(auth.restoreWithRefreshToken("synthetic-old-refresh")).resolves.toEqual({
      uid: validTokens.user_id,
      refreshToken: validTokens.refresh_token,
      idToken: validTokens.id_token,
      email: "person@example.invalid",
      displayName: "Synthetic Person",
    });
    expect(requests).toEqual(["/v1/token", "/v1/accounts:lookup"]);
  });
});

function responsePort(body: unknown, requests: string[]): typeof fetch {
  return async (url, init) => {
    const endpoint = new URL(String(url));
    requests.push(endpoint.pathname);
    expect(init?.method).toBe("POST");
    if (endpoint.pathname === "/v1/token") {
      expect(endpoint.origin).toBe("https://securetoken.googleapis.com");
      expect(init?.body?.toString()).toBe(
        "grant_type=refresh_token&refresh_token=synthetic-old-refresh",
      );
      return jsonResponse(body);
    }
    expect(endpoint.origin).toBe("https://identitytoolkit.googleapis.com");
    expect(endpoint.pathname).toBe("/v1/accounts:lookup");
    expect(JSON.parse(String(init?.body))).toEqual({ idToken: validTokens.id_token });
    return jsonResponse({
      users: [{ email: "person@example.invalid", displayName: "Synthetic Person" }],
    });
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
