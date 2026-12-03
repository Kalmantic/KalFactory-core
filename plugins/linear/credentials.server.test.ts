import { describe, expect, it } from "vitest";
import { readLinearCredential, type LinearEnvironment } from "./credentials.server";

describe("Linear environment credentials", () => {
  it("treats missing or empty credentials as local not-configured without reading other environment", () => {
    for (const value of [undefined, "", "   "]) {
      const reads: string[] = [];
      const environment: LinearEnvironment = {
        read(name) {
          reads.push(name);
          return value;
        },
      };
      expect(readLinearCredential(environment)).toEqual({ status: "not_configured" });
      expect(reads).toEqual(["LINEAR_API_KEY"]);
    }
  });

  it("validates bounded opaque keys and rejects unsafe environment values without echoing them", () => {
    const environment: LinearEnvironment = { read: () => "  lin_api_synthetic-only  " };
    expect(readLinearCredential(environment)).toEqual({
      status: "configured",
      source: "environment",
      apiKey: "lin_api_synthetic-only",
    });
    for (const value of [
      "synthetic\0secret",
      "synthetic\nsecret",
      "synthetic\rsecret",
      "synthetic secret",
      "synthetic\tsecret",
      "synthetic\u0001secret",
      "x".repeat(4097),
      "😀".repeat(1025),
    ]) {
      const result = readLinearCredential({ read: () => value });
      expect(result).toEqual({ status: "invalid_configuration" });
      expect(JSON.stringify(result)).not.toContain("secret");
    }
    expect(readLinearCredential({ read: () => "x".repeat(4096) })).toEqual({
      status: "configured",
      source: "environment",
      apiKey: "x".repeat(4096),
    });
  });
});
