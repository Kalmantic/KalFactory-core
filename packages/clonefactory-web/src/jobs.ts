import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";

import { releaseDomain } from "./limits.js";
import { lastHardware, workerOnline } from "./pairing.js";
import { jobDir } from "./paths.js";
import { listRuns, writeRun } from "./store.js";
import type { RunRecord, WorkerHardware } from "./types.js";

function badgeOf(
  hardware: WorkerHardware | null,
): Pick<RunRecord, "badge" | "workerMachine" | "localTest"> {
  if (!hardware) return { badge: null, workerMachine: null, localTest: false };
  return {
    badge: hardware.badge,
    workerMachine: hardware.machine,
    localTest: hardware.localTest,
  };
}

/** Create a job. The front never clones. A waiting job is stored for email later. */
export function createJob(input: {
  url: string;
  note: string;
  companySite: string;
  email: string;
  domain: string;
}): RunRecord {
  const id = randomBytes(6).toString("hex");
  const token = randomBytes(24).toString("hex");
  const online = workerOnline();
  const hardware = lastHardware();
  const run: RunRecord = {
    id,
    token,
    url: input.url,
    note: input.note,
    companySite: input.companySite,
    email: input.email,
    domain: input.domain,
    screen: online ? "build" : "busy",
    status: online ? "queued" : "waiting",
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    members: [],
    pages: [],
    previewHtml: "",
    previewUrl: null,
    matches: [],
    estimate: null,
    requestSaved: !online,
    provider: "",
    ...badgeOf(hardware),
  };
  mkdirSync(jobDir(id), { recursive: true });
  writeRun(run);
  return run;
}

/** Give the next waiting or queued job to the worker. */
export function claimJob(): RunRecord | null {
  const next = listRuns().find((run) => run.status === "queued" || run.status === "waiting");
  if (!next) return null;
  next.status = "running";
  next.screen = "build";
  writeRun(next);
  return next;
}

/** Keep the CEO fields. Take stage updates from the worker. */
export function applyWorkerRun(incoming: RunRecord): RunRecord | null {
  const current = listRuns().find((run) => run.id === incoming.id);
  if (!current) return null;
  const hardware = lastHardware();
  const keepScreen = current.screen === "plan" || current.screen === "thanks";
  let screen = incoming.screen;
  if (keepScreen) screen = current.screen;
  else if (incoming.screen === "busy") screen = "build";
  const next: RunRecord = {
    ...current,
    members: incoming.members,
    pages: incoming.pages.map((page) => ({
      ...page,
      thumbnail: page.thumbnail ? `original/${page.name}.png` : null,
      cloneShot: page.cloneShot ? `clone/${page.name}.png` : null,
    })),
    previewHtml: incoming.previewHtml,
    previewUrl: incoming.previewHtml ? `/run/${current.token}/preview` : null,
    matches: incoming.matches,
    estimate: incoming.estimate,
    error: incoming.error,
    provider: incoming.provider,
    finishedAt: incoming.finishedAt,
    status:
      incoming.status === "queued" || incoming.status === "waiting" ? "running" : incoming.status,
    screen,
    ...badgeOf(hardware),
  };
  writeRun(next);
  // A failed run must not keep the company's one successful slot.
  if (next.status === "failed") releaseDomain(next.domain, next.id);
  return next;
}
