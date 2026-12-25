import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { askModel } from "./model.js";
import { personaFor } from "./personas.js";

function notePath(cwd: string, name: string): string {
  return path.join(cwd, ".kalfactory", "team", name);
}

function readNote(cwd: string, name: string): string {
  const file = notePath(cwd, name);
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8");
}

/** Short cards the person can open. Research and interviews stay in the background. */
export function readStudioNotes(cwd: string): { research: string; interviews: string } {
  return {
    research: readNote(cwd, "research.md") || readNote(cwd, "positioning.md"),
    interviews: readNote(cwd, "interviews.md"),
  };
}

/** Real notes replace the simulated pass. The Interviewer writes what was learned. */
export async function saveInterviewNotes(cwd: string, notes: string): Promise<string> {
  const persona = personaFor("interviewer");
  const prior = readNote(cwd, "interviews.md");
  const text = await askModel(
    `${persona.prompt}\n\nThese are real interview notes. Synthesize the problems, the commitments, and what was learned. Keep the earlier guide.\nGuide:\n${prior}\nNotes:\n${notes}`,
  );
  writeFileSync(notePath(cwd, "interviews.md"), text.endsWith("\n") ? text : `${text}\n`);
  return text;
}
