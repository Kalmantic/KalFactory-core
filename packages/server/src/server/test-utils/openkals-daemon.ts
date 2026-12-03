import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";

import pino from "pino";
import {
  createopenKalsDaemon,
  type openKalsDaemonConfig,
  type openKalsOpenAIConfig,
  type openKalsSpeechConfig,
  type openKalsDaemonDependencies,
} from "../bootstrap.js";
import type { AgentClient, AgentProvider } from "../agent/agent-sdk-types.js";
import { createTestAgentClients } from "./fake-agent-client.js";
import type { PushNotificationSender } from "../push/index.js";
import type { AgentProfile } from "@openkals/protocol/messages";
import { DEFAULT_APP_BASE_URL, DEFAULT_RELAY_ENDPOINT } from "@openkals/protocol/daemon-endpoints";

interface TestopenKalsDaemonOptions {
  peopleServiceFactory?: openKalsDaemonDependencies["peopleServiceFactory"];
  daemonVersion?: string;
  desktopManaged?: boolean;
  downloadTokenTtlMs?: number;
  corsAllowedOrigins?: string[];
  listen?: string;
  logger?: Parameters<typeof createopenKalsDaemon>[1];
  mcpEnabled?: boolean;
  mcpDebug?: boolean;
  isDev?: boolean;
  relayEnabled?: boolean;
  relayEndpoint?: string;
  relayUseTls?: boolean;
  relayPublicUseTls?: boolean;
  daemonStatusRpcCapability?: boolean;
  relayConfigCapability?: boolean;
  onTestWebSocketServerReady?: openKalsDaemonDependencies["onTestWebSocketServerReady"];
  agentClients?: Partial<Record<AgentProvider, AgentClient>>;
  providerOverrides?: openKalsDaemonConfig["providerOverrides"];
  openkalsHomeRoot?: string;
  staticDir?: string;
  cleanup?: boolean;
  openai?: openKalsOpenAIConfig;
  speech?: openKalsSpeechConfig;
  voiceLlmProvider?: openKalsDaemonConfig["voiceLlmProvider"];
  voiceLlmProviderExplicit?: boolean;
  voiceLlmModel?: string | null;
  dictationFinalTimeoutMs?: number;
  auth?: openKalsDaemonConfig["auth"];
  pushNotificationSender?: PushNotificationSender;
  serviceProxy?: openKalsDaemonConfig["serviceProxy"];
  webUi?: openKalsDaemonConfig["webUi"];
  trustedProxies?: openKalsDaemonConfig["trustedProxies"];
  agentProfiles?: AgentProfile[];
  autoArchiveAfterMerge?: boolean;
  pluginsEnabled?: openKalsDaemonConfig["pluginsEnabled"];
  plugins?: openKalsDaemonConfig["plugins"];
}

export interface TestopenKalsDaemon {
  config: openKalsDaemonConfig;
  daemon: Awaited<ReturnType<typeof createopenKalsDaemon>>;
  port: number;
  openkalsHome: string;
  staticDir: string;
  close: () => Promise<void>;
}

const TEST_DAEMON_START_TIMEOUT_MS = 20_000;

async function startDaemonWithTimeout(
  daemon: Awaited<ReturnType<typeof createopenKalsDaemon>>,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeoutHandle = setTimeout(() => {
      const timeoutError = new Error(
        `Timed out starting test daemon after ${timeoutMs}ms`,
      ) as Error & { code?: string };
      timeoutError.code = "TEST_DAEMON_START_TIMEOUT";
      reject(timeoutError);
    }, timeoutMs);

    daemon.start().then(
      () => {
        clearTimeout(timeoutHandle);
        resolve();
        return;
      },
      (error) => {
        clearTimeout(timeoutHandle);
        reject(error);
      },
    );
  });
}

