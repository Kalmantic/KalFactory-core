import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import { fileConfiguredLinearBug } from "../intake/bugs.js";
import { intakeDepsFor } from "../intake/commands.js";
import { readBottleneck } from "../studio/bottleneck.js";
import { launchChromeSite } from "./chrome-browser.js";
import { launchElectronSite } from "./electron-browser.js";
import {
  chooseCloneOption,
  closeCloneServers,
  continueCloneRun,
  openCloneInChrome,
  redirectCloneRun,
  saveClonePrompt,
  startCloneRun,
  type CloneRuntime,
} from "./run.js";
import { serveCloneProject } from "./serve.js";
import { clearCloneRun, readCloneRun, writeCloneRun } from "./store.js";

const StartSchema = z.object({ url: z.string().url() });
const RedirectSchema = z.object({ text: z.string().min(1) });
const PromptSchema = z.object({
  roleId: z.enum([
    "researcher",
    "interviewer",
    "pm",
    "designer",
    "architect",
    "frontend",
    "backend",
    "tester",
    "verifier",
  ]),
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

function savedAt(home: string): number | undefined {
  try {
    return statSync(path.join(cloneRoot(home), "current.json")).mtimeMs;
  } catch {
    return undefined;
  }
}

function snapshot(home: string) {
  const run = readCloneRun(cloneRoot(home));
  if (!run) return { run: null };
  return {
    run,
    bottleneck: readBottleneck(run.id, {
      checkpoint: run.checkpoint,
      stage: run.stage,
      error: run.error,
      since: savedAt(home),
      ignoreLogHold: true,
    }),
  };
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
    run.error = friendly(error);
    run.checkpoint = null;
    run.status = "failed";
    writeCloneRun(cloneRoot(home), run);
    return snapshot(home);
  }
}

async function waitForRun(home: string): Promise<void> {
  const started = Date.now();
  while (!readCloneRun(cloneRoot(home)) && Date.now() - started < 4000) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Return as soon as the run is on disk. Capture and build keep writing the snapshot. */
function startInBackground(home: string, work: () => Promise<{ run: unknown }>): Promise<unknown> {
  void guarded(home, work);
  return waitForRun(home).then(() => snapshot(home));
}

export function createCloneHandlers(home: () => string): Record<string, DesktopCommandHandler> {
  return {
    clone_snapshot: () => snapshot(home()),
    clone_start: (args) => {
      const parsed = StartSchema.parse(args ?? {});
      return startInBackground(home(), async () => {
        const run = await startCloneRun(parsed.url, runtimeFor(home()));
        return { run };
      });
    },
    clone_continue: () =>
      startInBackground(home(), async () => {
        const run = await continueCloneRun(runtimeFor(home()));
        return { run };
      }),
    clone_chrome: () =>
      guarded(home(), async () => ({ run: await openCloneInChrome(runtimeFor(home())) })),
    clone_reset: async () => {
      await closeCloneServers();
      clearCloneRun(cloneRoot(home()));
      return { run: null };
    },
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
