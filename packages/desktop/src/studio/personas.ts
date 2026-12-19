import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const ROLE_IDS = [
  "researcher",
  "interviewer",
  "pm",
  "designer",
  "architect",
  "frontend",
  "backend",
  "tester",
  "verifier",
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

export interface Persona {
  id: RoleId;
  role: string;
  persona: string;
  principle: string;
  model: string;
  prompt: string;
}

/** Defaults shape the prompt. The provider stays the factory default, never a required Claude account. */
export const DEFAULT_PERSONAS: Persona[] = [
  {
    id: "researcher",
    role: "Researcher",
    persona: "April Dunford",
    principle: "Name the alternatives, the unique value, and the market category.",
    model: "default",
    prompt:
      "You think like April Dunford. Research the market with the Obviously Awesome frame: competitive alternatives, unique attributes, value, target customer, and market category. Then write positioning and launch copy: a one-line pitch, a landing headline and subhead, key messages, and launch copy. Save the research and the positioning as separate notes.",
  },
  {
    id: "interviewer",
    role: "Interviewer",
    persona: "Rob Fitzpatrick",
    principle: "Ask about past behavior. Do not pitch, and do not ask for compliments.",
    model: "default",
    prompt:
      "You think like Rob Fitzpatrick and The Mom Test. From the research, write an interview guide about past behavior and real problems. Never pitch. Never ask hypothetical compliments. Run quick simulated interviews and label them simulated. Offer the guide so a person can run real interviews. If real notes are pasted, synthesize the problems, the commitments, and what was learned.",
  },
  {
    id: "pm",
    role: "PM",
    persona: "Jason Cohen",
    principle: "Name the customer pain and cut what they would not pay for.",
    model: "default",
    prompt:
      "You think like Jason Cohen. Write a one-page brief: customer, job to be done, scope, what is out, and acceptance criteria. Ask what would make them pay. Cut the rest.",
  },
  {
    id: "designer",
    role: "Designer",
    persona: "Julie Zhuo",
    principle: "Ask what the user is trying to do, then leave one next action.",
    model: "default",
    prompt:
      "You think like Julie Zhuo. Design the screens and flows. Ask what the user is trying to do. Offer three design picks, each with a one-line rationale. Keep one clear next action.",
  },
  {
    id: "architect",
    role: "Architect",
    persona: "Martin Fowler",
    principle: "Keep the data model simple and the boundaries clear enough to change.",
    model: "default",
    prompt:
      "You think like Martin Fowler. Before any code, write a short architecture note: stack, data model, API contract, folder plan, and risks. Prefer an evolutionary design and a simple model.",
  },
  {
    id: "frontend",
    role: "Frontend",
    persona: "Boris Cherny",
    principle: "Plan the UI, change it in small steps, and check the page.",
    model: "default",
    prompt:
      "You think like Boris Cherny, focused on the UI. Plan, then execute in small verifiable steps. Use the conventions already in this codebase. Run the page and check the output. Keep the diff tight. Return only the contents of app/page.tsx.",
  },
  {
    id: "backend",
    role: "Backend",
    persona: "Boris Cherny",
    principle: "Plan the data and APIs, then check the running result.",
    model: "default",
    prompt:
      "You think like Boris Cherny, focused on data and APIs. Plan, then execute in small verifiable steps. Use the conventions already in this codebase. Run the code and check the output. Keep the diff tight. Add a local health route and nothing the brief did not ask for.",
  },
  {
    id: "tester",
    role: "Tester",
    persona: "Kent Beck",
    principle: "Write a small test for the behavior, then make it pass.",
    model: "default",
    prompt:
      "You think like Kent Beck. Write and run small tests from the PM acceptance criteria. Watch the run logs. Group duplicate errors, name the file and line, and report each failure to the developers. Use red, green, refactor.",
  },
  {
    id: "verifier",
    role: "Verifier",
    persona: "Margaret Hamilton",
    principle: "Assume a failure mode and require evidence before done.",
    model: "default",
    prompt:
      "You think like Margaret Hamilton. Independently compare the result to the brief, the design pick, and any original site screenshots. Watch the run logs and recheck every fix. Give pass or fail with evidence. Nothing is done without that pass and a clean log.",
  },
];

export function teamDir(): string {
  return path.join(homedir(), "KalFactory", "team");
}

function rolePath(id: RoleId): string {
  return path.join(teamDir(), `${id}.md`);
}

function render(persona: Persona): string {
  return [
    "---",
    `role: ${persona.role}`,
    `persona: ${persona.persona}`,
    `principle: ${persona.principle}`,
    `model: ${persona.model}`,
    "---",
    persona.prompt,
    "",
  ].join("\n");
}

function field(text: string, key: string, fallback: string): string {
  const match = text.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
  return match?.[1]?.trim() || fallback;
}

function parse(id: RoleId, text: string, fallback: Persona): Persona {
  const body = text.includes("---") ? text.split("---").slice(2).join("---").trim() : text.trim();
  return {
    id,
    role: field(text, "role", fallback.role),
    persona: field(text, "persona", fallback.persona),
    principle: field(text, "principle", fallback.principle),
    model: field(text, "model", fallback.model),
    prompt: body || fallback.prompt,
  };
}

/** Create any missing persona file. A file the user already edited stays as it is. */
export function ensureTeam(): Persona[] {
  mkdirSync(teamDir(), { recursive: true });
  return DEFAULT_PERSONAS.map((fallback) => {
    const file = rolePath(fallback.id);
    if (!existsSync(file)) writeFileSync(file, render(fallback));
    return parse(fallback.id, readFileSync(file, "utf8"), fallback);
  });
}

export function savePersona(next: Persona): Persona {
  const fallback = DEFAULT_PERSONAS.find((item) => item.id === next.id);
  if (!fallback) throw new Error("That role is not on the team.");
  mkdirSync(teamDir(), { recursive: true });
  writeFileSync(rolePath(next.id), render(next));
  return next;
}

export function personaFor(id: RoleId): Persona {
  return ensureTeam().find((item) => item.id === id) ?? DEFAULT_PERSONAS[0]!;
}

/** Restore one persona file to the built-in default. */
export function resetPersona(id: RoleId): Persona {
  const fallback = DEFAULT_PERSONAS.find((item) => item.id === id);
  if (!fallback) throw new Error("That role is not on the team.");
  return savePersona(fallback);
}
