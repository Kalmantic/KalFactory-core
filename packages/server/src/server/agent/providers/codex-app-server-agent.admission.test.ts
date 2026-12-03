import { beforeEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { CodexAppServerAgentClient } from "./codex-app-server-agent.js";
const ports = vi.hoisted(() => ({
  version: vi.fn(),
  resolve: vi.fn(),
  spawn: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("./diagnostic-utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./diagnostic-utils.js")>()),
  resolveBinaryVersion: ports.version,
}));
vi.mock("../provider-launch-config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../provider-launch-config.js")>()),
  resolveProviderLaunch: ports.resolve,
  checkProviderLaunchAvailable: vi.fn(async () => ({
    available: true,
    resolvedPath: "/fixed/codex",
  })),
}));
vi.mock("../../../utils/spawn.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/spawn.js")>()),
  spawnProcess: ports.spawn,
}));
vi.mock("../../../utils/tree-kill.js", () => ({
  terminateWithTreeKill: ports.stop,
}));
beforeEach(() => {
  vi.clearAllMocks();
  ports.stop.mockResolvedValue("terminated");
  ports.resolve.mockResolvedValue({ source: "override", command: "/fixed/codex", args: [] });
  ports.version.mockResolvedValue("codex-cli 0.155.1");
});
const config = { provider: "codex", cwd: "/fixed/owned" } as const;
test("abort while first probe pending refuses next probe and appserver", async () => {
  const abort = new AbortController();
  let resolve!: (s: string) => void;
  ports.version.mockImplementationOnce(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
  );
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    diagnosticAdmission: abort.signal,
  });
  const pending = client.createSession(config).catch((e) => e);
  await vi.waitFor(() => expect(ports.version).toHaveBeenCalledTimes(1));
  abort.abort();
  resolve("codex-cli 0.155.1");
  expect(await pending).toBe(abort.signal.reason);
  expect(ports.version).toHaveBeenCalledTimes(1);
  expect(ports.spawn).not.toHaveBeenCalled();
});
test("abort after final launch resolution refuses appserver; cached probes never bypass admission", async () => {
  const abort = new AbortController();
  let resolve!: (v: unknown) => void;
  ports.resolve
    .mockResolvedValueOnce({ source: "override", command: "/fixed/codex", args: [] })
    .mockResolvedValueOnce({ source: "override", command: "/fixed/codex", args: [] })
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    diagnosticAdmission: abort.signal,
  });
  const pending = client.createSession(config).catch((e) => e);
  await vi.waitFor(() => expect(ports.resolve).toHaveBeenCalledTimes(3));
  abort.abort();
  resolve({ source: "override", command: "/fixed/codex", args: [] });
  expect(await pending).toBe(abort.signal.reason);
  expect(ports.spawn).not.toHaveBeenCalled();
  await expect(client.createSession(config)).rejects.toBe(abort.signal.reason);
  expect(ports.version).toHaveBeenCalledTimes(2);
  expect(ports.resolve).toHaveBeenCalledTimes(3);
});
test("actual session constructor threads observation port into real transport", async () => {
  const app = createFakeCodexAppServer();
  ports.spawn.mockReturnValue(app.child);
  const events: import("./codex/app-server-transport.js").CodexTransportObservation[] = [];
  const captureReceipt = vi.fn();
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    transportObservation: { observe: (e) => events.push(e), captureReceipt },
  });
  const session = await client.createSession(config);
  expect(captureReceipt).toHaveBeenCalledTimes(1);
  expect(
    events.some((e) => e.type === "response_matched" && e.request.method === "initialize"),
  ).toBe(true);
  await session.close();
  app.child.stdout.end();
  app.child.stderr.end();
  app.child.stdin.end();
});

for (const stage of ["initialize", "config/read"] as const) {
  test(`abort during pending ${stage} joins first normal disposal and stops bootstrap`, async () => {
    const abort = new AbortController();
    const app = createFakeCodexAppServer({ [stage]: () => new Promise(() => {}) });
    ports.spawn.mockReturnValue(app.child);
    let finishDispose!: (value: string) => void;
    ports.stop.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finishDispose = resolve;
        }),
    );
    const remove = vi.spyOn(abort.signal, "removeEventListener");
    const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
      diagnosticAdmission: abort.signal,
    });
    let settled = false;
    const pending = client.createSession(config).then(
      (value) => {
        settled = true;
        return value;
      },
      (error) => {
        settled = true;
        return error;
      },
    );
    await app.waitForRequest(stage);
    const before = app.requests().length;
    abort.abort();
    await vi.waitFor(() => expect(ports.stop).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(app.requests()).toHaveLength(before);
    finishDispose("exited");
    expect(await pending).toBe(abort.signal.reason);
    expect(ports.stop).toHaveBeenCalledTimes(1);
    expect(app.requests()).toHaveLength(before);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    app.child.stdout.end();
    app.child.stderr.end();
    app.child.stdin.end();
  });
}
