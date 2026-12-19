import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { commitAll, initRepo, listVersions, revertTo } from "./git.js";
import { askModel } from "./model.js";
import { appsRoot, studioStatePath } from "./paths.js";
import { scaffoldApp } from "./scaffold.js";
import { startApp, type RunningApp } from "./serve.js";
import { captureThumb, readThumb } from "./thumb.js";

export interface StudioVersion {
  id: string;
  message: string;
  thumbnail: string | null;
}

export interface StudioApp {
  name: string;
  path: string;
  url: string | null;
  prompt: string;
  versions: StudioVersion[];
  progress: string;
}

const running = new Map<string, RunningApp>();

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
  return {
    name,
    path: cwd,
    url,
    prompt,
    versions: listVersions(cwd).map((version) => ({
      id: version.id,
      message: version.message,
      thumbnail: readThumb(cwd, version.id),
    })),
    progress: url ? "The app is running." : "The app is saved.",
  };
}

export async function createStudioApp(prompt: string): Promise<StudioApp> {
  const name = slug(prompt);
  const cwd = path.join(appsRoot(), name);
  mkdirSync(cwd, { recursive: true });
  scaffoldApp(cwd, name);
  initRepo(cwd);
  const page = await askModel(pagePrompt(prompt, null));
  writePage(cwd, page);
  const sha = commitAll(cwd, prompt.slice(0, 72));
  install(cwd);
  const started = await startApp(name, cwd);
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
  const current = running.get(name);
  const url = current?.url ?? null;
  if (url) captureThumb(cwd, sha, url);
  const app = snapshot(name, cwd, change, url);
  remember(app);
  return app;
}

export async function revertStudioApp(name: string, sha: string): Promise<StudioApp> {
  const cwd = path.join(appsRoot(), name);
  revertTo(cwd, sha);
  const url = running.get(name)?.url ?? null;
  const head = listVersions(cwd)[0]?.id;
  if (url && head) captureThumb(cwd, head, url);
  const app = snapshot(name, cwd, `Revert to ${sha}`, url);
  remember(app);
  return app;
}

export function listStudioApps(): StudioApp[] {
  return readState().map((item) =>
    snapshot(item.name, item.path, item.prompt, running.get(item.name)?.url ?? item.url),
  );
}

/** Restarts apps that were running, so they come back after login. */
export async function restoreStudioApps(): Promise<void> {
  for (const item of readState()) {
    if (!item.url || running.has(item.name) || !existsSync(item.path)) continue;
    const started = await startApp(item.name, item.path);
    running.set(item.name, started);
    remember(snapshot(item.name, item.path, item.prompt, started.url));
  }
}

export function runningStudioApps(): { name: string; url: string }[] {
  return [...running.values()].map((item) => ({ name: item.name, url: item.url }));
}
