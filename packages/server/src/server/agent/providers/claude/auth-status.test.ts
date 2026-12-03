import { describe, expect, test, vi } from "vitest";
import type { execCommand } from "../../../../utils/spawn.js";
import { parseClaudeAuthStatus, probeClaudeAuthStatus } from "./auth-status.js";

describe("Claude noninteractive authentication status", () => {
  test.each(["claude.ai", "oauth_token", "api_key", "api_key_helper", "third_party"])(
    "accepts the documented signed-in method %s without retaining account data",
    (authMethod) => {
      expect(
        parseClaudeAuthStatus(
          JSON.stringify({ loggedIn: true, authMethod, email: "PRIVATE_SENTINEL" }),
        ),
      ).toBe("authenticated");
    },
  );

  test("does not reject alternative authentication or ambiguous output", () => {
    const loggedOut = JSON.stringify({ loggedIn: false, authMethod: "none" });
    // A global status cannot rule out a workspace or managed key helper.
    expect(parseClaudeAuthStatus(loggedOut)).toBe("unknown");
    expect(
      parseClaudeAuthStatus(
        JSON.stringify({ loggedIn: false, authMethod: "none", apiKeyHelper: "configured" }),
      ),
    ).toBe("unknown");
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: true }))).toBe("unknown");
    expect(parseClaudeAuthStatus("not JSON")).toBe("unknown");
  });

  test("uses a bounded, cancellable status command and recognizes exit-one JSON", async () => {
    const signal = new AbortController().signal;
    const run = vi.fn(async (..._args: Parameters<typeof execCommand>) => {
      throw Object.assign(new Error("redacted"), {
        code: 1,
        stdout: JSON.stringify({ loggedIn: false, authMethod: "none" }),
      });
    });
    expect(await probeClaudeAuthStatus({ signal, run })).toBe("unknown");
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]?.[1]).toEqual(["auth", "status"]);
    expect(run.mock.calls[0]?.[2]).toMatchObject({ timeout: 1_500, signal, maxBuffer: 8_192 });
  });

  test("never invokes a custom command and treats command errors as unknown", async () => {
    const run = vi.fn(async () => ({ stdout: "", stderr: "" }));
    expect(
      await probeClaudeAuthStatus({
        runtimeSettings: { command: { mode: "replace", argv: ["custom"] } },
        run,
      }),
    ).toBe("unknown");
    expect(run).not.toHaveBeenCalled();
    expect(
      await probeClaudeAuthStatus({
        run: vi.fn(async () => {
          throw new Error("secret");
        }),
      }),
    ).toBe("unknown");
  });
});
