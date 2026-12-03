import { describe, expect, it } from "vitest";
import { createIdentityToolkit } from "./identity-toolkit";

describe("identity toolkit", () => {
  it("creates a Google auth URI without putting the pairing offer on continueUri", async () => {
    const toolkit = createIdentityToolkit({
      apiKey: "test-key",
      fetch: async (input, init) => {
        expect(String(input)).toContain("accounts:createAuthUri");
        const body = JSON.parse(String(init?.body)) as { continueUri?: string };
        expect(body.continueUri).toBe("https://openfactoryai-pair.web.app/");
        expect(JSON.stringify(body)).not.toContain("offer");
        return new Response(
          JSON.stringify({ authUri: "https://accounts.google.com/o", sessionId: "sid" }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    });
    await expect(
      toolkit.createGoogleAuthUri("https://openfactoryai-pair.web.app/"),
    ).resolves.toEqual({
      authUri: "https://accounts.google.com/o",
      sessionId: "sid",
    });
  });

  it("fails closed when Google auth URI is missing", async () => {
    const toolkit = createIdentityToolkit({
      apiKey: "test-key",
      fetch: async () =>
        new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    await expect(
      toolkit.createGoogleAuthUri("https://openfactoryai-pair.web.app/"),
    ).rejects.toMatchObject({
      code: "google_unavailable",
      message: "Google sign-in is unavailable",
    });
  });
});
