import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const hostingRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "resources",
  "google-auth-hosting",
);
const bounce = readFileSync(join(hostingRoot, "index.html"), "utf8");
const hosting = readFileSync(join(hostingRoot, "firebase.json"), "utf8");

describe("google auth factory bounce", () => {
  it("opens packaged open-Factory via openfactory://auth/google", () => {
    expect(bounce).toContain("location.replace");
    expect(bounce).toContain("openfactory://auth/google");
    expect(bounce).toContain("Returning to open-Factory");
    expect(bounce).not.toContain("openkals://");
    expect(bounce).not.toContain("openFactory://");
    expect(bounce).not.toContain("serviceWorker");
    expect(bounce).not.toContain("/__/auth/handler");
    expect(bounce).not.toContain("127.0.0.1");
  });

  it("keeps a clickable Open open-Factory link so Chrome can return on a first-time Mac", () => {
    expect(bounce).toMatch(/<a[^>]*id="open"[^>]*>Open open-Factory<\/a>/);
    expect(bounce).toContain('"openfactory://auth/google" + location.search + location.hash');
  });

  it("deploys the bounce on the factory.openfactoryai.co hosting site", () => {
    expect(hosting).toContain('"site": "openfactoryai-factory"');
  });
});
