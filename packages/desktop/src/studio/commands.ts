import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import {
  createStudioApp,
  iterateStudioApp,
  listStudioApps,
  renameStudioApp,
  revertStudioApp,
} from "./apps.js";
import { appsRoot } from "./paths.js";
import { writeLoginItem } from "./prefs.js";
import { agyLoginUrl, startAgyLogin } from "./agy-login.js";
import { readBottleneck } from "./bottleneck.js";
import { detectSetup } from "./detect.js";
import { installAgy } from "./install-agy.js";
import { readDefaultAgent, writeDefaultAgent } from "./prefs.js";
import { agySignedIn, readinessGap } from "./readiness.js";

const PromptSchema = z.object({ prompt: z.string().min(1) });
const ChangeSchema = z.object({ name: z.string().min(1), change: z.string().min(1) });
const RevertSchema = z.object({ name: z.string().min(1), sha: z.string().min(1) });
const ModelSchema = z.object({ url: z.string().url() });
const NameSchema = z.object({ name: z.string().min(1) });
const LoginSchema = z.object({ enabled: z.boolean() });

function refreshTray(): void {
  if (!process.versions.electron) return;
  void import("./tray.js").then((tray) => tray.refreshStudioTray());
}

function openEditor(name: string): void {
  const cwd = path.join(appsRoot(), name);
  if (!existsSync(cwd)) throw new Error("That app folder is missing.");
  const editor = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(editor, [cwd], { stdio: "ignore", detached: true }).unref();
}

function plain(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "That step stopped. Try it again.";
}

export function createStudioHandlers(): Record<string, DesktopCommandHandler> {
  return {
    studio_readiness: () => ({ gap: readinessGap() }),
    studio_detect: async () => {
      const detection = await detectSetup();
      const chosen = readDefaultAgent() ?? detection.recommendedId;
      if (chosen && !readDefaultAgent()) writeDefaultAgent(chosen);
      return { detection, chosen, gap: readinessGap() };
    },
    studio_choose: (args) => {
      const parsed = z.object({ id: z.string().min(1) }).parse(args ?? {});
      writeDefaultAgent(parsed.id);
      if (parsed.id === "ollama") process.env.OPENAI_BASE_URL = "http://127.0.0.1:11434/v1";
      if (parsed.id === "lmstudio") process.env.OPENAI_BASE_URL = "http://127.0.0.1:1234/v1";
      return { chosen: parsed.id, gap: readinessGap() };
    },
    studio_agy_login: () => {
      const started = startAgyLogin();
      return { url: started.url ?? agyLoginUrl() };
    },
    studio_agy_ready: () => ({ ready: agySignedIn(), url: agyLoginUrl() }),
    studio_bottleneck: (args) => {
      const parsed = z
        .object({
          id: z.string().min(1),
          stage: z.string().min(1),
          checkpoint: z.string().nullable(),
          error: z.string().nullable(),
        })
        .parse(args ?? {});
      return readBottleneck(parsed.id, parsed);
    },
    studio_list: () => ({ apps: listStudioApps() }),
    studio_create: async (args) => {
      const parsed = PromptSchema.parse(args ?? {});
      try {
        const app = await createStudioApp(parsed.prompt);
        refreshTray();
        return { app };
      } catch (error) {
        return { error: plain(error) };
      }
    },
    studio_iterate: async (args) => {
      const parsed = ChangeSchema.parse(args ?? {});
      try {
        return { app: await iterateStudioApp(parsed.name, parsed.change) };
      } catch (error) {
        return { error: plain(error) };
      }
    },
    studio_revert: async (args) => {
      const parsed = RevertSchema.parse(args ?? {});
      try {
        return { app: await revertStudioApp(parsed.name, parsed.sha) };
      } catch (error) {
        return { error: plain(error) };
      }
    },
    studio_set_model: (args) => {
      const parsed = ModelSchema.parse(args ?? {});
      process.env.OPENAI_BASE_URL = parsed.url;
      return { gap: readinessGap() };
    },
    studio_install_agy: () => {
      const result = installAgy();
      return { ...result, gap: readinessGap() };
    },
    studio_rename: (args) => {
      const parsed = z
        .object({ name: z.string().min(1), title: z.string().min(1) })
        .parse(args ?? {});
      try {
        return { app: renameStudioApp(parsed.name, parsed.title) };
      } catch (error) {
        return { error: plain(error) };
      }
    },
    studio_preview: async (args) => {
      const parsed = z.object({ url: z.string().url() }).parse(args ?? {});
      try {
        const response = await fetch(parsed.url);
        const html = await response.text();
        const broken =
          html.includes("missing required error components") ||
          html.includes("Application error") ||
          html.includes("Unhandled Runtime Error");
        return { ready: response.ok && !broken, failed: broken };
      } catch {
        return { ready: false, failed: false };
      }
    },
    studio_open: (args) => {
      const parsed = NameSchema.parse(args ?? {});
      try {
        openEditor(parsed.name);
        return { opened: true };
      } catch (error) {
        return { error: plain(error) };
      }
    },
    studio_login_item: async (args) => {
      const parsed = LoginSchema.parse(args ?? {});
      writeLoginItem(parsed.enabled);
      if (process.versions.electron) {
        const { app } = await import("electron");
        app.setLoginItemSettings({ openAtLogin: parsed.enabled });
      }
      return { openAtLogin: parsed.enabled };
    },
  };
}
