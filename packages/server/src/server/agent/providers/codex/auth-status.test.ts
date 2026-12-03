import { describe, expect, test } from "vitest";
import { codexAccountAuthStatus } from "./auth-status.js";

describe("Codex account response", () => {
  test("recognizes an OpenAI account without retaining its details", () => {
    expect(
      codexAccountAuthStatus({
        requiresOpenaiAuth: true,
        account: { type: "chatgpt", email: "PRIVATE_SENTINEL" },
      }),
    ).toBe("authenticated");
  });

  test("only calls a null account logged out when OpenAI auth is required", () => {
    expect(codexAccountAuthStatus({ requiresOpenaiAuth: true, account: null })).toBe(
      "unauthenticated",
    );
    expect(codexAccountAuthStatus({ requiresOpenaiAuth: false, account: null })).toBe("unknown");
    expect(
      codexAccountAuthStatus({ requiresOpenaiAuth: false, account: { type: "chatgpt" } }),
    ).toBe("unknown");
    expect(codexAccountAuthStatus({ account: null })).toBe("unknown");
    expect(codexAccountAuthStatus({ requiresOpenaiAuth: true, account: {} })).toBe("unknown");
  });
});
