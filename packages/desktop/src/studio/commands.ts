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
import { findCloneFactoryJob, listCloneFactoryJobs } from "../clonefactory/studio-jobs.js";
import { probeFactoryModel } from "../clonefactory/model.js";
import { cloneFactoryWorkerRunning, resumeCloneFactoryWorker } from "../clonefactory/worker.js";
import {
  readCloneFactoryWorker,
  readLoginItem,
  writeCloneFactoryWorker,
  writeLoginItem,
} from "./prefs.js";
import { agyLoginUrl, startAgyLogin } from "./agy-login.js";
import { readBottleneck } from "./bottleneck.js";
import { readBugReport } from "./bugs.js";
import { logHoldLine, scanAndHeal, startWatch } from "./watch.js";
import { readStudioNotes, saveInterviewNotes } from "./notes.js";
import { ensureTeam, resetPersona, savePersona, ROLE_IDS, type RoleId } from "./personas.js";
import { readArtifact, readTeamStatus } from "./team-run.js";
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
    studio_list: () => {
      const apps = [...listStudioApps(), ...listCloneFactoryJobs()];
      // Opening the studio resumes the log watch for apps that are already running.
      for (const app of apps) {
        if (!app.tag) startWatch(app.name, app.path);
      }
      return { apps };
    },
    studio_team: () => ({ team: ensureTeam() }),
    studio_team_status: () => readTeamStatus(),
    studio_team_save: (args) => {
      const parsed = z
        .object({
          id: z.enum(ROLE_IDS),
          role: z.string().min(1),
          persona: z.string().min(1),
          principle: z.string().min(1),
          model: z.string().min(1),
          prompt: z.string().min(1),
        })
        .parse(args ?? {});
      return { persona: savePersona(parsed) };
    },
    studio_team_reset: (args) => {
      const parsed = z.object({ id: z.enum(ROLE_IDS) }).parse(args ?? {});
      return { persona: resetPersona(parsed.id) };
    },
    studio_artifact: (args) => {
      const parsed = z
        .object({ name: z.string().min(1), role: z.enum(ROLE_IDS) })
        .parse(args ?? {});
      return { text: readArtifact(path.join(appsRoot(), parsed.name), parsed.role as RoleId) };
    },
    studio_notes: (args) => {
      const parsed = NameSchema.parse(args ?? {});
      return readStudioNotes(path.join(appsRoot(), parsed.name));
    },
    studio_interview_notes: async (args) => {
      const parsed = z
        .object({ name: z.string().min(1), notes: z.string().min(1) })
        .parse(args ?? {});
      const text = await saveInterviewNotes(path.join(appsRoot(), parsed.name), parsed.notes);
      return { text };
    },
    studio_show: (args) => {
      const parsed = NameSchema.parse(args ?? {});
      const app =
        listStudioApps().find((item) => item.name === parsed.name) ??
        findCloneFactoryJob(parsed.name);
      if (app && !app.tag) startWatch(app.name, app.path);
      return app ? { app } : { error: "That app is not on this machine." };
    },
    studio_bugs: async (args) => {
      const parsed = NameSchema.parse(args ?? {});
      const cwd = path.join(appsRoot(), parsed.name);
      await scanAndHeal(cwd);
      return { report: readBugReport(cwd), hold: logHoldLine(cwd) };
    },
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
    studio_clonefactory_state: async () => {
      const model = await probeFactoryModel();
      return {
        ...readCloneFactoryWorker(),
        running: cloneFactoryWorkerRunning(),
        modelReady: model.ready,
        modelMessage: model.message,
      };
    },
    studio_clonefactory_save: (args) => {
      const parsed = z
        .object({
          enabled: z.boolean(),
          frontUrl: z.string(),
          token: z.string(),
        })
        .parse(args ?? {});
      writeCloneFactoryWorker({
        enabled: parsed.enabled,
        frontUrl: parsed.frontUrl.trim() || "http://127.0.0.1:8787",
        token: parsed.token.trim(),
      });
      resumeCloneFactoryWorker();
      return { ...readCloneFactoryWorker(), running: cloneFactoryWorkerRunning() };
    },
    studio_login_state: () => ({ openAtLogin: readLoginItem() }),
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
