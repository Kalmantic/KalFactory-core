import { describe, expect, it } from "vitest";
import { describeHostEnvironment, hostDetailFacts } from "./host-environment";

describe("describeHostEnvironment", () => {
  it("stays quiet for a packaged local host", () => {
    expect(
      describeHostEnvironment({
        desktopManaged: true,
        connectionType: "tcp",
        endpoint: "127.0.0.1:6767",
        remoteName: null,
      }).kind,
    ).toBe("packaged");
  });

  it("names a checkout daemon from the host fact, then shows the port", () => {
    expect(
      describeHostEnvironment({
        desktopManaged: false,
        connectionType: "tcp",
        endpoint: "127.0.0.1:6768",
        remoteName: null,
      }),
    ).toEqual({ kind: "development", port: "6768", remoteName: null });
  });

  it("does not call a host development from the port alone", () => {
    expect(
      describeHostEnvironment({
        desktopManaged: null,
        connectionType: "tcp",
        endpoint: "127.0.0.1:6768",
        remoteName: null,
      }).kind,
    ).toBe("unknown");
  });

  it("names a relay host without rendering connection secrets", () => {
    expect(
      describeHostEnvironment({
        desktopManaged: false,
        connectionType: "relay",
        endpoint: "https://user:secret@relay.example:443",
        remoteName: "build-server",
      }),
    ).toEqual({ kind: "remote", port: null, remoteName: "build-server" });
  });

  it("drops a remote name that contains userinfo", () => {
    expect(
      describeHostEnvironment({
        desktopManaged: null,
        connectionType: "relay",
        endpoint: null,
        remoteName: "user:secret@build-server",
      }).remoteName,
    ).toBeNull();
  });
});

describe("hostDetailFacts", () => {
  it("shows packaged topology, the daemon home, and a redacted endpoint", () => {
    expect(
      hostDetailFacts({
        desktopManaged: true,
        connectionType: "local",
        endpoint: "https://user:secret@127.0.0.1:6767",
        remoteName: null,
        version: "1.2.22",
        home: "/Users/dev/.openkals",
      }),
    ).toEqual({
      environment: "packaged",
      version: "1.2.22",
      endpoint: "https://127.0.0.1:6767",
      home: "/Users/dev/.openkals",
      connection: "local",
    });
  });

  it("leaves missing home, version, and endpoint unknown", () => {
    expect(
      hostDetailFacts({
        desktopManaged: null,
        connectionType: null,
        endpoint: "   ",
        remoteName: null,
        version: null,
        home: null,
      }),
    ).toEqual({
      environment: "unknown",
      version: null,
      endpoint: null,
      home: null,
      connection: null,
    });
  });
});
