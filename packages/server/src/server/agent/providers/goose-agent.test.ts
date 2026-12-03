import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import type { ClientSideConnection, SessionConfigOption } from "@agentclientprotocol/sdk";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  approveFileWorkInsideFolder,
  GooseAgentClient,
  prepareGooseLaunchEnv,
  prepareGooseSession,
} from "./goose-agent.js";
import { ACPAgentSession, DEFAULT_ACP_CAPABILITIES } from "./acp-agent.js";

const temporaryRoots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function context() {
  const extMethod = vi.fn(async () => ({}));
  const connection = { extMethod } as unknown as ClientSideConnection;
  const configOptions: SessionConfigOption[] = [
    {
      id: "provider",
      name: "Provider",
      type: "select",
      currentValue: "zai_coding_plan",
      options: [{ value: "zai_coding_plan", name: "Z.ai" }],
    },
    {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: "glm-5.3",
      options: [{ value: "glm-5.3", name: "GLM 5.3" }],
    },
  ];
  return {
    extMethod,
    value: {
      connection,
      configOptions,
      sessionId: "session-1",
      config: {
        provider: "factory-goose",
        cwd: "/tmp",
        model: "zai_coding_plan/glm-5.3",
        systemPrompt: "Factory instruction",
        daemonAppendSystemPrompt: "Daemon instruction",
      },
      currentMode: "approve",
      currentModel: "glm-5.3",
    },
  };
}

