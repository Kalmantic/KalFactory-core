import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { commitAll, initRepo, listVersions, revertTo } from "./git.js";
import { askModel } from "./model.js";
import { runStudioTeam } from "./pipeline.js";
import { appsRoot, studioStatePath } from "./paths.js";
import { scaffoldApp } from "./scaffold.js";
import { readBugReport } from "./bugs.js";
import { readLogVersion, setLogVersion } from "./logs.js";
import { startApp, type RunningApp } from "./serve.js";
import { captureThumb, readThumb } from "./thumb.js";
import { scanAndHeal, startWatch } from "./watch.js";

export interface StudioVersion {
  id: string;
  message: string;
  thumbnail: string | null;
  at: number;
  current: boolean;
}

export interface StudioApp {
  name: string;
  title: string;
  path: string;
  url: string | null;
  prompt: string;
  versions: StudioVersion[];
  progress: string;
  bugs: number;
  bugNote: string | null;
  ready: boolean;
  stuck: boolean;
  details: string[];
  tag?: string;
}

const running = new Map<string, RunningApp>();

/** A short name a person can read. "a habit tracker for runners" becomes "Habit Tracker". */
export function humanTitle(prompt: string): string {
  const skip = new Set(["a", "an", "the", "for", "to", "of", "and", "with"]);
  const words = prompt
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0 && !skip.has(word.toLowerCase()))
    .slice(0, 2);
  if (words.length === 0) return "New app";
  return words.map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase()).join(" ");
}

function titlePath(cwd: string): string {
  return path.join(cwd, ".kalfactory", "title.txt");
}

function readTitle(cwd: string, prompt: string): string {
  if (existsSync(titlePath(cwd)))
    return readFileSync(titlePath(cwd), "utf8").trim() || humanTitle(prompt);
  // Older apps never saved a title. A revert message is not the app name.
  const versions = listVersions(cwd);
  let named: (typeof versions)[number] | undefined;
  for (let index = versions.length - 1; index >= 0; index -= 1) {
    const version = versions[index];
    if (version && !version.message.startsWith("Revert to ")) {
      named = version;
      break;
    }
  }
  const title = humanTitle(prompt.startsWith("Revert to ") ? (named?.message ?? prompt) : prompt);
  mkdirSync(path.dirname(titlePath(cwd)), { recursive: true });
  writeFileSync(titlePath(cwd), `${title}\n`);
  return title;
}

export function renameStudioApp(name: string, title: string): StudioApp {
  const cwd = path.join(appsRoot(), name);
  mkdirSync(path.dirname(titlePath(cwd)), { recursive: true });
  writeFileSync(titlePath(cwd), `${title.trim()}\n`);
  const saved = readState().find((item) => item.name === name);
  return snapshot(name, cwd, saved?.prompt ?? title, running.get(name)?.url ?? saved?.url ?? null);
}

function slug(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .split("-")
    .filter(Boolean)
    .slice(0, 4);
  return words.join("-") || "app";
}

function pagePrompt(request: string, current: string | null): string {
  const base =
    "Return only the contents of app/page.tsx for a Next.js app. Use the Button from @/components/ui/button. No markdown fence.";
  if (!current) return `${base}\nMake this app:\n${request}`;
  return `${base}\nCurrent page:\n${current}\nChange:\n${request}`;
}

function install(cwd: string): void {
  execFileSync("npm", ["install"], { cwd, stdio: "ignore", timeout: 180_000 });
}

function readPage(cwd: string): string {
  return readFileSync(path.join(cwd, "app", "page.tsx"), "utf8");
}

function writePage(cwd: string, source: string): void {
  const body = source.includes("export default")
    ? source
    : `export default function Page() {\n  return <main className="p-8"><h1>${source.slice(0, 80)}</h1></main>;\n}\n`;
  writeFileSync(path.join(cwd, "app", "page.tsx"), body.endsWith("\n") ? body : `${body}\n`);
}

function remember(app: StudioApp): void {
  mkdirSync(path.dirname(studioStatePath()), { recursive: true });
  const current = readState();
  const next = current.filter((item) => item.name !== app.name);
  next.push({ name: app.name, path: app.path, url: app.url, prompt: app.prompt });
  writeFileSync(studioStatePath(), `${JSON.stringify(next, null, 2)}\n`);
}

interface SavedApp {
  name: string;
  path: string;
  url: string | null;
  prompt: string;
}

function readState(): SavedApp[] {
  if (!existsSync(studioStatePath())) return [];
  const parsed: unknown = JSON.parse(readFileSync(studioStatePath(), "utf8"));
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    if (!("path" in item) || typeof item.path !== "string") return [];
    const url = "url" in item && typeof item.url === "string" ? item.url : null;
    const prompt = "prompt" in item && typeof item.prompt === "string" ? item.prompt : "";
    return [{ name: item.name, path: item.path, url, prompt }];
  });
}

