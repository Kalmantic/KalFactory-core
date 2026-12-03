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
import type { AgentSession } from "../agent-sdk-types.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  OpenCodeServerManager,
  type OpenCodeServerAcquisition,
} from "./opencode/server-manager.js";

const MODEL = "opencode-go/glm-5.3";
const PROMPT = "Run only the harmless `pwd` command using the bash tool. Do not edit files.";
const RULES = [{ permission: "*", pattern: "*", action: "ask" }] as const;
const OBSERVE_MS = 90_000;

function failureCategory(message: string): string {
  if (/quota|balance|credit|insufficient/i.test(message)) return "quota_or_credit";
  if (/auth|unauthoriz|forbidden|403|disabled|access denied/i.test(message))
    return "auth_or_access";
  if (/timeout|timed out|abort/i.test(message)) return "timeout";
  return "other";
}

function safeError(value: unknown): { name: string; category: string; status?: number } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const data =
    record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : {};
  const name = value instanceof Error ? value.name : record.name;
  const message = value instanceof Error ? value.message : (record.message ?? data.message);
  const text = typeof message === "string" ? message : "";
  const status = record.status ?? record.statusCode ?? data.status;
  return {
    name: typeof name === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) ? name : "Unknown",
    category: failureCategory(text),
    ...(typeof status === "number" && status >= 100 && status <= 599 ? { status } : {}),
  };
}

function idHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function safeToken(value: string): string {
  return /^[a-z][a-z0-9._-]{0,63}$/i.test(value) ? value : "other";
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
  if (!address || typeof address === "string" || address.port < 10_000 || address.port === 6767) {
    throw new Error("Could not reserve an isolated high OpenCode port");
  }
  return address.port;
}

async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timeout!: ReturnType<typeof setTimeout>;
  const timed = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("Readiness probe deadline expired")), ms);
  });
  return Promise.race([promise, timed]).finally(() => clearTimeout(timeout));
}

async function waitFor(predicate: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

async function portClosed(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(closed);
    };
    socket.setTimeout(1_000);
    socket.once("connect", () => finish(false));
    socket.once("timeout", () => finish(false));
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED"));
  });
}

function isBashPwd(request: PermissionRequest): boolean {
  const command = request.metadata.command;
  return (
    request.permission === "bash" &&
    ((typeof command === "string" && command.trim() === "pwd") ||
      request.patterns.some((pattern) => pattern.trim() === "pwd"))
  );
}

