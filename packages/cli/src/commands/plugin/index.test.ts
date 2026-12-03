import { beforeEach, describe, expect, it, vi } from "vitest";

const listPlugins = vi.fn(async () => []);
const getPluginLogs = vi.fn(async () => [
  {
    sequence: 1,
    timestamp: "2026-08-16T12:00:00.000Z",
    stream: "stdout" as const,
    message: "ready",
  },
]);
const invokePluginRpc = vi.fn(async () => ({ ok: true }));
const close = vi.fn(async () => undefined);
const features: { plugins?: boolean; pluginManagement?: boolean; pluginLogs?: boolean } = {};

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(async () => ({
    getLastServerInfoMessage: () => ({ features }),
    listPlugins,
    getPluginLogs,
    invokePluginRpc,
    close,
  })),
}));

import { render } from "../../output/index.js";
import { runPluginListCommand, runPluginLogsCommand, runPluginRpcCommand } from "./index.js";

describe("plugin management commands", () => {
  beforeEach(() => {
    features.pluginManagement = false;
    features.pluginLogs = false;
    features.plugins = false;
    vi.clearAllMocks();
  });

  it("requires host support before attempting a management RPC", async () => {
    await expect(runPluginListCommand({}, {} as never)).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to use plugin management.",
    });
    expect(listPlugins).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("requires plugin log support before attempting the RPC", async () => {
    await expect(runPluginLogsCommand("example", {}, {} as never)).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to view plugin logs.",
    });
    expect(getPluginLogs).not.toHaveBeenCalled();
  });

  it("returns readable and JSON plugin log output", async () => {
    features.pluginLogs = true;
    const result = await runPluginLogsCommand("example", {}, {} as never);

    expect(getPluginLogs).toHaveBeenCalledWith("example");
    expect(render(result, { noColor: true })).toContain("ready");
    expect(JSON.parse(render(result, { format: "json" }))).toEqual([
      {
        sequence: 1,
        timestamp: "2026-08-16T12:00:00.000Z",
        stream: "stdout",
        message: "ready",
      },
    ]);
  });

  it("invokes a plugin RPC with parsed JSON and preserves its output", async () => {
    features.plugins = true;
    invokePluginRpc.mockResolvedValueOnce({
      snapshot: { factoryId: "factory-1", status: "planned" },
    });

    const result = await runPluginRpcCommand(
      "software-factory",
      "factory.start",
      { input: '{"cwd":"/tmp/factory"}' },
      {} as never,
    );

    expect(invokePluginRpc).toHaveBeenCalledWith("software-factory", "factory.start", {
      cwd: "/tmp/factory",
    });
    expect(JSON.parse(render(result, { format: "json" }))).toEqual({
      snapshot: { factoryId: "factory-1", status: "planned" },
    });
    expect(render(result, { noColor: true })).toBe(
      JSON.stringify({ snapshot: { factoryId: "factory-1", status: "planned" } }, null, 2),
    );
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid RPC input before connecting to the daemon", async () => {
    await expect(
      runPluginRpcCommand("software-factory", "factory.start", { input: "{" }, {} as never),
    ).rejects.toMatchObject({
      code: "INVALID_JSON",
      message: expect.stringContaining("Invalid JSON for --input"),
    });
    expect(invokePluginRpc).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("requires plugin support before invoking an RPC", async () => {
    await expect(
      runPluginRpcCommand("software-factory", "factory.start", { input: "{}" }, {} as never),
    ).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to invoke plugin RPCs.",
    });
    expect(invokePluginRpc).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
