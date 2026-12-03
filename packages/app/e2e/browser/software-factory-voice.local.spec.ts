import { access, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import {
  FACTORY_PLUGIN_ID,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 45 * 60 * 1000;
const AUDIO_TIMEOUT_MS = 30_000;
const TRANSCRIPT = "Parents checking a daily panchang, for fun.";

type WebSocketMessage = string | Buffer;

function parseEnvelope(message: WebSocketMessage): {
  type?: unknown;
  message?: Record<string, unknown>;
} | null {
  const raw = typeof message === "string" ? message : message.toString("utf8");
  try {
    return JSON.parse(raw) as { type?: unknown; message?: Record<string, unknown> };
  } catch {
    return null;
  }
}

function sessionMessage(message: WebSocketMessage): Record<string, unknown> | null {
  const envelope = parseEnvelope(message);
  return envelope?.type === "session" && envelope.message ? envelope.message : null;
}

function sendSessionMessage(
  ws: { send(message: string): void },
  message: Record<string, unknown>,
): void {
  ws.send(JSON.stringify({ type: "session", message }));
}

function enableDictationCapability(message: WebSocketMessage): WebSocketMessage {
  const envelope = parseEnvelope(message);
  const payload = envelope?.message?.payload;
  if (
    envelope?.message?.type !== "status" ||
    !payload ||
    typeof payload !== "object" ||
    (payload as { status?: unknown }).status !== "server_info"
  ) {
    return message;
  }
  const existing =
    "capabilities" in payload && payload.capabilities && typeof payload.capabilities === "object"
      ? (payload.capabilities as Record<string, unknown>)
      : {};
  const existingVoice =
    existing.voice && typeof existing.voice === "object"
      ? (existing.voice as Record<string, unknown>)
      : {};
  (payload as Record<string, unknown>).capabilities = {
    ...existing,
    voice: {
      ...existingVoice,
      dictation: { enabled: true, reason: "" },
      voice: { enabled: false, reason: "Realtime voice is disabled in this test." },
    },
  };
  return JSON.stringify(envelope);
}

async function installSyntheticMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const mediaDevices = navigator.mediaDevices;
    Object.defineProperty(mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const context = new AudioContext();
        const oscillator = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        return destination.stream;
      },
    });
  });
}

async function installPlannerDictationHarness(
  page: Page,
): Promise<{ waitForAudio: () => Promise<void> }> {
  let resolveAudioChunk!: () => void;
  const audioChunk = new Promise<void>((resolve) => {
    resolveAudioChunk = resolve;
  });

  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = sessionMessage(message);
      const type = request?.type;
      const dictationId = typeof request?.dictationId === "string" ? request.dictationId : null;
      if (type === "dictation_stream_start" && dictationId) {
        sendSessionMessage(ws, {
          type: "dictation_stream_ack",
          payload: { dictationId, ackSeq: -1 },
        });
        return;
      }
      if (type === "dictation_stream_chunk" && dictationId) {
        const seq = typeof request?.seq === "number" ? request.seq : 0;
        sendSessionMessage(ws, {
          type: "dictation_stream_ack",
          payload: { dictationId, ackSeq: seq },
        });
        resolveAudioChunk();
        return;
      }
      if (type === "dictation_stream_finish" && dictationId) {
        sendSessionMessage(ws, {
          type: "dictation_stream_finish_accepted",
          payload: { dictationId, timeoutMs: 5_000 },
        });
        sendSessionMessage(ws, {
          type: "dictation_stream_final",
          payload: { dictationId, text: TRANSCRIPT },
        });
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => ws.send(enableDictationCapability(message)));
  });

  return { waitForAudio: () => audioChunk };
}

async function waitWithTimeout(
  promise: Promise<void>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function finishPlannerVoiceAndSend(
  page: Page,
  waitForAudio: () => Promise<void>,
): Promise<void> {
  await page.getByRole("button", { name: "Start dictation" }).click();
  await expect(page.getByRole("button", { name: "Cancel dictation" })).toBeVisible({
    timeout: 15_000,
  });
  await waitWithTimeout(waitForAudio(), AUDIO_TIMEOUT_MS, "planner dictation audio");
  // Overlay confirm is Stop dictation (checkmark). The composer mic uses the same
  // name while recording but cancels; click the overlay control next to Cancel.
  await page
    .getByRole("button", { name: "Cancel dictation" })
    .locator("xpath=ancestor::*[.//*[@aria-label='Stop dictation']][1]")
    .getByRole("button", { name: "Stop dictation" })
    .click({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Start dictation" })).toBeVisible({
    timeout: 30_000,
  });
  const composer = page.getByRole("textbox", { name: "Message agent..." });
  await expect(composer).toHaveValue(TRANSCRIPT, { timeout: 30_000 });
  await page
    .getByRole("button", {
      name: /^(Send message|Send and steer|Send and interrupt|Queue message)$/,
    })
    .click({ timeout: 15_000 });
}

test.describe("Software Factory attached voice", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Plan with me keeps a spoken transcript in the planning conversation", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f01-voice-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const parentDirectory = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() ||
        path.join(homedir(), "OpenkTest", "factory-e2e"),
      `voice-save-${workspace.workspaceId}`,
    );
    await mkdir(parentDirectory, { recursive: true });
    let factoryProjectId: string | null = null;

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      await pinOpenCodeClaudeSlots(client);

      await installSyntheticMicrophone(page);
      const harness = await installPlannerDictationHarness(page);

      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await page.getByTestId("sidebar-new").click();
      await expect(page.getByTestId("plugin-sidebar-software-factory-factory")).toBeVisible({
        timeout: 30_000,
      });
      await page.getByTestId("plugin-sidebar-software-factory-factory").click();
      await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });

      await page.getByRole("textbox", { name: "Project name" }).fill("VoicePanchang", {
        timeout: 15_000,
      });
      await page.getByRole("textbox", { name: "Save in" }).fill(parentDirectory, {
        timeout: 15_000,
      });
      await page.getByRole("textbox", { name: "Factory goal" }).fill("A daily panchang for fun.", {
        timeout: 15_000,
      });
      await expect(page.getByTestId("factory-plan")).toBeEnabled({ timeout: 15_000 });
      await page.getByTestId("factory-plan").click();

      await expect(page.getByTestId("factory-planning")).toBeVisible({
        timeout: 10 * 60 * 1000,
      });
      const listedDeadline = Date.now() + 30_000;
      while (!factoryProjectId && Date.now() < listedDeadline) {
        const listed = await client.fetchWorkspaces();
        factoryProjectId =
          listed.entries.find((entry) => {
            const cwd = entry.workspaceDirectory ?? entry.projectRootPath;
            return (
              entry.projectDisplayName === "VoicePanchang" ||
              cwd === parentDirectory ||
              cwd.startsWith(`${parentDirectory}${path.sep}`)
            );
          })?.projectId ?? null;
        if (!factoryProjectId) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      }
      const composer = page.getByRole("textbox", { name: "Message agent..." });
      await expect(composer).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole("button", { name: "Start dictation" })).toBeVisible({
        timeout: 60_000,
      });
      await finishPlannerVoiceAndSend(page, harness.waitForAudio);
      await expect(page.getByText(TRANSCRIPT).first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole("button", { name: "Start Factory", exact: true })).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath("factory-f01-voice-transcript.png"),
        fullPage: true,
      });
    } finally {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
      await rm(parentDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
