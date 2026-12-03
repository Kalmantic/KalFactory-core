import { beforeEach, describe, expect, it, vi } from "vitest";

const invokePluginRpc = vi.fn(async () => ({ ok: true }));
const close = vi.fn(async () => undefined);
const features: { plugins?: boolean } = {};

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(async () => ({
    getLastServerInfoMessage: () => ({ features }),
    invokePluginRpc,
    close,
  })),
}));

import { createFactoryCommand } from "./index.js";
import {
  loadOccupyingFactories,
  matchFactory,
  parseOccupyingFactories,
  runningFactories,
  sendFactoryCommand,
} from "./shared.js";

describe("openkals factory", () => {
  beforeEach(() => {
    features.plugins = true;
    vi.clearAllMocks();
  });

  const occupying = parseOccupyingFactories({
    occupying: [
      {
        factoryId: "factory_tea",
        name: "TeaTimer",
        status: "running",
        occupiesSlot: true,
        cwd: "/Users/k/Factories/tea",
        workspaceId: "wks_tea",
      },
      {
        factoryId: "factory_paused",
        name: "Paused",
        status: "running",
        occupiesSlot: false,
        cwd: "/Users/k/Factories/paused",
        workspaceId: "wks_paused",
      },
    ],
  });

  it("reads occupying Factories from factory.settings.get", () => {
    expect(occupying.map((row) => row.factoryId)).toEqual(["factory_tea", "factory_paused"]);
    expect(occupying[0]?.occupiesSlot).toBe(true);
    expect(occupying[1]?.occupiesSlot).toBe(false);
  });

  it("matches a Factory by id, name, or folder", () => {
    expect(matchFactory(occupying, "factory_tea")?.name).toBe("TeaTimer");
    expect(matchFactory(occupying, "Paused")?.factoryId).toBe("factory_paused");
    expect(matchFactory(occupying, "tea")?.factoryId).toBe("factory_tea");
    expect(matchFactory(occupying, "missing")).toBeNull();
  });

  it("treats a running Factory with omitted occupiesSlot as occupying", () => {
    const rows = parseOccupyingFactories({
      occupying: [
        {
          factoryId: "factory_tea",
          name: "TeaTimer",
          status: "running",
          cwd: "/Users/k/Factories/tea",
        },
      ],
    });
    expect(rows[0]?.occupiesSlot).toBe(true);
    expect(runningFactories(rows).map((row) => row.factoryId)).toEqual(["factory_tea"]);
  });

  it("keeps paused-running Factories off the running list", () => {
    expect(runningFactories(occupying).map((row) => row.factoryId)).toEqual(["factory_tea"]);
  });

  it("lists ls, running, stop, and recover on help, and prints that help with no subcommand", async () => {
    const factory = createFactoryCommand();
    expect(factory.commands.map((command) => command.name())).toEqual([
      "ls",
      "list",
      "running",
      "stop",
      "pause",
      "resume",
      "recover",
      "start",
    ]);
    const help = factory.helpInformation();
    expect(help).toContain("ls");
    expect(help).toContain("running");
    expect(help).toContain("stop");
    expect(help).toContain("recover");
    expect(help).toContain("start");
    expect(factory.commands.find((command) => command.name() === "start")?.description()).toMatch(
      /same as recover/i,
    );

    factory.exitOverride();
    let written = "";
    factory.configureOutput({
      writeOut: (chunk) => {
        written += chunk;
      },
      writeErr: (chunk) => {
        written += chunk;
      },
    });
    await expect(factory.parseAsync([], { from: "user" })).rejects.toMatchObject({
      code: "commander.help",
    });
    expect(written).toContain("stop");
    expect(written).toContain("recover");
  });

  it("lists live Factories from factory.settings.get", async () => {
    invokePluginRpc.mockResolvedValueOnce({
      occupying: [
        {
          factoryId: "factory_tea",
          name: "TeaTimer",
          status: "running",
          occupiesSlot: true,
          cwd: "/Users/k/Factories/tea",
          workspaceId: "wks_tea",
        },
      ],
    });
    await expect(loadOccupyingFactories()).resolves.toEqual([
      {
        factoryId: "factory_tea",
        name: "TeaTimer",
        status: "running",
        occupiesSlot: true,
        cwd: "/Users/k/Factories/tea",
        workspaceId: "wks_tea",
      },
    ]);
    expect(invokePluginRpc).toHaveBeenCalledWith("software-factory", "factory.settings.get", {});
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ls prints occupying Factories from factory.settings.get", async () => {
    invokePluginRpc.mockResolvedValueOnce({
      occupying: [
        {
          factoryId: "factory_tea",
          name: "TeaTimer",
          status: "running",
          occupiesSlot: true,
          cwd: "/Users/k/Factories/tea",
          workspaceId: "wks_tea",
        },
      ],
    });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["ls", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenCalledWith("software-factory", "factory.settings.get", {});
    expect(write.mock.calls.map((call) => String(call[0])).join("")).toContain("factory_tea");
    write.mockRestore();
  });

  it("list prints occupying Factories from factory.settings.get", async () => {
    invokePluginRpc.mockResolvedValueOnce({
      occupying: [
        {
          factoryId: "factory_tea",
          name: "TeaTimer",
          status: "running",
          occupiesSlot: true,
          cwd: "/Users/k/Factories/tea",
          workspaceId: "wks_tea",
        },
      ],
    });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["list", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenCalledWith("software-factory", "factory.settings.get", {});
    expect(write.mock.calls.map((call) => String(call[0])).join("")).toContain("factory_tea");
    write.mockRestore();
  });

  it("running prints only Factories occupying a parallel slot", async () => {
    invokePluginRpc.mockResolvedValueOnce({
      occupying: [
        {
          factoryId: "factory_tea",
          name: "TeaTimer",
          status: "running",
          occupiesSlot: true,
          cwd: "/Users/k/Factories/tea",
          workspaceId: "wks_tea",
        },
        {
          factoryId: "factory_paused",
          name: "PausedCart",
          status: "running",
          occupiesSlot: false,
          cwd: "/Users/k/Factories/cart",
          workspaceId: "wks_cart",
        },
      ],
    });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["running", "--json"], { from: "user" });
    const printed = write.mock.calls.map((call) => String(call[0])).join("");
    expect(printed).toContain("factory_tea");
    expect(printed).not.toContain("factory_paused");
    write.mockRestore();
  });

  it("stops a Factory by sending archive at the snapshot revision", async () => {
    const factory = occupying[0];
    if (!factory) {
      throw new Error("expected TeaTimer occupying row");
    }
    invokePluginRpc
      .mockResolvedValueOnce({ snapshot: { revision: 7 } })
      .mockResolvedValueOnce({ ok: true });
    await sendFactoryCommand({ factory, kind: "archive" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(1, "software-factory", "factory.snapshot", {
      cwd: factory.cwd,
      workspaceId: "wks_tea",
      factoryId: "factory_tea",
    });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      2,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        cwd: factory.cwd,
        factoryId: "factory_tea",
        command: expect.objectContaining({
          expectedRevision: 7,
          kind: "archive",
        }),
      }),
    );
  });

  it("pauses and resumes a Factory through factory.command", async () => {
    const factory = occupying[0];
    if (!factory) {
      throw new Error("expected TeaTimer occupying row");
    }
    invokePluginRpc
      .mockResolvedValueOnce({ snapshot: { revision: 3 } })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ snapshot: { revision: 4 } })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ snapshot: { revision: 5 } })
      .mockResolvedValueOnce({ ok: true });
    await sendFactoryCommand({ factory, kind: "pause" });
    await sendFactoryCommand({ factory, kind: "resume" });
    await sendFactoryCommand({ factory, kind: "recover" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      2,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "pause", expectedRevision: 3 }),
      }),
    );
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      4,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "resume", expectedRevision: 4 }),
      }),
    );
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      6,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "recover", expectedRevision: 5 }),
      }),
    );
  });

  it("start sends recover at the snapshot revision", async () => {
    invokePluginRpc
      .mockResolvedValueOnce({
        occupying: [
          {
            factoryId: "factory_tea",
            name: "TeaTimer",
            status: "running",
            occupiesSlot: true,
            cwd: "/Users/k/Factories/tea",
            workspaceId: "wks_tea",
          },
        ],
      })
      .mockResolvedValueOnce({ snapshot: { revision: 9 } })
      .mockResolvedValueOnce({ ok: true });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["start", "TeaTimer", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      3,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "recover", expectedRevision: 9 }),
      }),
    );
    write.mockRestore();
  });

  it("pause sends pause at the snapshot revision", async () => {
    invokePluginRpc
      .mockResolvedValueOnce({
        occupying: [
          {
            factoryId: "factory_tea",
            name: "TeaTimer",
            status: "running",
            occupiesSlot: true,
            cwd: "/Users/k/Factories/tea",
            workspaceId: "wks_tea",
          },
        ],
      })
      .mockResolvedValueOnce({ snapshot: { revision: 4 } })
      .mockResolvedValueOnce({ ok: true });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["pause", "TeaTimer", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      3,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "pause", expectedRevision: 4 }),
      }),
    );
    write.mockRestore();
  });

  it("stop sends archive at the snapshot revision", async () => {
    invokePluginRpc
      .mockResolvedValueOnce({
        occupying: [
          {
            factoryId: "factory_tea",
            name: "TeaTimer",
            status: "running",
            occupiesSlot: true,
            cwd: "/Users/k/Factories/tea",
            workspaceId: "wks_tea",
          },
        ],
      })
      .mockResolvedValueOnce({ snapshot: { revision: 7 } })
      .mockResolvedValueOnce({ ok: true });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["stop", "TeaTimer", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      3,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "archive", expectedRevision: 7 }),
      }),
    );
    write.mockRestore();
  });

  it("resume sends resume at the snapshot revision", async () => {
    invokePluginRpc
      .mockResolvedValueOnce({
        occupying: [
          {
            factoryId: "factory_tea",
            name: "TeaTimer",
            status: "running",
            occupiesSlot: true,
            cwd: "/Users/k/Factories/tea",
            workspaceId: "wks_tea",
          },
        ],
      })
      .mockResolvedValueOnce({ snapshot: { revision: 6 } })
      .mockResolvedValueOnce({ ok: true });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const factory = createFactoryCommand();
    factory.exitOverride();
    await factory.parseAsync(["resume", "TeaTimer", "--json"], { from: "user" });
    expect(invokePluginRpc).toHaveBeenNthCalledWith(
      3,
      "software-factory",
      "factory.command",
      expect.objectContaining({
        command: expect.objectContaining({ kind: "resume", expectedRevision: 6 }),
      }),
    );
    write.mockRestore();
  });

  it("fails stop when the snapshot RPC disconnects", async () => {
    const factory = occupying[0];
    if (!factory) {
      throw new Error("expected TeaTimer occupying row");
    }
    invokePluginRpc.mockRejectedValueOnce(new Error("WebSocket is not open"));
    await expect(sendFactoryCommand({ factory, kind: "archive" })).rejects.toThrow(
      /WebSocket is not open/,
    );
  });

  it("requires plugin support before listing Factories", async () => {
    features.plugins = false;
    await expect(loadOccupyingFactories()).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to invoke plugin RPCs.",
    });
    expect(invokePluginRpc).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
