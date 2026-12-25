import type { LineDesign, LinePage, LineRole, LineRun } from "./preview";

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function pages(value: unknown): LinePage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    const title = "title" in item && typeof item.title === "string" ? item.title : item.name;
    const loggedIn = "loggedIn" in item && item.loggedIn === true;
    const screenshot =
      "screenshot" in item && typeof item.screenshot === "string" ? item.screenshot : null;
    return [{ name: item.name, title, loggedIn, screenshot }];
  });
}

function design(value: unknown): LineDesign | null {
  if (!value || typeof value !== "object") return null;
  if (!("title" in value) || typeof value.title !== "string") return null;
  if (!("reason" in value) || typeof value.reason !== "string") return null;
  if (!("detail" in value) || typeof value.detail !== "string") return null;
  const options = "options" in value && Array.isArray(value.options) ? value.options : [];
  const selectedId =
    "selectedId" in value && typeof value.selectedId === "string" ? value.selectedId : null;
  return {
    title: value.title,
    reason: value.reason,
    detail: value.detail,
    options: options.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      if (!("id" in item) || typeof item.id !== "string") return [];
      if (!("title" in item) || typeof item.title !== "string") return [];
      if (!("rationale" in item) || typeof item.rationale !== "string") return [];
      if (!("detail" in item) || typeof item.detail !== "string") return [];
      const after = "after" in item && typeof item.after === "string" ? item.after : null;
      return [
        { id: item.id, title: item.title, rationale: item.rationale, detail: item.detail, after },
      ];
    }),
    selectedId,
  };
}

function roleId(value: string): LineRole["id"] | null {
  if (
    value === "researcher" ||
    value === "interviewer" ||
    value === "pm" ||
    value === "designer" ||
    value === "architect" ||
    value === "frontend" ||
    value === "backend" ||
    value === "tester" ||
    value === "verifier"
  ) {
    return value;
  }
  return null;
}

function team(value: unknown): LineRole[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    const id = roleId(item.id);
    if (!id) return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    if (!("role" in item) || typeof item.role !== "string") return [];
    if (!("prompt" in item) || typeof item.prompt !== "string") return [];
    const doing = "doing" in item && typeof item.doing === "string" ? item.doing : undefined;
    const artifact =
      "artifact" in item && typeof item.artifact === "string" ? item.artifact : undefined;
    return [
      {
        id,
        name: item.name,
        role: item.role,
        prompt: item.prompt,
        doing,
        artifact,
      },
    ];
  });
}

const STAGES = ["setup", "login", "capture", "design", "build", "verify", "done"] as const;
const STATUSES = ["running", "paused", "passed", "failed"] as const;
const CHECKPOINTS = ["login", "design", "verify", "blocked"] as const;

function compares(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    const original = "original" in item && typeof item.original === "string" ? item.original : "";
    const clone = "clone" in item && typeof item.clone === "string" ? item.clone : "";
    const delta = "delta" in item && typeof item.delta === "number" ? item.delta : null;
    return [{ name: item.name, original, clone, delta }];
  });
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (typeof value !== "string") return null;
  return allowed.find((item) => item === value) ?? null;
}

function read(run: object, key: string): unknown {
  if (!(key in run)) return undefined;
  return Reflect.get(run, key);
}

/** IPC returns JSON. This keeps the screen on the fields it renders. */
export function parseLineRun(value: unknown): LineRun | null {
  if (!value || typeof value !== "object" || !("run" in value)) return null;
  const run = value.run;
  if (!run || typeof run !== "object") return null;
  const id = text(read(run, "id"));
  const url = text(read(run, "url"));
  const stage = oneOf(read(run, "stage"), STAGES);
  const status = oneOf(read(run, "status"), STATUSES);
  if (!id || !url || !stage || !status) return null;
  return {
    id,
    url,
    stage,
    status,
    checkpoint: oneOf(read(run, "checkpoint"), CHECKPOINTS),
    pause: text(read(run, "pause")),
    pages: pages(read(run, "pages")),
    design: design(read(run, "design")),
    team: team(read(run, "team")),
    compares: compares(read(run, "compares")),
    report: text(read(run, "report")),
    error: text(read(run, "error")),
    bugUrl: text(read(run, "bugUrl")),
    localUrl: text(read(run, "localUrl")),
  };
}
