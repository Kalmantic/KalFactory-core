import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import net from "node:net";
import path from "node:path";
import { createOpencodeClient, type PermissionRequest } from "@opencode-ai/sdk/v2/client";
import pino from "pino";
import { expect, test } from "vitest";
import { findExecutable } from "../../../executable-resolution/executable-resolution.js";
import { buildOpenCodePermissionRules } from "./opencode/options.js";
import {
  OpenCodeServerManager,
  type OpenCodeServerAcquisition,
} from "./opencode/server-manager.js";

const MODEL = { providerID: "opencode-go", modelID: "glm-5.3" } as const;
const OBSERVE_MS = 90_000;
const PROMPT =
  "Run only the harmless `pwd` command using the bash tool. Do not edit files or run other commands.";

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /secret|token|password|credential|authorization|cookie|api.?key/i.test(key)
          ? "[redacted]"
          : redact(item),
      ]),
    );
  }
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g, "[redacted]")
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
      .replace(/\b([A-Za-z_][\w.-]*)=(?:"[^"]*"|'[^']*'|[^\s&]+)/g, "$1=[redacted]");
  }
  return value;
}

function failureCategory(
  message: string,
): "auth_or_access" | "quota_or_credit" | "timeout" | "other" {
  if (/quota|balance|credit|insufficient/i.test(message)) return "quota_or_credit";
  if (/auth|unauthoriz|forbidden|403|disabled|access denied/i.test(message))
    return "auth_or_access";
  if (/timeout|timed out|abort/i.test(message)) return "timeout";
  return "other";
}

function describeFailure(value: unknown): {
  name: string;
  code?: string;
  status?: number;
  category?: "auth_or_access" | "quota_or_credit" | "timeout" | "other";
} {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const data =
    record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : {};
  const rawName = value instanceof Error ? value.name : record.name;
  const rawCode = record.code ?? data.code;
  const rawStatus = record.status ?? record.statusCode ?? data.status;
  const rawMessage = value instanceof Error ? value.message : (record.message ?? data.message);
  const message = typeof rawMessage === "string" ? rawMessage : "";
  return {
    name:
      typeof rawName === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(rawName)
        ? rawName
        : "Unknown",
    ...(typeof rawCode === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(rawCode)
      ? { code: rawCode }
      : {}),
    ...(typeof rawStatus === "number" && rawStatus >= 100 && rawStatus <= 599
      ? { status: rawStatus }
      : {}),
    category: failureCategory(message),
  };
}

function isBashPwdRequest(request: PermissionRequest): boolean {
  const command = request.metadata.command;
  return (
    request.permission === "bash" &&
    ((typeof command === "string" && command.trim() === "pwd") ||
      request.patterns.some((pattern) => pattern.trim() === "pwd"))
  );
}

async function sha256(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function allocateHighPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string" || address.port < 10_000) {
    throw new Error("Could not reserve a high isolated OpenCode port");
  }
  return address.port;
}

function waitForOutcome<T>(promise: Promise<T>, ms: number, timeoutValue: T): Promise<T> {
  let timeout!: ReturnType<typeof setTimeout>;
  const timed = new Promise<T>((resolve) => {
    timeout = setTimeout(() => resolve(timeoutValue), ms);
  });
  return Promise.race([promise, timed]).finally(() => clearTimeout(timeout));
}

async function hasPortListener(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
}