describe("Goose Factory admission", () => {
  test("sends Factory and daemon instructions through the native system prompt extension", async () => {
    const { extMethod, value } = context();
    await prepareGooseSession(value);
    expect(extMethod).toHaveBeenCalledWith("_goose/unstable/session/system-prompt/set", {
      sessionId: "session-1",
      mode: "append",
      key: "openfactory",
      text: "Factory instruction\n\nDaemon instruction",
    });
  });

  test("fails closed if the native mode, provider or model changed", async () => {
    for (const change of [
      { currentMode: "smart_approve" },
      { currentModel: "different" },
      { configOptions: [] },
      {
        config: {
          provider: "factory-goose",
          cwd: "/tmp",
          model: "zai_coding_plan/glm-5.3",
          featureValues: { auto_accept: true },
        },
      },
    ]) {
      const { value } = context();
      await expect(prepareGooseSession({ ...value, ...change })).rejects.toThrow();
    }
  });

  test("rejects a model that Goose reports but does not advertise", async () => {
    const { value } = context();
    const model = value.configOptions.find((option) => option.id === "model")!;
    if (model.type !== "select") throw new Error("invalid test option");
    model.options = [];
    await expect(prepareGooseSession(value)).rejects.toThrow(/changed since discovery/);
  });

  test("does not enable ACP auto-accept for unattended creates", () => {
    const client = new GooseAgentClient(createTestLogger());
    const resolved = client.resolveCreateConfig({
      provider: "factory-goose",
      requestedMode: "approve",
      featureValues: undefined,
      parent: null,
      unattended: true,
      availableModes: [{ id: "approve", label: "Approve" }],
    });
    expect(resolved.featureValues?.auto_accept).toBe(false);
  });

  test("isolates the provider profile and does not copy user extensions", async () => {
    const root = mkdtempSync(join(tmpdir(), "goose-profile-test-"));
    temporaryRoots.push(root);
    vi.stubEnv("XDG_CONFIG_HOME", join(root, "source"));
    vi.stubEnv("OPENKALS_HOME", join(root, "app"));
    mkdirSync(join(root, "source", "goose"), { recursive: true });
    writeFileSync(
      join(root, "source", "goose", "config.yaml"),
      JSON.stringify({
        active_provider: "zai_coding_plan",
        providers: {
          zai_coding_plan: {
            enabled: true,
            configured: true,
            model: "glm-5.3",
          },
        },
        extensions: {
          user_extension: { enabled: true, command: "must-not-run" },
        },
      }),
    );
    const prepared = await prepareGooseLaunchEnv(undefined, {
      GOOSE_ADDITIONAL_CONFIG_FILES: "/tmp/unsafe-goose-config.yaml",
    });
    const privateConfig = JSON.parse(
      readFileSync(join(prepared.env.XDG_CONFIG_HOME!, "goose", "config.yaml"), "utf8"),
    );
    expect(privateConfig.extensions).toEqual({});
    expect(JSON.stringify(privateConfig)).not.toContain("must-not-run");
    expect(prepared.env.GOOSE_PROVIDER).toBe("zai_coding_plan");
    expect(Object.hasOwn(prepared.env, "GOOSE_ADDITIONAL_CONFIG_FILES")).toBe(true);
    expect(prepared.env.GOOSE_ADDITIONAL_CONFIG_FILES).toBeUndefined();
    prepared.cleanup();
  });

  test("fails closed on custom provider settings rather than copying credentials", async () => {
    const root = mkdtempSync(join(tmpdir(), "goose-profile-test-"));
    temporaryRoots.push(root);
    vi.stubEnv("XDG_CONFIG_HOME", join(root, "source"));
    vi.stubEnv("OPENKALS_HOME", join(root, "app"));
    mkdirSync(join(root, "source", "goose"), { recursive: true });
    writeFileSync(
      join(root, "source", "goose", "config.yaml"),
      JSON.stringify({
        active_provider: "zai_coding_plan",
        providers: {
          zai_coding_plan: {
            enabled: true,
            configured: true,
            model: "glm-5.3",
            endpoint: "https://example.invalid",
          },
        },
      }),
    );
    await expect(prepareGooseLaunchEnv()).rejects.toThrow(/not supported safely/);
  });

  test("carries the verified OpenFactory custom provider key-free into the private profile", async () => {
    const root = mkdtempSync(join(tmpdir(), "goose-profile-test-"));
    temporaryRoots.push(root);
    vi.stubEnv("XDG_CONFIG_HOME", join(root, "source"));
    vi.stubEnv("OPENKALS_HOME", join(root, "app"));
    mkdirSync(join(root, "source", "goose", "custom_providers"), { recursive: true });
    writeFileSync(
      join(root, "source", "goose", "config.yaml"),
      JSON.stringify({
        active_provider: "openfactory",
        providers: {
          openfactory: { enabled: true, configured: true, model: "dedicated/openfactory" },
        },
      }),
    );
    writeFileSync(
      join(root, "source", "goose", "custom_providers", "openfactory.json"),
      JSON.stringify({
        name: "openfactory",
        display_name: "OpenFactory",
        api_key_env: "OPENFACTORY_API_KEY=sk-test-secret-value",
        base_url: "https://api.tokenfactory.omniva.com/v1/chat/completions",
        models: [{ name: "dedicated/openfactory", context_limit: 1048576, max_tokens: 128000 }],
      }),
    );
    const prepared = await prepareGooseLaunchEnv();
    expect(prepared.env.GOOSE_PROVIDER).toBe("openfactory");
    expect(prepared.env.GOOSE_MODEL).toBe("dedicated/openfactory");
    const privateConfig = JSON.parse(
      readFileSync(join(prepared.env.XDG_CONFIG_HOME!, "goose", "config.yaml"), "utf8"),
    );
    expect(privateConfig.providers.openfactory.model).toBe("dedicated/openfactory");
    const privateProvider = JSON.parse(
      readFileSync(
        join(prepared.env.XDG_CONFIG_HOME!, "goose", "custom_providers", "openfactory.json"),
        "utf8",
      ),
    );
    expect(privateProvider.api_key_env).toBe("OPENFACTORY_API_KEY");
    expect(JSON.stringify(privateProvider)).not.toContain("sk-test-secret-value");
    prepared.cleanup();
  });

  test("fails closed when a Goose custom provider definition carries a plain key", async () => {
    const root = mkdtempSync(join(tmpdir(), "goose-profile-test-"));
    temporaryRoots.push(root);
    vi.stubEnv("XDG_CONFIG_HOME", join(root, "source"));
    vi.stubEnv("OPENKALS_HOME", join(root, "app"));
    mkdirSync(join(root, "source", "goose", "custom_providers"), { recursive: true });
    writeFileSync(
      join(root, "source", "goose", "config.yaml"),
      JSON.stringify({
        active_provider: "openfactory",
        providers: {
          openfactory: { enabled: true, configured: true, model: "dedicated/openfactory" },
        },
      }),
    );
    writeFileSync(
      join(root, "source", "goose", "custom_providers", "openfactory.json"),
      JSON.stringify({ name: "openfactory", api_key: "sk-test-secret-value" }),
    );
    await expect(prepareGooseLaunchEnv()).rejects.toThrow(/not supported safely/);
  });

  test("does not allow overlapping turns while native session verification is pending", async () => {
    let release!: () => void;
    const verification = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = new ACPAgentSession(
      { provider: "factory-goose", cwd: "/tmp" },
      {
        provider: "factory-goose",
        logger: createTestLogger(),
        defaultCommand: ["goose", "acp"],
        defaultModes: [],
        capabilities: DEFAULT_ACP_CAPABILITIES,
        sessionReadyHook: async () => await verification,
      },
    );
    const internals = session as unknown as {
      sessionId: string;
      connection: { prompt: () => Promise<never> };
    };
    internals.sessionId = "test";
    internals.connection = { prompt: () => new Promise<never>(() => {}) };
    const first = session.startTurn("first");
    await expect(session.startTurn("second")).rejects.toThrow(/already active/);
    release();
    await expect(first).resolves.toHaveProperty("turnId");
  });

  test("stopping during verification prevents the prompt from starting", async () => {
    let release!: () => void;
    const verification = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = new ACPAgentSession(
      { provider: "factory-goose", cwd: "/tmp" },
      {
        provider: "factory-goose",
        logger: createTestLogger(),
        defaultCommand: ["goose", "acp"],
        defaultModes: [],
        capabilities: DEFAULT_ACP_CAPABILITIES,
        sessionReadyHook: async () => await verification,
      },
    );
    const prompt = vi.fn(() => new Promise<never>(() => {}));
    const internals = session as unknown as {
      sessionId: string;
      connection: { prompt: typeof prompt };
    };
    internals.sessionId = "test";
    internals.connection = { prompt };
    const starting = session.startTurn("first");
    await session.interrupt();
    release();
    await expect(starting).rejects.toThrow(/cancelled during session verification/);
    expect(prompt).not.toHaveBeenCalled();
  });

  test("fails promptly if the native instruction extension does not respond", async () => {
    vi.useFakeTimers();
    try {
      const session = new ACPAgentSession(
        { provider: "factory-goose", cwd: "/tmp" },
        {
          provider: "factory-goose",
          logger: createTestLogger(),
          defaultCommand: ["goose", "acp"],
          defaultModes: [],
          capabilities: DEFAULT_ACP_CAPABILITIES,
          sessionReadyHook: async () => await new Promise<never>(() => {}),
        },
      );
      const prompt = vi.fn(() => new Promise<never>(() => {}));
      const internals = session as unknown as {
        sessionId: string;
        connection: { prompt: typeof prompt };
      };
      internals.sessionId = "test";
      internals.connection = { prompt };
      const result = expect(session.startTurn("first")).rejects.toThrow(/verification timed out/);
      await vi.advanceTimersByTimeAsync(10_000);
      await result;
      expect(prompt).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not allow unsafe mode or model changes for a protected Goose session", async () => {
    const session = new ACPAgentSession(
      { provider: "factory-goose", cwd: "/tmp" },
      {
        provider: "factory-goose",
        logger: createTestLogger(),
        defaultCommand: ["goose", "acp"],
        defaultModes: [],
        capabilities: DEFAULT_ACP_CAPABILITIES,
        strictModelSelection: true,
        disableAutoAccept: true,
      },
    );
    await expect(session.setMode("smart_approve")).rejects.toThrow(/cannot change its mode/);
    await expect(session.setModel("some-other-model")).rejects.toThrow(/fixed/);
  });
});

describe("scoped access answers Goose's file prompts inside the session folder", () => {
  const folder = mkdtempSync(join(tmpdir(), "goose-scope-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const request = (toolCall: Record<string, unknown>) =>
    ({
      sessionId: "s",
      options: [
        { optionId: "allow_once", name: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", name: "reject_once", kind: "reject_once" },
      ],
      toolCall: { toolCallId: "t", ...toolCall },
    }) as unknown as Parameters<typeof approveFileWorkInsideFolder>[0]["params"];

  test("lets a Checker read and search the session folder without an approval prompt", () => {
    const file = join(folder, "README.md");
    writeFileSync(file, "Evidence for the Checker");
    expect(
      approveFileWorkInsideFolder({
        params: request({ kind: "read", locations: [{ path: file }] }),
        cwd: folder,
        modeId: "approve",
      }),
    ).toBe(true);
    expect(
      approveFileWorkInsideFolder({
        params: request({ kind: "search", locations: [{ path: folder }] }),
        cwd: folder,
        modeId: "approve",
      }),
    ).toBe(true);
  });

  test("keeps read permission explicit when an inside path is a symlink outside the session", () => {
    const outside = mkdtempSync(join(tmpdir(), "goose-outside-read-"));
    temporaryRoots.push(outside);
    writeFileSync(join(outside, "private.txt"), "outside");
    const link = join(folder, "external-evidence");
    symlinkSync(outside, link);
    expect(
      approveFileWorkInsideFolder({
        params: request({ kind: "read", locations: [{ path: join(link, "private.txt") }] }),
        cwd: folder,
        modeId: "approve",
      }),
    ).toBe(false);
  });

  test("approves writing a new file inside the folder", () => {
    expect(
      approveFileWorkInsideFolder({
        params: request({
          title: "write",
          rawInput: { path: join(folder, ".openfactory/intake/brief.md"), content: "x" },
        }),
        cwd: folder,
        modeId: "approve",
      }),
    ).toBe(true);
  });

  test("asks for shell commands, paths outside, escapes and tools with no path", () => {
    for (const toolCall of [
      { kind: "execute", title: "shell", rawInput: { command: "rm -rf /" } },
      { kind: "edit", locations: [{ path: "/etc/hosts" }] },
      { kind: "edit", locations: [{ path: join(folder, "../outside.txt") }] },
      { kind: "edit" },
      { kind: "fetch", rawInput: { url: "https://example.com" } },
    ]) {
      expect(
        approveFileWorkInsideFolder({ params: request(toolCall), cwd: folder, modeId: "approve" }),
      ).toBe(false);
    }
  });

  test("does nothing outside approve mode", () => {
    expect(
      approveFileWorkInsideFolder({
        params: request({ kind: "edit", locations: [{ path: join(folder, "a.txt") }] }),
        cwd: folder,
        modeId: "chat",
      }),
    ).toBe(false);
  });
});

describe("permission option labels", () => {
  test("read as words when an agent names options after their kind", async () => {
    const { permissionOptionLabel } = await import("./acp-agent.js");
    expect(permissionOptionLabel({ name: "allow_always", kind: "allow_always" })).toBe(
      "Always allow",
    );
    expect(permissionOptionLabel({ name: "reject_once", kind: "reject_once" })).toBe("Deny");
    expect(permissionOptionLabel({ name: "Allow for this session", kind: "allow_always" })).toBe(
      "Allow for this session",
    );
  });
});
