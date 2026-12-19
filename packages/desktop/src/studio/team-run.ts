import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ensureTeam, type RoleId } from "./personas.js";
import { teamDir } from "./personas.js";

export interface TeamMemberStatus {
  id: RoleId;
  doing: string;
  artifact: string;
  active: boolean;
}

export interface TeamStatus {
  active: RoleId | null;
  bottleneck: string;
  members: TeamMemberStatus[];
  log: string[];
}

function statusPath(): string {
  return path.join(teamDir(), "run.json");
}

function blank(): TeamStatus {
  return {
    active: null,
    bottleneck: "Your team is forming.",
    members: ensureTeam().map((persona) => ({
      id: persona.id,
      doing: persona.principle,
      artifact: "",
      active: false,
    })),
    log: [],
  };
}

export function readTeamStatus(): TeamStatus {
  if (!existsSync(statusPath())) return blank();
  const parsed: unknown = JSON.parse(readFileSync(statusPath(), "utf8"));
  if (!parsed || typeof parsed !== "object" || !("members" in parsed)) return blank();
  return parsed as TeamStatus;
}

function writeStatus(status: TeamStatus): void {
  mkdirSync(teamDir(), { recursive: true });
  writeFileSync(statusPath(), `${JSON.stringify(status, null, 2)}\n`);
}

/** Light one member and name the hold-up. */
export function markMember(id: RoleId, doing: string, bottleneck: string): void {
  const status = readTeamStatus();
  status.active = id;
  status.bottleneck = bottleneck;
  status.members = status.members.map((member) => ({
    ...member,
    active: member.id === id,
    doing: member.id === id ? doing : member.doing,
  }));
  status.log.push(`${id}: ${doing}`);
  writeStatus(status);
}

export function saveArtifact(cwd: string, id: RoleId, text: string): string {
  const dir = path.join(cwd, ".kalfactory", "team");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.md`);
  writeFileSync(file, text.endsWith("\n") ? text : `${text}\n`);
  const status = readTeamStatus();
  status.members = status.members.map((member) =>
    member.id === id ? { ...member, artifact: text } : member,
  );
  writeStatus(status);
  return file;
}

export function readArtifact(cwd: string, id: RoleId): string {
  const file = path.join(cwd, ".kalfactory", "team", `${id}.md`);
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8");
}

export function startTeamRun(): void {
  writeStatus(blank());
}
