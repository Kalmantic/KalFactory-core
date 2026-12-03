import { describe, expect, it, vi } from "vitest";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { createDirectProviderRuntime } from "./direct-provider-runtime.js";
import type { ProviderDefinition } from "./provider-registry.js";

function fakeSession() {
  let listener: ((event: AgentStreamEvent) => void) | null = null;
  const session = {
    subscribe: vi.fn((callback: (event: AgentStreamEvent) => void) => {
      listener = callback;
      return () => {
        listener = null;
      };
    }),
    run: vi.fn(async () => {
      listener?.({
        type: "permission_requested",
        provider: "claude",
        request: { id: "perm_1" } as never,
      });
      return { sessionId: "s1", finalText: '{"action":"none"}', timeline: [] };
    }),
    respondToPermission: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return session;
}

function fakeProvider(input: {
  label: string;
  enabled?: boolean;
  available?: boolean;
  catalog?: () => Promise<unknown>;
  session?: ReturnType<typeof fakeSession>;
}) {
  const client = {
    isAvailable: vi.fn(async () => input.available ?? true),
    createSession: vi.fn(async () => input.session as unknown as AgentSession),
    shutdown: vi.fn(async () => {}),
  };
  const definition = {
    label: input.label,
    enabled: input.enabled ?? true,
    createClient: () => client as unknown as AgentClient,
    fetchCatalog: vi.fn(
      input.catalog ??
        (async () => ({
          models: [{ id: "small", isDefault: true }],
          modes: [{ id: "plan", label: "Plan" }],
          authStatus: "authenticated",
        })),
    ),
  } as unknown as ProviderDefinition;
  return { client, definition };
}

describe("direct provider runtime", () => {
  it("checks every provider in the host's order through its own client", async () => {
    const first = fakeProvider({ label: "First" });
    const off = fakeProvider({ label: "Off", enabled: false });
    const missing = fakeProvider({ label: "Missing", available: false });
    const broken = fakeProvider({
      label: "Broken",
      catalog: async () => {
        throw new Error("not signed in");
      },
    });
    const runtime = createDirectProviderRuntime({
      openkalsHome: "/unused",
      registry: () => ({
        first: first.definition,
        off: off.definition,
        missing: missing.definition,
        broken: broken.definition,
      }),
    });

    const survey = await runtime.survey();

    expect(survey.map((entry) => entry.provider)).toEqual(["first", "off", "missing", "broken"]);
    expect(survey[0]).toMatchObject({
      installed: true,
      auth: "authenticated",
      models: [{ id: "small", isDefault: true }],
      modes: [{ id: "plan", label: "Plan" }],
      error: null,
    });
    expect(survey[1]).toMatchObject({ enabled: false, installed: false });
    expect(survey[2]).toMatchObject({ installed: false, error: null });
    expect(survey[3]).toMatchObject({ installed: true, error: "not signed in" });
    expect(missing.definition.fetchCatalog).not.toHaveBeenCalled();
    expect(first.client.shutdown).toHaveBeenCalled();
  });

  it("opens a read-only session that refuses every tool and ends with its client", async () => {
    const session = fakeSession();
    const provider = fakeProvider({ label: "First", session });
    const runtime = createDirectProviderRuntime({
      openkalsHome: "/unused",
      registry: () => ({ first: provider.definition }),
    });

    const opened = await runtime.open({
      provider: "first",
      cwd: "/p/a",
      model: "small",
      modeId: "plan",
      title: "Healer · greeting",
    });
    const answer = await opened.ask("Look at the run", { outputSchema: { type: "object" } });
    await opened.close();

    expect(provider.client.createSession).toHaveBeenCalledWith(
      {
        provider: "first",
        cwd: "/p/a",
        model: "small",
        modeId: "plan",
        title: "Healer · greeting",
        internal: true,
      },
      undefined,
      { persistSession: false },
    );
    expect(session.run).toHaveBeenCalledWith("Look at the run", {
      outputSchema: { type: "object" },
    });
    expect(session.respondToPermission).toHaveBeenCalledWith(
      "perm_1",
      expect.objectContaining({ behavior: "deny" }),
    );
    expect(answer).toEqual({ text: '{"action":"none"}', problem: null });
    expect(session.close).toHaveBeenCalled();
    expect(provider.client.shutdown).toHaveBeenCalled();
  });

  it("keeps checking the other providers when one cannot even start its client", async () => {
    const first = fakeProvider({ label: "First" });
    const broken = {
      label: "Broken",
      enabled: true,
      createClient: () => {
        throw new Error("bad binary path");
      },
      fetchCatalog: vi.fn(),
    } as unknown as ProviderDefinition;
    const runtime = createDirectProviderRuntime({
      openkalsHome: "/unused",
      registry: () => ({ broken, first: first.definition }),
    });
    const survey = await runtime.survey();
    expect(survey[0]).toMatchObject({
      provider: "broken",
      installed: false,
      error: "bad binary path",
    });
    expect(survey[1]).toMatchObject({ provider: "first", installed: true });
    expect(first.client.shutdown).toHaveBeenCalled();
  });

  it("gives up on a session that ends slowly instead of holding Medic", async () => {
    vi.useFakeTimers();
    try {
      const session = fakeSession();
      session.close.mockImplementation(() => new Promise(() => {}));
      const provider = fakeProvider({ label: "First", session });
      const runtime = createDirectProviderRuntime({
        openkalsHome: "/unused",
        registry: () => ({ first: provider.definition }),
      });
      const opened = await runtime.open({
        provider: "first",
        cwd: "/p",
        model: "small",
        modeId: "plan",
        title: "t",
      });
      const closing = opened.close();
      await vi.advanceTimersByTimeAsync(10_000);
      await closing;
      expect(provider.client.shutdown).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a provider the host config does not enable", async () => {
    const off = fakeProvider({ label: "Off", enabled: false });
    const runtime = createDirectProviderRuntime({
      openkalsHome: "/unused",
      registry: () => ({ off: off.definition }),
    });
    await expect(
      runtime.open({ provider: "off", cwd: "/p", model: "m", modeId: "plan", title: "t" }),
    ).rejects.toThrow("not configured");
  });
});
