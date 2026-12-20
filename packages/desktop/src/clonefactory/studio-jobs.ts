import { existsSync, readdirSync } from "node:fs";

import type { StudioApp } from "../studio/apps.js";
import { runDir, runsRoot } from "./paths.js";
import { readRun } from "./store.js";

const TAG = "CloneFactory request";

function titleOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "CloneFactory request";
  }
}

/** Studio list entries for clone jobs that live under ~/KalFactory/clonefactory/runs. */
export function listCloneFactoryJobs(): StudioApp[] {
  if (!existsSync(runsRoot())) return [];
  return readdirSync(runsRoot()).flatMap((id) => {
    const run = readRun(id);
    if (!run) return [];
    const cwd = runDir(id);
    return [
      {
        name: `clonefactory-${id}`,
        title: titleOf(run.url),
        path: cwd,
        url: run.previewUrl,
        prompt: run.url,
        versions: [],
        progress: run.status === "running" ? "The team is working" : run.status,
        bugs: 0,
        bugNote: null,
        ready: run.status === "passed",
        stuck: run.status === "failed",
        details: [TAG, run.url],
        tag: TAG,
      },
    ];
  });
}

export function findCloneFactoryJob(name: string): StudioApp | null {
  return listCloneFactoryJobs().find((job) => job.name === name) ?? null;
}
