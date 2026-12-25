import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { askModel } from "../studio/model.js";
import type { CapturedPage, CloneRun, TeamRole } from "./model.js";

function headings(pages: CapturedPage[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const page of pages) {
    for (const heading of page.headings) {
      const clean = heading.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      list.push(clean);
      if (list.length === 6) return list;
    }
  }
  return list;
}

function alternatives(pages: CapturedPage[]): string[] {
  const text = pages.map((page) => `${page.title} ${page.text ?? ""}`).join(" ");
  const found: string[] = [];
  // Names after vs or compare are the alternatives the page itself named.
  for (const match of text.matchAll(
    /\b(?:vs\.?|versus|compare(?:d)?(?:\s+with|\s+to)?)\s+([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+)?)/g,
  )) {
    const name = match[1]?.trim();
    if (name && !found.includes(name)) found.push(name);
  }
  return found;
}

/** Short stage notes. A heading dump made the research card unreadable. */
export function stageNote(role: TeamRole, run: CloneRun): string {
  const pathLine = headings(run.pages).join("; ") || "the captured path";
  const named = alternatives(run.pages);
  const versus = named.length > 0 ? named.join(", ") : "tools named on the captured pages";
  if (role.id === "researcher") {
    return [
      `Research for ${run.url}.`,
      `Category: the product on the captured pages.`,
      `Path: ${pathLine}.`,
      `Alternatives named on the site: ${versus}.`,
    ].join("\n");
  }
  if (role.id === "interviewer") {
    return [
      `Interview guide for ${run.url}.`,
      "Ask what the person did the last time they used this product.",
      "Ask what they did when the result was wrong.",
      "Simulated interview: labeled simulated. They wanted the captured path to stay clear.",
    ].join("\n");
  }
  if (role.id === "pm") {
    return [
      `Brief for ${run.url}.`,
      "Customer: a person working this product on a local clone.",
      `Keep this path: ${pathLine}.`,
      "Cut brand assets and any public account.",
    ].join("\n");
  }
  if (role.id === "architect") {
    const change = run.design?.detail ?? "the approved change";
    return [
      `Architecture for ${run.url}.`,
      "Frontend serves the captured pages and the working path.",
      "Backend answers /health and /session.",
      `One change: ${change}`,
      "The clone stays on this machine.",
    ].join("\n");
  }
  return `${role.role} note for ${run.url}.`;
}

function readable(text: string): boolean {
  const lines = text
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0);
  return lines.length > 0 && lines.length <= 8 && text.trim().length <= 600;
}

async function speak(role: TeamRole, run: CloneRun): Promise<string> {
  const fallback = stageNote(role, run);
  // Tests stay on the short card. A live run asks the chosen model first.
  if (process.env.VITEST) return fallback;
  try {
    const text = await askModel(
      `${role.prompt}\nWrite at most 6 short lines for the stage card. No sales letter.`,
    );
    if (readable(text)) return text.trim();
  } catch {
    return fallback;
  }
  // A heading dump or a sales letter made the card unreadable. Keep the short note.
  return fallback;
}

function save(run: CloneRun, role: TeamRole, text: string): void {
  role.artifact = text;
  role.doing = text.split("\n")[0] ?? role.role;
  const dir = path.join(run.projectPath, "team");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${role.id}.md`), text.endsWith("\n") ? text : `${text}\n`);
}

function hold(ms: number): Promise<void> {
  // Tests drive the same path. They do not need the on-screen pause.
  if (process.env.VITEST) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Research, interviews, and the brief run after capture. They do not wait on the person. */
export async function writeOpeningNotes(run: CloneRun, onSaved?: () => void): Promise<void> {
  const ids = ["researcher", "interviewer", "pm"] as const;
  for (const id of ids) {
    const role = run.team.find((item) => item.id === id);
    if (!role) continue;
    save(run, role, await speak(role, run));
    onSaved?.();
    // Each card stays up long enough to read before the next one lands.
    await hold(2500);
  }
}

/** The Architect writes the plan after the design pick, before the pages are built. */
export async function writePlanNote(run: CloneRun): Promise<void> {
  const role = run.team.find((item) => item.id === "architect");
  if (!role) return;
  save(run, role, await speak(role, run));
}

export function writeCheckNotes(run: CloneRun, tester: string, verifier: string): void {
  const testerRole = run.team.find((item) => item.id === "tester");
  const verifierRole = run.team.find((item) => item.id === "verifier");
  if (testerRole) save(run, testerRole, tester);
  if (verifierRole) save(run, verifierRole, verifier);
}

export function writeBuildNotes(run: CloneRun): void {
  const frontend = run.team.find((item) => item.id === "frontend");
  const backend = run.team.find((item) => item.id === "backend");
  if (frontend) save(run, frontend, "Building the local pages from the captured path.");
  if (backend) save(run, backend, "Starting the local server for the clone.");
}
