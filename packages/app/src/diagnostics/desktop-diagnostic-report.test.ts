import { describe, expect, test } from "vitest";
import {
  collectDesktopDiagnosticSections,
  type DesktopDiagnosticSources,
} from "./desktop-diagnostic-report";

function makeSources(): DesktopDiagnosticSources {
  return {
    getStatus: async () => ({
      serverId: "server-1",
      status: "running",
      listen: "127.0.0.1:6767",
      hostname: "host",
      pid: 4242,
      home: "/openkals/home",
      version: "1.2.3",
      desktopManaged: true,
      error: null,
      os: "darwin",
      arch: "arm64",
      appVersion: "1.2.4",
      electronVersion: "37.2.6",
    }),
    getDaemonLogs: async () => ({
      logPath: "/openkals/home/daemon.log",
      contents:
        "daemon line one\n" +
        '{"module":"plugins","pluginId":"software-factory","msg":"factory.bind {\\"kind\\":\\"lookup_skipped\\",\\"op\\":\\"snapshot\\"}"}\n' +
        "daemon line two",
    }),
    getAppLogs: async () => ({
      logPath: "/logs/openKals/main.log",
      contents: "[login-shell-env] start\n[login-shell-env] failed",
    }),
  };
}

describe("desktop diagnostic report", () => {
  test("starts desktop diagnostic requests together", async () => {
    const calls: string[] = [];
    let releaseAppLogs: () => void = () => {};
    const appLogGate = new Promise<void>((resolve) => {
      releaseAppLogs = resolve;
    });
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getStatus: async () => {
        calls.push("status");
        return makeSources().getStatus();
      },
      getDaemonLogs: async () => {
        calls.push("daemonLogs");
        return makeSources().getDaemonLogs();
      },
      getAppLogs: async () => {
        calls.push("appLogs");
        await appLogGate;
        return makeSources().getAppLogs();
      },
    };

    const resultPromise = collectDesktopDiagnosticSections(sources);

    expect(calls).toEqual(["status", "daemonLogs", "appLogs"]);
    releaseAppLogs();
    await expect(resultPromise).resolves.toMatchObject({ status: "done" });
  });

  test("includes the Electron main-process log after the daemon log", async () => {
    const result = await collectDesktopDiagnosticSections(makeSources());
    const report = result.sections.join("\n\n");

    expect(result.status).toBe("done");
    expect(report).toContain("  Daemon version: 1.2.3");
    expect(report).toContain("  OS: darwin");
    expect(report).toContain("  Arch: arm64");
    expect(report).toContain("  App version: 1.2.4");
    expect(report).toContain("  Electron: 37.2.6");
    expect(report).toContain("  Log path: /openkals/home/daemon.log");
    expect(report).toContain("  App log path: /logs/openKals/main.log");
    expect(report).toContain('Factory log\n  {"module":"plugins"');
    expect(report).toContain("lookup_skipped");
    expect(report).toContain("factory.bind");
    expect(report).toContain("Desktop daemon log tail\n  daemon line one");
    expect(report).toContain(
      "Desktop app log tail\n  [login-shell-env] start\n  [login-shell-env] failed",
    );
    expect(report.indexOf("Desktop app log tail")).toBeGreaterThan(
      report.indexOf("Desktop daemon log tail"),
    );
  });

  test("keeps daemon diagnostics when the Electron app log fails", async () => {
    const sources = {
      ...makeSources(),
      getAppLogs: async () => {
        throw new Error("app log unavailable");
      },
    };

    const result = await collectDesktopDiagnosticSections(sources);
    const report = result.sections.join("\n\n");

    expect(result.status).toBe("failed");
    expect(report).toContain("Desktop daemon log tail\n  daemon line one");
    expect(report).toContain("Desktop app log tail\n  Error: app log unavailable");
  });
});
