import { describe, expect, it } from "vitest";
import {
  HOST_DIAGNOSTIC_CATEGORIES,
  buildHostDiagnosticsReport,
  redactDiagnosticEndpoint,
} from "./host-diagnostics-copy";

describe("redactDiagnosticEndpoint", () => {
  it("removes userinfo before the host", () => {
    expect(redactDiagnosticEndpoint("https://user:secret@relay.example:443")).toBe(
      "https://relay.example:443",
    );
  });
});

describe("buildHostDiagnosticsReport", () => {
  it("names a category that was not loaded", () => {
    const report = buildHostDiagnosticsReport({
      appVersion: "1.2.22",
      daemonVersion: null,
      platform: null,
      connectionType: null,
      endpoint: null,
      providerSummaries: null,
      plugins: null,
      errorCodes: null,
      workspaceCount: null,
      agentCount: null,
      includeLogs: false,
      logs: null,
    });
    expect(report).toContain("App and daemon versions: app 1.2.22; daemon unknown");
    expect(report).toContain("Provider readiness: omitted (not loaded)");
    expect(report).toContain("Recent logs: not included");
    expect(HOST_DIAGNOSTIC_CATEGORIES).toContain("Provider readiness");
  });

  it("drops error text that is not a code", () => {
    const report = buildHostDiagnosticsReport({
      appVersion: null,
      daemonVersion: null,
      platform: "darwin",
      connectionType: "direct TCP",
      endpoint: "https://user:secret@relay.example",
      providerSummaries: ["Claude Ready"],
      plugins: [{ id: "software-factory", source: "local", status: "running" }],
      errorCodes: ["Sign in to continue", "HOST_OFFLINE"],
      workspaceCount: 2,
      agentCount: 1,
      includeLogs: true,
      logs: ["token=abc123 bearer sk-live openkals://pair"],
    });
    expect(report).not.toContain("secret");
    expect(report).not.toContain("Sign in to continue");
    expect(report).toContain("HOST_OFFLINE");
    expect(report).toContain("token=[redacted]");
    expect(report).toContain("bearer [redacted]");
    expect(report).toContain("openkals://[redacted]");
    expect(report).not.toContain("abc123");
  });
});
