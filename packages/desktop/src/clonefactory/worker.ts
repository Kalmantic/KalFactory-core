import { mkdirSync } from "node:fs";

import { readCloneFactoryWorker } from "../studio/prefs.js";
import { readWorkerHardware } from "./hardware.js";
import { probeFactoryModel } from "./model.js";
import { runDir } from "./paths.js";
import { runFactory } from "./pipeline.js";
import { setWorkerLink, type WorkerLink } from "./publish.js";
import { writeRun } from "./store.js";
import type { RunRecord } from "./types.js";

interface ClaimedJob {
  id: string;
  token: string;
  url: string;
  note: string;
  companySite: string;
  domain: string;
  startedAt: number;
}

let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
let current: WorkerLink | null = null;
let lastModelNote = "";

async function post(link: WorkerLink, pathname: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${link.frontUrl.replace(/\/$/, "")}${pathname}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${link.token}`,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("The front did not answer.");
  return response.json() as Promise<unknown>;
}

function textField(job: object, key: "note" | "companySite" | "domain"): string {
  if (key === "note" && "note" in job && typeof job.note === "string") return job.note;
  if (key === "companySite" && "companySite" in job && typeof job.companySite === "string") {
    return job.companySite;
  }
  if (key === "domain" && "domain" in job && typeof job.domain === "string") return job.domain;
  return "";
}

function asJob(value: unknown): ClaimedJob | null {
  if (!value || typeof value !== "object" || !("job" in value) || !value.job) return null;
  const job = value.job;
  if (!job || typeof job !== "object") return null;
  if (!("id" in job) || typeof job.id !== "string") return null;
  if (!("token" in job) || typeof job.token !== "string") return null;
  if (!("url" in job) || typeof job.url !== "string") return null;
  const startedAt =
    "startedAt" in job && typeof job.startedAt === "number" ? job.startedAt : Date.now();
  return {
    id: job.id,
    token: job.token,
    url: job.url,
    note: textField(job, "note"),
    companySite: textField(job, "companySite"),
    domain: textField(job, "domain"),
    startedAt,
  };
}

function blankRun(job: ClaimedJob): RunRecord {
  return {
    id: job.id,
    token: job.token,
    url: job.url,
    note: job.note,
    companySite: job.companySite,
    email: "",
    domain: job.domain,
    screen: "build",
    status: "running",
    error: null,
    startedAt: job.startedAt,
    finishedAt: null,
    members: [],
    pages: [],
    previewHtml: "",
    previewUrl: null,
    matches: [],
    estimate: null,
    requestSaved: false,
    provider: "",
  };
}

async function tick(): Promise<void> {
  if (!current || busy) return;
  const hardware = readWorkerHardware();
  const model = await probeFactoryModel();
  if (model.message && model.message !== lastModelNote) {
    process.stderr.write(`${model.message}\n`);
  }
  lastModelNote = model.message;
  await post(current, "/api/worker/hello", { hardware, model });
  const claimed = asJob(await post(current, "/api/worker/claim", {}));
  if (!claimed) return;
  busy = true;
  const run = blankRun(claimed);
  mkdirSync(runDir(run.id), { recursive: true });
  writeRun(run);
  try {
    await runFactory(run);
  } finally {
    busy = false;
  }
}

/** Outbound only. The Mac never opens a port for the front. */
export function startCloneFactoryWorker(link: WorkerLink): void {
  current = link;
  setWorkerLink(link);
  if (timer) return;
  const loop = () => {
    void tick().catch(() => undefined);
  };
  loop();
  timer = setInterval(loop, 2000);
}

export function stopCloneFactoryWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
  current = null;
  setWorkerLink(null);
}

export function cloneFactoryWorkerRunning(): boolean {
  return timer !== null;
}

/** Start or stop from saved Settings. Off by default. */
export function resumeCloneFactoryWorker(): void {
  const prefs = readCloneFactoryWorker();
  if (prefs.enabled && prefs.frontUrl && prefs.token) {
    startCloneFactoryWorker({ frontUrl: prefs.frontUrl, token: prefs.token });
    return;
  }
  stopCloneFactoryWorker();
}
