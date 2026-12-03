import { describe, expect, it } from "vitest";
import { configuredUpdateFeed, isAllowedSelfHostedUpdateUrl } from "./self-hosted-update-feed";
describe("self-hosted update feed", () => {
  it("has no managed service fallback", () => {
    expect(configuredUpdateFeed({})).toBeNull();
    expect(isAllowedSelfHostedUpdateUrl("https://example.test/update.zip", null)).toBe(false);
  });
  it("limits requests to the configured origin", () => {
    const feed = configuredUpdateFeed({
      SOFTWARE_FACTORY_UPDATE_URL: "https://updates.example.test/releases/",
    });
    expect(
      isAllowedSelfHostedUpdateUrl("https://updates.example.test/releases/build.zip", feed),
    ).toBe(true);
    expect(isAllowedSelfHostedUpdateUrl("https://other.example.test/build.zip", feed)).toBe(false);
    expect(
      isAllowedSelfHostedUpdateUrl("https://user:pass@updates.example.test/build.zip", feed),
    ).toBe(false);
  });
  it("allows local development while rejecting unsafe configured origins", () => {
    expect(
      configuredUpdateFeed({ SOFTWARE_FACTORY_UPDATE_URL: "http://127.0.0.1:8787/" })?.port,
    ).toBe("8787");
    for (const value of [
      "http://remote.example.test",
      "https://user:pass@example.test",
      "https://example.test/?token=example",
    ]) {
      expect(() => configuredUpdateFeed({ SOFTWARE_FACTORY_UPDATE_URL: value })).toThrow();
    }
  });
});
