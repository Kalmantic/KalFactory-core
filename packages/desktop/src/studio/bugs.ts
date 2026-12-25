import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  fingerprint,
  fromJsonl,
  fromMain,
  fromServer,
  placeOf,
  whatOf,
  type Hit,
} from "./bug-parse.js";
import { copyMainLog, readLogVersion, readVersionLog, versionLogsDir } from "./logs.js";

export interface BugCard {
  id: string;
  what: string;
  where: string;
  when: string;
  file: string | null;
  line: number | null;
  count: number;
  detail: string;
  status: "open" | "fixed" | "stuck";
  attempts: number;
}

export interface BugReport {
  version: string;
  open: number;
  note: string | null;
  stuck: boolean;
  bugs: BugCard[];
  details: string[];
}

function bugsPath(cwd: string, version: string): string {
  return path.join(versionLogsDir(cwd, version), "bugs.json");
}

function cardFrom(hit: Hit, prior: BugCard | undefined, hint: string): BugCard {
  return {
    id: fingerprint(hit),
    what: whatOf(hit, hint),
    where: placeOf(hit.file, hit.message, hint),
    when: new Date(hit.at).toISOString(),
    file: hit.file,
    line: hit.line,
    count: 1,
    detail: hit.detail,
    // A fixed bug stays closed until the same error shows up again.
    status: prior?.status ?? "open",
    attempts: prior?.attempts ?? 0,
  };
}

function readStored(cwd: string, version: string): BugCard[] {
  const file = bugsPath(cwd, version);
  if (!existsSync(file)) return [];
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || !("bugs" in parsed) || !Array.isArray(parsed.bugs)) {
    return [];
  }
  return parsed.bugs as BugCard[];
}

/** Group duplicate log errors into plain bug cards. */
export function groupBugs(cwd: string, version = readLogVersion(cwd)): BugCard[] {
  copyMainLog(cwd, version);
  const hits = [
    ...fromServer(readVersionLog(cwd, version, "server.log")),
    ...fromJsonl(readVersionLog(cwd, version, "browser.jsonl"), "console"),
    ...fromJsonl(readVersionLog(cwd, version, "network.jsonl"), "network"),
    ...fromMain(readVersionLog(cwd, version, "main.log")).filter((hit) =>
      hit.detail.includes(path.basename(cwd)),
    ),
  ];
  const previous = readStored(cwd, version);
  const grouped = new Map<string, BugCard>();
  const hint = path.basename(cwd);
  for (const hit of hits) {
    const id = fingerprint(hit);
    const current = grouped.get(id);
    if (current) {
      current.count += 1;
      continue;
    }
    grouped.set(
      id,
      cardFrom(
        hit,
        previous.find((bug) => bug.id === id),
        hint,
      ),
    );
  }
  for (const bug of grouped.values()) {
    const prior = previous.find((item) => item.id === bug.id);
    if (prior?.status === "fixed" && bug.count > prior.count) {
      bug.status = "open";
      bug.attempts = 0;
    }
  }
  for (const prior of previous) {
    if (prior.status === "fixed" && !grouped.has(prior.id)) grouped.set(prior.id, prior);
  }
  return [...grouped.values()];
}

export function writeBugs(
  cwd: string,
  version: string,
  bugs: BugCard[],
  note: string | null,
): void {
  mkdirSync(versionLogsDir(cwd, version), { recursive: true });
  const open = bugs.filter((bug) => bug.status === "open" || bug.status === "stuck").length;
  const report: BugReport = {
    version,
    open,
    note,
    stuck: bugs.some((bug) => bug.status === "stuck"),
    bugs,
    // Keep the raw trace behind Details, even after the crash is fixed.
    details: bugs.map((bug) => bug.detail),
  };
  writeFileSync(bugsPath(cwd, version), `${JSON.stringify(report, null, 2)}\n`);
}

export function readBugReport(cwd: string, version = readLogVersion(cwd)): BugReport {
  const file = bugsPath(cwd, version);
  if (!existsSync(file)) {
    return { version, open: 0, note: null, stuck: false, bugs: [], details: [] };
  }
  return JSON.parse(readFileSync(file, "utf8")) as BugReport;
}
