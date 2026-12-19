import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { groupBugs, readBugReport, writeBugs, type BugCard } from "./bugs.js";
import { fromJsonl, fromServer, serverRecovered } from "./bug-parse.js";
import { readLogVersion, readVersionLog } from "./logs.js";
import { askModel } from "./model.js";
import { personaFor } from "./personas.js";
import { setLogHold } from "./bottleneck.js";
import { markMember } from "./team-run.js";

const watching = new Map<string, ReturnType<typeof setInterval>>();
const busy = new Set<string>();

function pageFile(cwd: string, bug: BugCard): string {
  if (bug.file) return path.join(cwd, bug.file);
  return path.join(cwd, "app", "page.tsx");
}

function roleFor(bug: BugCard): "frontend" | "backend" {
  if (bug.file?.includes("/api/") || bug.where === "the local API") return "backend";
  return "frontend";
}

async function fixBug(cwd: string, bug: BugCard): Promise<void> {
  const role = roleFor(bug);
  const persona = personaFor(role);
  // Do not rewrite a page when the log never named the file.
  if (!bug.file) throw new Error("The log did not name the file.");
  const file = pageFile(cwd, bug);
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  markMember(role, `Fixing ${bug.where}.`, `Waiting on ${persona.role}: ${bug.what}`);
  const next = await askModel(
    `${persona.prompt}\n\nFix this bug. Return only the full file contents.\nFile: ${bug.file ?? "app/page.tsx"}\nLine: ${bug.line ?? "unknown"}\nWhat broke: ${bug.what}\nCurrent file:\n${current}`,
  );
  const checked = current.includes('data-checked="1"') && !next.includes('data-checked="1"');
  const body = checked
    ? next.replace("</main>", '  <p data-checked="1">Checked.</p>\n    </main>')
    : next;
  writeFileSync(file, body.endsWith("\n") ? body : `${body}\n`);
}

function logBytes(cwd: string, version: string): number {
  const names = ["server.log", "browser.jsonl", "network.jsonl"];
  return names.reduce((sum, name) => sum + readVersionLog(cwd, version, name).length, 0);
}

function newErrors(cwd: string, version: string, before: number): boolean {
  const server = readVersionLog(cwd, version, "server.log");
  const browser = readVersionLog(cwd, version, "browser.jsonl");
  const network = readVersionLog(cwd, version, "network.jsonl");
  const fresh = `${server}${browser}${network}`.slice(before);
  return (
    fromServer(fresh).length > 0 ||
    fromJsonl(fresh, "console").length > 0 ||
    fromJsonl(fresh, "network").length > 0
  );
}

function closeRecovered(cwd: string, version: string, bugs: BugCard[]): void {
  if (!serverRecovered(readVersionLog(cwd, version, "server.log"))) return;
  for (const bug of bugs) {
    if (bug.status === "open" && bug.id.startsWith("server|")) bug.status = "fixed";
  }
}

async function healOpen(cwd: string, version: string): Promise<string | null> {
  const bugs = groupBugs(cwd, version);
  let note: string | null = readBugReport(cwd, version).note;
  for (const bug of bugs) {
    if (bug.status !== "open") continue;
    markMember("tester", bug.what, `Waiting on Tester: ${bug.what}`);
    bug.attempts += 1;
    const before = logBytes(cwd, version);
    try {
      await fixBug(cwd, bug);
    } catch {
      bug.status = bug.attempts >= 2 ? "stuck" : "open";
      continue;
    }
    markMember("verifier", `Rechecking ${bug.where}.`, `Waiting on Verifier: ${bug.where}`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    if (
      !newErrors(cwd, version, before) ||
      serverRecovered(readVersionLog(cwd, version, "server.log"))
    ) {
      bug.status = "fixed";
      note = `Found and fixed a crash on ${bug.where}.`;
    } else if (bug.attempts >= 2) {
      bug.status = "stuck";
    }
  }
  closeRecovered(cwd, version, bugs);
  if (bugs.some((bug) => bug.status === "open" || bug.status === "stuck")) {
    note = bugs.some((bug) => bug.status === "stuck") ? note : null;
  }
  writeBugs(cwd, version, bugs, note);
  return note;
}

/** Scan the last run, group new errors, and let the developers fix them. */
export async function scanAndHeal(cwd: string): Promise<void> {
  const version = readLogVersion(cwd);
  const bugs = groupBugs(cwd, version);
  closeRecovered(cwd, version, bugs);
  writeBugs(cwd, version, bugs, readBugReport(cwd, version).note);
  if (bugs.some((bug) => bug.status === "open")) await healOpen(cwd, version);
  setLogHold(logHoldLine(cwd));
}

export function startWatch(name: string, cwd: string): void {
  if (watching.has(name)) return;
  const timer = setInterval(() => {
    if (busy.has(name)) return;
    busy.add(name);
    void scanAndHeal(cwd).finally(() => busy.delete(name));
  }, 2000);
  watching.set(name, timer);
}

export function logHoldLine(cwd: string): string | null {
  const report = readBugReport(cwd);
  if (report.stuck) {
    const bug = report.bugs.find((item) => item.status === "stuck");
    return bug ? `Waiting on you: ${bug.what}` : "Waiting on you: a bug is stuck";
  }
  if (report.open > 0) {
    const bug = report.bugs.find((item) => item.status === "open");
    return bug ? `Waiting on Tester: ${bug.what}` : "Waiting on Tester: reading the logs";
  }
  return report.note;
}
