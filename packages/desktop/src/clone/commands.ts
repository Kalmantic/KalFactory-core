import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import { fileConfiguredLinearBug } from "../intake/bugs.js";
import { intakeDepsFor } from "../intake/commands.js";
import { launchChromeSite } from "./chrome-browser.js";
import { launchElectronSite } from "./electron-browser.js";
import {
  chooseCloneOption,
  continueCloneRun,
  redirectCloneRun,
  saveClonePrompt,
  startCloneRun,
  type CloneRuntime,
} from "./run.js";
import { serveCloneProject } from "./serve.js";
import { readCloneRun, writeCloneRun } from "./store.js";

const StartSchema = z.object({ url: z.string().url() });
const RedirectSchema = z.object({ text: z.string().min(1) });
const PromptSchema = z.object({
  roleId: z.enum(["pm", "designer", "frontend", "backend"]),
  prompt: z.string().min(1),
});
const ImageSchema = z.object({ file: z.string().min(1) });

function cloneRoot(home: string): string {
  return path.join(home, "clone");
}

async function launchChromeOrThrow(sessionId: string, root: string) {
  const chrome = await launchChromeSite(sessionId, root);
  if (!chrome) throw new Error("Google Chrome is needed to open the site.");
  return chrome;
}

function runtimeFor(home: string): CloneRuntime {
  const root = cloneRoot(home);
  return {
    root,
    headless: process.platform !== "darwin",
    launch: (sessionId, headless) =>
      process.versions.electron
        ? launchElectronSite(sessionId, headless)
        : launchChromeOrThrow(sessionId, root),
    launchChrome: (sessionId) => launchChromeSite(sessionId, root),
    serve: serveCloneProject,
    fileBug: (title, description) =>
      fileConfiguredLinearBug(home, title, description, intakeDepsFor(home)),
  };
}

function snapshot(home: string) {
  return { run: readCloneRun(cloneRoot(home)) };
}

function friendly(error: unknown): string {
  const raw = error instanceof Error ? error.message : "That step stopped.";
  if (raw.includes("destroyed")) return "The browser closed. Reopen it, then continue.";
  return raw;
}

async function guarded(home: string, work: () => Promise<{ run: unknown }>): Promise<unknown> {
  try {
    return await work();
  } catch (error) {
    const run = readCloneRun(cloneRoot(home));
    if (!run) return { error: friendly(error) };
    run.pause = friendly(error);
    run.checkpoint = run.checkpoint ?? "blocked";
    run.status = "paused";
    writeCloneRun(cloneRoot(home), run);
    return { run };
  }
}

export function createCloneHandlers(home: () => string): Record<string, DesktopCommandHandler> {
  return {
    clone_snapshot: () => snapshot(home()),
    clone_start: (args) =>
      guarded(home(), async () => {
        const parsed = StartSchema.parse(args ?? {});
        return { run: await startCloneRun(parsed.url, runtimeFor(home())) };
      }),
    clone_continue: () =>
      guarded(home(), async () => ({ run: await continueCloneRun(runtimeFor(home())) })),
    clone_choose: (args) => {
      const parsed = z.object({ id: z.string().min(1) }).parse(args ?? {});
      return { run: chooseCloneOption(parsed.id, runtimeFor(home())) };
    },
    clone_redirect: (args) =>
      guarded(home(), async () => {
        const parsed = RedirectSchema.parse(args ?? {});
        return { run: await redirectCloneRun(parsed.text, runtimeFor(home())) };
      }),
    clone_save_prompt: (args) => {
      const parsed = PromptSchema.parse(args ?? {});
      return { run: saveClonePrompt(parsed.roleId, parsed.prompt, runtimeFor(home())) };
    },
    clone_image: (args) => {
      const parsed = ImageSchema.parse(args ?? {});
      const root = path.resolve(cloneRoot(home()));
      const file = path.resolve(parsed.file);
      if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
        throw new Error("That image is outside the clone folder.");
      }
      return { base64: readFileSync(file).toString("base64") };
    },
  };
}