// One disposable process owns the whole public prompt, first-ask rejection, and cleanup receipt.
// Opt in explicitly: OPENKALS_REAL_OPENCODE_PERMISSION_PROBE=1 npx vitest run src/server/agent/providers/opencode-permission-readiness.real.e2e.test.ts --maxWorkers=1 --bail=1
test.skipIf(process.env.OPENKALS_REAL_OPENCODE_PERMISSION_PROBE !== "1")(
  "OpenCode Go asks before a harmless pwd under a session wildcard rule",
  // eslint-disable-next-line complexity
  async () => {
    const defaultArtifactBase = path.join(homedir(), "OpenkTest");
    await mkdir(defaultArtifactBase, { recursive: true });
    const artifactRoot =
      process.env.OPENKALS_PERMISSION_PROBE_ARTIFACT_ROOT?.trim() ??
      (await mkdtemp(path.join(defaultArtifactBase, "opencode-permission-readiness-")));
    await mkdir(artifactRoot, { recursive: true });
    const tempRoot = await mkdtemp(path.join(tmpdir(), "openkals-opencode-permission-"));
    const cwd = path.join(tempRoot, "workspace");
    const home = path.join(tempRoot, "home");
    const xdgData = path.join(home, ".local", "share");
    const xdgConfig = path.join(home, ".config");
    const xdgCache = path.join(home, ".cache");
    const xdgState = path.join(home, ".local", "state");
    const openkalsHome = path.join(home, ".openkals");
    const sourceRoot = path.resolve(__dirname, "../../../../../..");
    const sdkRoot = path.resolve(__dirname, "../../../../node_modules/@opencode-ai/sdk");
    const rules = buildOpenCodePermissionRules({ permission: "ask" }, undefined);
    const audit = {
      classification: "INCONCLUSIVE" as "INCONCLUSIVE" | "BLOCKED" | "PERMISSION_OBSERVED",
      completed: false,
      startedAt: new Date().toISOString(),
      finishedAt: null as string | null,
      artifactRoot,
      disposedHome: false,
      serverPort: null as number | null,
      serverReleased: false,
      serverPortClosed: null as boolean | null,
      opencodeBinary: null as string | null,
      opencodeVersion: null as string | null,
      sdkVersion: null as string | null,
      model: MODEL,
      prompt: PROMPT,
      source: {
        hostRevision: null as string | null,
        testSha256: null as string | null,
        rulesSha256: null as string | null,
        sdkPromptSerializerSha256: null as string | null,
      },
      authCopied: false,
      derivedRules: redact(rules),
      outgoingSessionCreateRules: null as unknown,
      createResponseRules: null as unknown,
      sessionGetRules: null as unknown,
      outgoingPromptPermission: null as unknown,
      promptAsyncAcceptError: null as unknown,
      sessionID: null as string | null,
      eventTypes: [] as string[],
      permissionAsked: null as unknown,
      targetBashPwd: false,
      publicPending: null as unknown,
      pendingContainsFirst: false,
      rejectResult: null as unknown,
      terminalError: null as unknown,
      firstPermissionRejected: false,
      cleanupErrors: [] as Array<{ stage: string; detail: ReturnType<typeof describeFailure> }>,
      failure: null as unknown,
      contractNote:
        "Target public OpenCode readiness only. Before the adapter fix, the host passed permission to promptAsync, but SDK 1.14.46 omitted that field from serialization; this probe sets the wildcard on session.create.",
    };
    let acquisition: OpenCodeServerAcquisition | null = null;
    let unsubscribe: (() => void) | null = null;
    let sessionID: string | null = null;
    let firstAsked: PermissionRequest | null = null;
    let client: ReturnType<typeof createOpencodeClient> | null = null;
    let failure: unknown = null;
    let manager: OpenCodeServerManager | null = null;

    try {
      await Promise.all(
        [cwd, xdgData, xdgConfig, xdgCache, xdgState, openkalsHome].map((dir) =>
          mkdir(dir, { recursive: true, mode: 0o700 }),
        ),
      );
      const sdkPackage = JSON.parse(await readFile(path.join(sdkRoot, "package.json"), "utf8")) as {
        version: string;
      };
      const opencodeBinary = await findExecutable("opencode");
      if (!opencodeBinary) throw new Error("OpenCode binary is unavailable for readiness probe");
      audit.opencodeBinary = opencodeBinary;
      audit.opencodeVersion = execFileSync(opencodeBinary, ["--version"], {
        encoding: "utf8",
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      }).trim();
      audit.sdkVersion = sdkPackage.version;
      audit.source.hostRevision = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: sourceRoot,
        encoding: "utf8",
      }).trim();
      audit.source.testSha256 = await sha256(__filename);
      audit.source.rulesSha256 = await sha256(path.join(__dirname, "opencode", "options.ts"));
      audit.source.sdkPromptSerializerSha256 = await sha256(
        path.join(sdkRoot, "dist/v2/gen/sdk.gen.js"),
      );
      manager = new OpenCodeServerManager({
        logger: pino({ level: "silent" }),
        baseEnv: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: xdgData,
          XDG_CONFIG_HOME: xdgConfig,
          XDG_CACHE_HOME: xdgCache,
          XDG_STATE_HOME: xdgState,
          OPENKALS_HOME: openkalsHome,
          OPENCODE_DISABLE_AUTOUPDATE: "true",
        },
        resolveHomeDir: () => home,
        portAllocator: async () => {
          const port = await allocateHighPort();
          audit.serverPort = port;
          return port;
        },
        resolveCommandPrefix: async () => ({ command: opencodeBinary, args: [] }),
      });
      expect(rules).toEqual([{ permission: "*", pattern: "*", action: "ask" }]);
      const sourceAuth = path.join(
        process.env.XDG_DATA_HOME?.trim() || path.join(homedir(), ".local", "share"),
        "opencode",
        "auth.json",
      );
      try {
        const authDir = path.join(xdgData, "opencode");
        await mkdir(authDir, { recursive: true, mode: 0o700 });
        const authCopy = path.join(authDir, "auth.json");
        await copyFile(sourceAuth, authCopy);
        await chmod(authCopy, 0o600);
        audit.authCopied = true;
      } catch {
        // Continue to the public boundary; missing auth is recorded as BLOCKED below.
      }

      const providerDeadline = Date.now() + OBSERVE_MS;
      const remainingMs = () => Math.max(1, providerDeadline - Date.now());
      const requestSignal = () => AbortSignal.timeout(Math.min(remainingMs(), 15_000));
      acquisition = await manager.acquireDedicated({});
      audit.serverPort = acquisition.server.port;
      expect(audit.serverPort).not.toBe(6767);
      const captureFetch: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        const pathname = new URL(request.url).pathname;
        if (
          request.method === "POST" &&
          (pathname === "/session" || pathname.endsWith("/prompt_async"))
        ) {
          const body = (await request.clone().json()) as Record<string, unknown>;
          if (pathname === "/session") audit.outgoingSessionCreateRules = redact(body.permission);
          if (pathname.endsWith("/prompt_async"))
            audit.outgoingPromptPermission = redact(body.permission);
        }
        return fetch(request);
      };
      client = createOpencodeClient({
        baseUrl: acquisition.server.url,
        directory: cwd,
        fetch: captureFetch,
      });

      let resolveOutcome!: (value: "asked" | "error" | "idle" | "timeout") => void;
      const outcome = new Promise<"asked" | "error" | "idle" | "timeout">((resolve) => {
        resolveOutcome = resolve;
      });
      unsubscribe = acquisition.events.subscribe((input) => {
        if (!("payload" in input)) return;
        const event = input.payload;
        const eventSessionID =
          "properties" in event &&
          event.properties &&
          typeof event.properties === "object" &&
          "sessionID" in event.properties
            ? event.properties.sessionID
            : null;
        if (eventSessionID !== sessionID) return;
        if (audit.eventTypes.length < 100) audit.eventTypes.push(event.type);
        if (event.type === "permission.asked" && !audit.permissionAsked) {
          firstAsked = event.properties;
          audit.permissionAsked = redact(event.properties);
          audit.targetBashPwd = isBashPwdRequest(event.properties);
          resolveOutcome("asked");
        } else if (event.type === "session.error") {
          audit.terminalError = describeFailure(event.properties.error);
          resolveOutcome("error");
        } else if (event.type === "session.idle") {
          resolveOutcome("idle");
        }
      });
      const eventReady = await waitForOutcome(
        acquisition.events.ready().then(() => "ready" as const),
        Math.min(remainingMs(), 10_000),
        "timeout" as const,
      );
      if (eventReady !== "ready") throw new Error("OpenCode global event stream was not ready");
      const created = await client.session.create(
        {
          directory: cwd,
          agent: "build",
          model: { id: MODEL.modelID, providerID: MODEL.providerID },
          permission: rules,
        },
        { signal: requestSignal() },
      );
      if (created.error || !created.data?.id) {
        audit.classification = "BLOCKED";
        audit.terminalError = describeFailure(created.error ?? new Error("missing session id"));
        throw new Error("OpenCode session.create did not return a session");
      }
      sessionID = created.data.id;
      audit.sessionID = sessionID;
      audit.createResponseRules = redact(created.data.permission);
      expect(audit.outgoingSessionCreateRules).toEqual(rules);
      expect(audit.createResponseRules).toEqual(rules);
      const fetched = await client.session.get(
        { sessionID, directory: cwd },
        { signal: requestSignal() },
      );
      audit.sessionGetRules = redact(fetched.data?.permission);
      expect(fetched.error).toBeUndefined();
      expect(audit.sessionGetRules).toEqual(rules);
      const accepted = await client.session.promptAsync(
        {
          sessionID,
          directory: cwd,
          agent: "build",
          model: MODEL,
          parts: [{ type: "text", text: PROMPT }],
        },
        { signal: requestSignal() },
      );
      if (accepted.error) {
        audit.classification = "BLOCKED";
        audit.promptAsyncAcceptError = describeFailure(accepted.error);
        throw new Error("OpenCode promptAsync was not accepted");
      }
      const observed = await waitForOutcome(outcome, remainingMs(), "timeout");
      if (observed === "asked") {
        const asked = firstAsked!;
        try {
          const pending = await client.permission.list(
            { directory: cwd },
            { signal: AbortSignal.timeout(5_000) },
          );
          audit.publicPending = pending.data
            ? redact(pending.data.filter((request) => request.sessionID === sessionID))
            : describeFailure(pending.error);
          audit.pendingContainsFirst =
            pending.data?.some((request) => request.id === asked.id) ?? false;
        } catch (error) {
          audit.publicPending = describeFailure(error);
        }
        const rejected = await client.permission.reply(
          {
            requestID: asked.id,
            directory: cwd,
            reply: "reject",
            message: "Readiness probe stops at the first permission request.",
          },
          { signal: AbortSignal.timeout(5_000) },
        );
        audit.rejectResult = rejected.error ? describeFailure(rejected.error) : rejected.data;
        audit.firstPermissionRejected = !rejected.error && rejected.data === true;
        audit.completed =
          audit.firstPermissionRejected && audit.pendingContainsFirst && audit.targetBashPwd;
        audit.classification = audit.completed ? "PERMISSION_OBSERVED" : "INCONCLUSIVE";
      } else {
        audit.classification = observed === "error" ? "BLOCKED" : "INCONCLUSIVE";
      }
    } catch (error) {
      failure = error;
      audit.classification = "BLOCKED";
      audit.failure = describeFailure(error);
    } finally {
      if (firstAsked && !audit.firstPermissionRejected && client) {
        try {
          const asked = firstAsked as PermissionRequest;
          const rejected = await client.permission.reply(
            { requestID: asked.id, directory: cwd, reply: "reject" },
            { signal: AbortSignal.timeout(5_000) },
          );
          audit.firstPermissionRejected = !rejected.error && rejected.data === true;
          audit.rejectResult = rejected.error ? describeFailure(rejected.error) : rejected.data;
        } catch (error) {
          audit.cleanupErrors.push({
            stage: "first permission reject",
            detail: describeFailure(error),
          });
        }
      }
      if (sessionID && client) {
        try {
          await client.session.abort(
            { sessionID, directory: cwd },
            { signal: AbortSignal.timeout(5_000) },
          );
        } catch (error) {
          audit.cleanupErrors.push({ stage: "session abort", detail: describeFailure(error) });
        }
        try {
          await client.session.delete(
            { sessionID, directory: cwd },
            { signal: AbortSignal.timeout(5_000) },
          );
        } catch (error) {
          audit.cleanupErrors.push({ stage: "session delete", detail: describeFailure(error) });
        }
      }
      unsubscribe?.();
      try {
        await acquisition?.release();
      } catch (error) {
        audit.cleanupErrors.push({ stage: "acquisition release", detail: describeFailure(error) });
      }
      try {
        if (manager) {
          await manager.shutdown();
          audit.serverReleased = true;
        }
      } catch (error) {
        audit.cleanupErrors.push({ stage: "server shutdown", detail: describeFailure(error) });
      }
      if (audit.serverPort !== null) {
        audit.serverPortClosed = !(await hasPortListener(audit.serverPort));
        if (!audit.serverPortClosed)
          audit.cleanupErrors.push({
            stage: "isolated OpenCode port still listening",
            detail: describeFailure(new Error("port still listening")),
          });
      }
      try {
        await rm(tempRoot, { recursive: true, force: true });
        audit.disposedHome = true;
      } catch (error) {
        audit.cleanupErrors.push({
          stage: "disposable home removal",
          detail: describeFailure(error),
        });
      }
      audit.finishedAt = new Date().toISOString();
      await writeFile(
        path.join(artifactRoot, "permission-readiness-audit.json"),
        `${JSON.stringify(audit, null, 2)}\n`,
      );
    }
    if (failure) throw failure;
    expect(audit.cleanupErrors).toEqual([]);
    expect(audit.classification).toBe("PERMISSION_OBSERVED");
  },
  150_000,
);