export async function createTestopenKalsDaemon(
  options: TestopenKalsDaemonOptions = {},
): Promise<TestopenKalsDaemon> {
  const maxAttempts = 8;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { config, openkalsHomeRoot, openkalsHome, staticDir } =
      await prepareTestDaemonConfig(options);
    const logger = options.logger ?? pino({ level: "silent" });
    const daemon = await createopenKalsDaemon(config, logger, {
      serverFeatureOverrides: {
        daemonStatusRpc: options.daemonStatusRpcCapability,
        relayConfig: options.relayConfigCapability,
      },
      onTestWebSocketServerReady: options.onTestWebSocketServerReady,
      peopleServiceFactory: options.peopleServiceFactory,
    });
    try {
      await startDaemonWithTimeout(daemon, TEST_DAEMON_START_TIMEOUT_MS);
      const listenTarget = daemon.getListenTarget();
      if (!listenTarget || listenTarget.type !== "tcp") {
        throw new Error("Test daemon did not expose a bound TCP listen target");
      }

      const close = async (): Promise<void> => {
        await daemon.stop().catch(() => undefined);
        await daemon.agentManager.flush().catch(() => undefined);
        if (options.cleanup ?? true) {
          await new Promise((r) => setTimeout(r, 50));
          await Promise.all([
            rm(openkalsHomeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
            rm(staticDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
          ]);
        }
      };

      return {
        config,
        daemon,
        port: listenTarget.port,
        openkalsHome,
        staticDir,
        close,
      };
    } catch (error) {
      lastError = error;
      await daemon.stop().catch(() => undefined);
      await Promise.all([
        rm(openkalsHomeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
        rm(staticDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
      ]);

      if (
        (!isAddressInUseError(error) && !isStartupTimeoutError(error)) ||
        attempt === maxAttempts - 1
      ) {
        throw error;
      }
    }
  }

  throw lastError ?? new Error("Failed to start test daemon");
}

interface PreparedTestDaemonConfig {
  config: openKalsDaemonConfig;
  openkalsHomeRoot: string;
  openkalsHome: string;
  staticDir: string;
}

async function prepareTestDaemonConfig(
  options: TestopenKalsDaemonOptions,
): Promise<PreparedTestDaemonConfig> {
  const openkalsHomeRoot =
    options.openkalsHomeRoot ?? (await mkdtemp(path.join(os.tmpdir(), "openkals-home-")));
  const openkalsHome = path.join(openkalsHomeRoot, ".openkals");
  await mkdir(openkalsHome, { recursive: true });
  const staticDir =
    options.staticDir ?? (await mkdtemp(path.join(os.tmpdir(), "openkals-static-")));
  const listenHost = options.listen ?? "127.0.0.1";
  const config: openKalsDaemonConfig = {
    listen: `${listenHost}:0`,
    openkalsHome,
    daemonVersion: options.daemonVersion,
    desktopManaged: options.desktopManaged,
    corsAllowedOrigins: options.corsAllowedOrigins ?? [],
    hostnames: true,
    mcpEnabled: options.mcpEnabled ?? true,
    staticDir,
    mcpDebug: options.mcpDebug ?? false,
    isDev: options.isDev,
    agentClients: options.agentClients ?? createTestAgentClients(),
    providerOverrides: options.providerOverrides,
    agentStoragePath: path.join(openkalsHome, "agents"),
    relayEnabled: options.relayEnabled ?? false,
    relayEndpoint: options.relayEndpoint ?? DEFAULT_RELAY_ENDPOINT,
    relayUseTls: options.relayUseTls,
    relayPublicUseTls: options.relayPublicUseTls,
    appBaseUrl: DEFAULT_APP_BASE_URL,
    auth: options.auth,
    pushNotificationSender: options.pushNotificationSender,
    serviceProxy: options.serviceProxy,
    webUi: options.webUi,
    trustedProxies: options.trustedProxies,
    openai: options.openai,
    speech: options.speech,
    voiceLlmProvider: options.voiceLlmProvider ?? null,
    voiceLlmProviderExplicit: options.voiceLlmProviderExplicit ?? false,
    voiceLlmModel: options.voiceLlmModel ?? null,
    dictationFinalTimeoutMs: options.dictationFinalTimeoutMs,
    downloadTokenTtlMs: options.downloadTokenTtlMs,
    agentProfiles: options.agentProfiles,
    autoArchiveAfterMerge: options.autoArchiveAfterMerge,
    pluginsEnabled: options.pluginsEnabled,
    plugins: options.plugins,
  };
  return { config, openkalsHomeRoot, openkalsHome, staticDir };
}

function isAddressInUseError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "EADDRINUSE";
}

function isStartupTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "TEST_DAEMON_START_TIMEOUT";
}