function snapshot(name: string, cwd: string, prompt: string, url: string | null): StudioApp {
  const versions = listVersions(cwd);
  const head = versions[0];
  // A revert commit repeats an earlier version. Show that earlier version as current.
  const currentId = head?.message.startsWith("Revert to ")
    ? head.message.slice("Revert to ".length)
    : head?.id;
  const visible = versions.filter((version) => !version.message.startsWith("Revert to "));
  const report = existsSync(cwd) ? readBugReport(cwd, currentId ?? readLogVersion(cwd)) : null;
  const open = report?.open ?? 0;
  const note = report?.note ?? null;
  return {
    name,
    title: readTitle(cwd, prompt),
    path: cwd,
    url,
    prompt,
    versions: visible.map((version) => ({
      id: version.id,
      message: version.message,
      thumbnail: readThumb(cwd, version.id),
      at: version.at,
      current: version.id === currentId,
    })),
    progress: note ?? (url ? "The app is running." : "The app is saved."),
    bugs: open,
    bugNote: note,
    ready: open === 0,
    stuck: report?.stuck ?? false,
    details: report?.details ?? [],
  };
}

export async function createStudioApp(prompt: string): Promise<StudioApp> {
  const name = slug(prompt);
  const cwd = path.join(appsRoot(), name);
  mkdirSync(cwd, { recursive: true });
  const title = humanTitle(prompt);
  scaffoldApp(cwd, title);
  mkdirSync(path.dirname(titlePath(cwd)), { recursive: true });
  writeFileSync(titlePath(cwd), `${title}\n`);
  initRepo(cwd);
  await runStudioTeam(cwd, prompt);
  if (!existsSync(path.join(cwd, "app", "page.tsx"))) {
    const page = await askModel(pagePrompt(prompt, null));
    writePage(cwd, page);
  }
  const sha = commitAll(cwd, prompt.slice(0, 72));
  install(cwd);
  setLogVersion(cwd, sha);
  const started = await startApp(name, cwd, sha);
  startWatch(name, cwd);
  await scanAndHeal(cwd);
  captureThumb(cwd, sha, started.url);
  running.set(name, started);
  const app = snapshot(name, cwd, prompt, started.url);
  remember(app);
  return app;
}

export async function iterateStudioApp(name: string, change: string): Promise<StudioApp> {
  const cwd = path.join(appsRoot(), name);
  const page = await askModel(pagePrompt(change, readPage(cwd)));
  writePage(cwd, page);
  const sha = commitAll(cwd, change.slice(0, 72));
  setLogVersion(cwd, sha);
  startWatch(name, cwd);
  await scanAndHeal(cwd);
  const current = running.get(name);
  const url = current?.url ?? null;
  if (url) captureThumb(cwd, sha, url);
  const saved = readState().find((item) => item.name === name);
  const app = snapshot(name, cwd, saved?.prompt ?? change, url);
  remember(app);
  return app;
}

export async function revertStudioApp(name: string, sha: string): Promise<StudioApp> {
  const cwd = path.join(appsRoot(), name);
  revertTo(cwd, sha);
  const head = listVersions(cwd)[0]?.id;
  if (head) setLogVersion(cwd, head);
  startWatch(name, cwd);
  const url = running.get(name)?.url ?? null;
  if (url && head) captureThumb(cwd, head, url);
  const saved = readState().find((item) => item.name === name);
  const app = snapshot(name, cwd, saved?.prompt ?? `Revert to ${sha}`, url);
  remember(app);
  return app;
}

export function listStudioApps(): StudioApp[] {
  return readState().map((item) =>
    snapshot(item.name, item.path, item.prompt, running.get(item.name)?.url ?? item.url),
  );
}

async function alreadyUp(url: string): Promise<boolean> {
  try {
    await fetch(url);
    return true;
  } catch {
    return false;
  }
}

/** Restarts apps that were running, so they come back after login. */
export async function restoreStudioApps(): Promise<void> {
  for (const item of readState()) {
    if (!item.url || running.has(item.name) || !existsSync(item.path)) continue;
    // A second desktop window must not start the same app again.
    if (await alreadyUp(item.url)) {
      startWatch(item.name, item.path);
      running.set(item.name, { name: item.name, url: item.url, child: null });
      continue;
    }
    const version = listVersions(item.path)[0]?.id ?? "live";
    const started = await startApp(item.name, item.path, version);
    startWatch(item.name, item.path);
    running.set(item.name, started);
    remember(snapshot(item.name, item.path, item.prompt, started.url));
  }
}

export function runningStudioApps(): { name: string; url: string }[] {
  return [...running.values()].map((item) => ({ name: item.name, url: item.url }));
}