// Explicit opt-in from packages/server; never included in broad real-provider runs by default:
// OPENKALS_REAL_OPENCODE_ADAPTER_PERMISSION_PROBE=1 npx vitest run src/server/agent/providers/opencode-adapter-permission-readiness.real.e2e.test.ts --maxWorkers=1 --bail=1
test.skipIf(process.env.OPENKALS_REAL_OPENCODE_ADAPTER_PERMISSION_PROBE !== "1")(
  "the real OpenCode adapter holds a bash pwd permission under explicit ask policy",
  // eslint-disable-next-line complexity
  async () => {
    const artifactBase = path.join(homedir(), "OpenkTest");
    await mkdir(artifactBase, { recursive: true });
    const artifactRoot = await mkdtemp(path.join(artifactBase, "opencode-adapter-permission-"));
    await mkdir(artifactRoot, { recursive: true });
    const tempRoot = await mkdtemp(path.join(tmpdir(), "openkals-opencode-adapter-permission-"));
    const cwd = path.join(tempRoot, "workspace");
    const home = path.join(tempRoot, "home");
    const xdgData = path.join(home, ".local", "share");
    const xdgConfig = path.join(home, ".config");
    const xdgCache = path.join(home, ".cache");
    const xdgState = path.join(home, ".local", "state");
    const openkalsHome = path.join(home, ".openkals");
    const sourceRoot = path.resolve(__dirname, "../../../../../..");
    const sdkRoot = path.resolve(__dirname, "../../../../node_modules/@opencode-ai/sdk");
    const audit = {
      classification: "INCONCLUSIVE" as "INCONCLUSIVE" | "BLOCKED" | "PERMISSION_OBSERVED",
      completed: false,
      startedAt: new Date().toISOString(),
      finishedAt: null as string | null,
      artifactRoot,
      model: MODEL,
      prompt: PROMPT,
      requestedRules: RULES,
      cliPath: null as string | null,
      cliVersion: null as string | null,
      sdkVersion: null as string | null,
      source: {
        hostRevision: null as string | null,
        testSha256: null as string | null,
        adapterSha256: null as string | null,
        optionsSha256: null as string | null,
        sdkSerializerSha256: null as string | null,
      },
      authCopied: false,
      serverPort: null as number | null,
      publicSessionRulesMatch: false,
      sessionIDHash: null as string | null,
      eventTypes: [] as string[],
      rawPermissionAsked: null as {
        idHash: string;
        permission: string;
        patternCount: number;
        isBashPwd: boolean;
      } | null,
      adapterPermissionRequested: null as {
        idHash: string;
        name: string;
        kind: string;
      } | null,
      adapterPermissionResolved: null as {
        idHash: string;
        behavior: "allow" | "deny";
      } | null,
      pendingBeforeDeny: null as { count: number; idHashes: string[] } | null,
      pendingAfterDeny: null as { count: number; idHashes: string[] } | null,
      matchedBashPwd: false,
      matchingPendingID: false,
      deniedThroughAdapter: false,
      publicPermissionRejected: false,
      sessionCloseCompleted: false,
      sessionDeletedOrAbsent: false,
      observerReleased: false,
      managerShutdown: false,
      portClosed: null as boolean | null,
      disposedHome: false,
      cleanupErrors: [] as Array<{ stage: string; error: ReturnType<typeof safeError> }>,
      failure: null as unknown,
    };
    const logger = pino({ level: "silent" });
    let manager: OpenCodeServerManager | null = null;
    let observer: OpenCodeServerAcquisition | null = null;
    let session: AgentSession | null = null;
    let sdk: ReturnType<typeof createOpencodeClient> | null = null;
    let unsubscribeRaw: (() => void) | null = null;
    let unsubscribeAdapter: (() => void) | null = null;
    let sessionID: string | null = null;
    let rawAsk: PermissionRequest | null = null;
    let adapterRequestID: string | null = null;
    let adapterResolvedRequestID: string | null = null;
    let rawRejectedRequestID: string | null = null;
    let failure: unknown = null;

    try {
      await Promise.all(
        [cwd, xdgData, xdgConfig, xdgCache, xdgState, openkalsHome].map((dir) =>
          mkdir(dir, { recursive: true, mode: 0o700 }),
        ),
      );
      audit.source.hostRevision = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: sourceRoot,
        encoding: "utf8",
        timeout: 5_000,
      }).trim();
      audit.source.testSha256 = await sha256(__filename);
      audit.source.adapterSha256 = await sha256(path.join(__dirname, "opencode-agent.ts"));
      audit.source.optionsSha256 = await sha256(path.join(__dirname, "opencode", "options.ts"));
      audit.source.sdkSerializerSha256 = await sha256(path.join(sdkRoot, "dist/v2/gen/sdk.gen.js"));
      audit.sdkVersion = (
        JSON.parse(await readFile(path.join(sdkRoot, "package.json"), "utf8")) as {
          version: string;
        }
      ).version;
      const binary = await findExecutable("opencode");
      if (!binary) throw new Error("OpenCode binary unavailable");
      audit.cliPath = binary;
      audit.cliVersion = execFileSync(binary, ["--version"], {
        encoding: "utf8",
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      }).trim();
      const authDirectory = path.join(xdgData, "opencode");
      await mkdir(authDirectory, { recursive: true, mode: 0o700 });
      const sourceAuth = path.join(
        process.env.XDG_DATA_HOME?.trim() || path.join(homedir(), ".local", "share"),
        "opencode",
        "auth.json",
      );
      const destination = path.join(authDirectory, "auth.json");
      try {
        await copyFile(sourceAuth, destination);
        await chmod(destination, 0o600);
        audit.authCopied = true;
      } catch {
        throw new Error("Private OpenCode auth copy unavailable");
      }

      const deadline = Date.now() + OBSERVE_MS;
      const remainingMs = () => Math.max(1, deadline - Date.now());
      const baseEnv = {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        LANG: process.env.LANG ?? "en_US.UTF-8",
        HOME: home,
        XDG_DATA_HOME: xdgData,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_CACHE_HOME: xdgCache,
        XDG_STATE_HOME: xdgState,
        OPENKALS_HOME: openkalsHome,
        OPENCODE_DISABLE_AUTOUPDATE: "true",
      };
      manager = new OpenCodeServerManager({
        logger,
        baseEnv,
        resolveHomeDir: () => home,
        resolveCommandPrefix: async () => ({ command: binary, args: [] }),
        portAllocator: async () => {
          const port = await allocateHighPort();
          audit.serverPort = port;
          return port;
        },
      });
      observer = await manager.acquireCurrent();
      audit.serverPort = observer.server.port;
      expect(audit.serverPort).not.toBe(6767);
      sdk = createOpencodeClient({ baseUrl: observer.server.url, directory: cwd });
      unsubscribeRaw = observer.events.subscribe((input) => {
        if (!("payload" in input)) return;
        const event = input.payload;
        if (!("properties" in event) || !event.properties || !("sessionID" in event.properties))
          return;
        if (event.properties.sessionID !== sessionID) return;
        if (audit.eventTypes.length < 100 && /^[a-z][a-z._]{0,63}$/.test(event.type))
          audit.eventTypes.push(event.type);
        if (event.type === "permission.asked" && !rawAsk) {
          rawAsk = event.properties;
          audit.rawPermissionAsked = {
            idHash: idHash(event.properties.id),
            permission: safeToken(event.properties.permission),
            patternCount: event.properties.patterns.length,
            isBashPwd: isBashPwd(event.properties),
          };
        } else if (
          event.type === "permission.replied" &&
          event.properties.requestID === adapterRequestID &&
          event.properties.reply === "reject"
        ) {
          rawRejectedRequestID = event.properties.requestID;
        }
      });
      await withDeadline(observer.events.ready(), Math.min(remainingMs(), 10_000));

      const adapter = new OpenCodeAgentClient(logger, undefined, { serverManager: manager });
      session = await adapter.createSession(
        {
          provider: "opencode",
          cwd,
          modeId: "build",
          model: MODEL,
          providerOptions: { permission: "ask" },
          featureValues: { auto_accept: false },
        },
        undefined,
        { persistSession: false },
      );
      sessionID = session.id;
      if (!sessionID) throw new Error("Adapter createSession returned no session ID");
      audit.sessionIDHash = idHash(sessionID);
      const readback = await sdk.session.get(
        { sessionID, directory: cwd },
        { signal: AbortSignal.timeout(Math.min(remainingMs(), 5_000)) },
      );
      audit.publicSessionRulesMatch =
        JSON.stringify(readback.data?.permission) === JSON.stringify(RULES);
      expect(readback.error).toBeUndefined();
      expect(audit.publicSessionRulesMatch).toBe(true);

      let resolveOutcome!: (value: "permission" | "failed" | "idle") => void;
      const outcome = new Promise<"permission" | "failed" | "idle">((resolve) => {
        resolveOutcome = resolve;
      });
      unsubscribeAdapter = session.subscribe((event) => {
        if (event.type === "permission_requested" && !adapterRequestID) {
          adapterRequestID = event.request.id;
          audit.adapterPermissionRequested = {
            idHash: idHash(event.request.id),
            name: safeToken(event.request.name),
            kind: safeToken(event.request.kind),
          };
          resolveOutcome("permission");
        } else if (event.type === "permission_resolved" && event.requestId === adapterRequestID) {
          adapterResolvedRequestID = event.requestId;
          audit.adapterPermissionResolved = {
            idHash: idHash(event.requestId),
            behavior: event.resolution.behavior,
          };
        } else if (event.type === "turn_failed") {
          audit.failure = safeError(event.error);
          resolveOutcome("failed");
        } else if (event.type === "turn_completed") {
          resolveOutcome("idle");
        }
      });
      await withDeadline(session.startTurn(PROMPT), Math.min(remainingMs(), 35_000));
      const observed = await withDeadline(outcome, remainingMs());
      if (observed !== "permission")
        throw new Error(`Adapter turn ended before permission: ${observed}`);
      const paired = await waitFor(() => rawAsk !== null, Math.min(remainingMs(), 5_000));
      if (!paired || !rawAsk || !adapterRequestID) {
        throw new Error("Adapter permission was not paired with a public OpenCode ask");
      }
      const asked = rawAsk as PermissionRequest;
      const requestedID = adapterRequestID as string;
      audit.matchedBashPwd = isBashPwd(asked);
      const pending = session.getPendingPermissions();
      const publicPending = await sdk.permission.list(
        { directory: cwd },
        { signal: AbortSignal.timeout(Math.min(remainingMs(), 5_000)) },
      );
      const scopedPending =
        publicPending.data?.filter((item) => item.sessionID === sessionID) ?? [];
      audit.pendingBeforeDeny = {
        count: scopedPending.length,
        idHashes: scopedPending.map((item) => idHash(item.id)),
      };
      audit.matchingPendingID =
        pending.some((item) => item.id === requestedID && item.name === "bash") &&
        publicPending.data?.some((item) => item.id === requestedID) === true &&
        asked.id === requestedID;
      await withDeadline(
        session.respondToPermission(requestedID, {
          behavior: "deny",
          message: "Adapter readiness probe stops at the first permission request.",
        }),
        Math.min(remainingMs(), 5_000),
      );
      audit.deniedThroughAdapter = true;
      const adapterResolved = await waitFor(
        () =>
          adapterResolvedRequestID === requestedID &&
          audit.adapterPermissionResolved?.behavior === "deny",
        Math.min(remainingMs(), 5_000),
      );
      audit.publicPermissionRejected = await waitFor(
        () => rawRejectedRequestID === requestedID,
        Math.min(remainingMs(), 5_000),
      );
      const cleared = await waitFor(() => session!.getPendingPermissions().length === 0, 5_000);
      const remaining = await sdk.permission.list(
        { directory: cwd },
        { signal: AbortSignal.timeout(5_000) },
      );
      const scopedRemaining = remaining.data?.filter((item) => item.sessionID === sessionID) ?? [];
      audit.pendingAfterDeny = {
        count: scopedRemaining.length,
        idHashes: scopedRemaining.map((item) => idHash(item.id)),
      };
      audit.completed =
        audit.matchedBashPwd &&
        audit.matchingPendingID &&
        adapterResolved &&
        audit.adapterPermissionResolved?.idHash === idHash(requestedID) &&
        audit.adapterPermissionResolved?.behavior === "deny" &&
        audit.publicPermissionRejected &&
        cleared &&
        remaining.data?.every((item) => item.id !== requestedID) === true;
      audit.classification = audit.completed ? "PERMISSION_OBSERVED" : "INCONCLUSIVE";
    } catch (error) {
      failure = error;
      audit.classification = "BLOCKED";
      audit.failure ??= safeError(error);
    } finally {
      unsubscribeAdapter?.();
      unsubscribeRaw?.();
      if (session && !audit.completed) {
        try {
          await withDeadline(session.interrupt(), 5_000);
        } catch (error) {
          audit.cleanupErrors.push({ stage: "adapter interrupt", error: safeError(error) });
        }
      }
      if (session) {
        try {
          await withDeadline(session.close(), 12_000);
          audit.sessionCloseCompleted = true;
        } catch (error) {
          audit.cleanupErrors.push({ stage: "adapter close", error: safeError(error) });
        }
      }
      if (sessionID && sdk) {
        try {
          await sdk.session.abort(
            { sessionID, directory: cwd },
            { signal: AbortSignal.timeout(5_000) },
          );
        } catch (error) {
          audit.cleanupErrors.push({ stage: "public abort", error: safeError(error) });
        }
        try {
          const deleted = await sdk.session.delete(
            { sessionID, directory: cwd },
            { signal: AbortSignal.timeout(5_000) },
          );
          audit.sessionDeletedOrAbsent =
            deleted.data === true ||
            (typeof deleted.error === "object" &&
              deleted.error !== null &&
              "name" in deleted.error &&
              deleted.error.name === "NotFoundError");
          if (!audit.sessionDeletedOrAbsent) {
            audit.cleanupErrors.push({ stage: "public delete", error: safeError(deleted.error) });
          }
        } catch (error) {
          audit.cleanupErrors.push({ stage: "public delete", error: safeError(error) });
        }
      }
      try {
        if (observer) {
          await observer.release();
          audit.observerReleased = true;
        }
      } catch (error) {
        audit.cleanupErrors.push({ stage: "observer release", error: safeError(error) });
      }
      try {
        if (manager) {
          await manager.shutdown();
          audit.managerShutdown = true;
        }
      } catch (error) {
        audit.cleanupErrors.push({ stage: "manager shutdown", error: safeError(error) });
      }
      if (audit.serverPort !== null) {
        audit.portClosed = await portClosed(audit.serverPort);
        if (!audit.portClosed) {
          audit.cleanupErrors.push({ stage: "port listener", error: safeError(new Error("open")) });
        }
      }
      try {
        await rm(tempRoot, { recursive: true, force: true });
        audit.disposedHome = true;
      } catch (error) {
        audit.cleanupErrors.push({ stage: "disposable home", error: safeError(error) });
      }
      audit.finishedAt = new Date().toISOString();
      await writeFile(
        path.join(artifactRoot, "adapter-permission-readiness-audit.json"),
        `${JSON.stringify(audit, null, 2)}\n`,
      );
    }
    if (failure)
      throw new Error(`OpenCode adapter readiness blocked: ${JSON.stringify(safeError(failure))}`);
    expect(audit.completed).toBe(true);
    expect(audit.cleanupErrors).toEqual([]);
    expect(audit.sessionCloseCompleted).toBe(true);
    expect(audit.sessionDeletedOrAbsent).toBe(true);
    expect(audit.portClosed).toBe(true);
  },
  150_000,
);
