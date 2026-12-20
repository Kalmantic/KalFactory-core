import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { CapturedPage } from "../clone/model.js";
import type { RoleId } from "../studio/personas.js";
import {
  buildProject,
  chooseDesignChange,
  ensureTeam,
  groupBugs,
  markMember,
  personaFor,
  pixelDelta,
  probeSite,
  saveArtifact,
  setLogVersion,
  setupProject,
  startTeamRun,
  teamFor,
} from "./desktop.js";
import { crawlPublicSite } from "./crawl.js";
import { buildEstimate, estimateMarkdown } from "./estimate.js";
import { blankMembers, finishMember, lightMember, STAGE_NOTES } from "./members.js";
import { askFactoryModel, calmError } from "./model.js";
import { namePage } from "./names.js";
import { serveNextClone, writeNextClone, type NextClone } from "./next-clone.js";
import { runDir } from "./paths.js";
import { writeRun, writeRunFile } from "./store.js";
import type { MatchCheck, PreviewPage, RunRecord } from "./types.js";
import type { VisualPage } from "./visual.js";

const liveClones = new Map<string, NextClone>();

export function liveCloneUrl(runId: string): string | null {
  return liveClones.get(runId)?.url ?? null;
}

function thumbsOf(pages: CapturedPage[]): PreviewPage[] {
  return pages.map((page, index) => ({
    name: page.name,
    title: namePage(page, index),
    url: page.url,
    thumbnail: page.screenshot,
    cloneShot: null,
  }));
}

function previewFrom(visuals: VisualPage[]): string {
  const first = visuals[0];
  if (!first) return "<p>The preview is still growing.</p>";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${first.css}</style></head><body>${first.html}</body></html>`;
}

async function speak(run: RunRecord, id: RoleId, task: string): Promise<string> {
  const persona = personaFor(id);
  run.members = lightMember(run.members, id, STAGE_NOTES[id]);
  writeRun(run);
  markMember(id, STAGE_NOTES[id], `Waiting on ${persona.role}: ${persona.persona}`);
  const answer = await askFactoryModel(`${persona.prompt}\n\n${task}`);
  run.provider = answer.provider;
  return answer.text;
}

function keepDesign(pages: CapturedPage[]) {
  const design = chooseDesignChange(pages);
  return {
    ...design,
    title: "Keep the original design",
    reason: "The captured pages already say what the site does.",
    detail: "Build the pages as captured.",
    selectedId: "keep",
  };
}

function matchLabel(percent: number | null): string {
  if (percent === null) return "The Verifier could not compare the pictures.";
  if (percent >= 85) return `Match check: ${percent}% — the clone is close to the original.`;
  return `Match check: ${percent}% — the Verifier marked the gaps.`;
}

async function verifyVisual(
  run: RunRecord,
  pages: CapturedPage[],
  clone: NextClone,
  browser: { screenshot(url: string): Promise<Buffer | null> },
): Promise<MatchCheck[]> {
  const matches: MatchCheck[] = [];
  for (const [index, page] of pages.entries()) {
    const route = index === 0 ? clone.url : `${clone.url}/${page.name}`;
    const shot = await browser.screenshot(route);
    const cloneFile = shot ? writeRunFile(run.id, `clone/${page.name}.png`, shot) : null;
    const original = page.screenshot ? readFileSync(page.screenshot) : null;
    const delta = original && shot ? pixelDelta(original, shot) : null;
    const matchPercent = delta === null ? null : Math.round((1 - delta) * 100);
    matches.push({
      name: page.name,
      label: namePage(page, index),
      delta,
      matchPercent,
    });
    run.pages = run.pages.map((item) =>
      item.name === page.name ? { ...item, cloneShot: cloneFile } : item,
    );
  }
  return matches;
}

/** Runs the public crawl, the nine-person team, the Next.js clone, and the estimate. */
export async function runFactory(run: RunRecord): Promise<void> {
  const root = runDir(run.id);
  mkdirSync(root, { recursive: true });
  ensureTeam();
  startTeamRun();
  run.members = blankMembers();
  run.screen = "build";
  writeRun(run);
  try {
    const probe = await probeSite(run.url);
    if (!probe.reachable) throw new Error(probe.summary);
    const crawled = await crawlPublicSite(run.id, run.url, root, (pages, visuals) => {
      run.pages = thumbsOf(pages);
      run.previewHtml = previewFrom(visuals);
      writeRun(run);
    });
    if (crawled.pages.length === 0) throw new Error("No public pages could be captured.");
    run.previewHtml = previewFrom(crawled.visuals);
    writeRun(run);
    const pages = crawled.pages;
    const design = keepDesign(pages);
    const team = teamFor(run.url, pages, design);
    const facts = pages
      .map((page, index) => `${namePage(page, index)}: ${page.headings.join("; ")}`)
      .join("\n");

    const research = await speak(
      run,
      "researcher",
      `Name each public page by what it is, such as Landing page, About page, or Lesson list. Do not use the raw document title.\n${facts}\nNote: ${run.note}`,
    );
    saveArtifact(root, "researcher", research);
    run.members = finishMember(run.members, "researcher", research);
    writeRun(run);

    const interviews = await speak(
      run,
      "interviewer",
      `Research:\n${research}\nWrite simulated interviews and label them simulated.`,
    );
    saveArtifact(root, "interviewer", interviews);
    run.members = finishMember(run.members, "interviewer", interviews);
    writeRun(run);

    const brief = await speak(
      run,
      "pm",
      `Write the brief.\nResearch:\n${research}\nPages:\n${facts}`,
    );
    saveArtifact(root, "pm", brief);
    run.members = finishMember(run.members, "pm", brief);
    writeRun(run);

    const designNote = await speak(
      run,
      "designer",
      `Brief:\n${brief}\nDesign the screens from the captured layout, type, color, and images.`,
    );
    saveArtifact(root, "designer", designNote);
    run.members = finishMember(run.members, "designer", designNote);
    writeRun(run);

    const plan = await speak(
      run,
      "architect",
      `Brief:\n${brief}\nWrite the architecture note. Name features by what was seen, such as navigation or an embedded slide deck.`,
    );
    saveArtifact(root, "architect", plan);
    run.members = finishMember(run.members, "architect", plan);
    writeRun(run);

    run.members = lightMember(run.members, "frontend", STAGE_NOTES.frontend);
    writeRun(run);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const projectPath = path.join(root, "project");
    setupProject(projectPath, run.url);
    buildProject(projectPath, run.url, pages, design, team);
    writeNextClone(projectPath, root, crawled.visuals);
    const frontendNote =
      "Built a Next.js clone from the captured layout, styles, images, and type.";
    saveArtifact(root, "frontend", frontendNote);
    run.members = finishMember(run.members, "frontend", frontendNote);
    writeRun(run);

    run.members = lightMember(run.members, "backend", STAGE_NOTES.backend);
    writeRun(run);
    const clone = await serveNextClone(projectPath);
    liveClones.set(run.id, clone);
    run.previewUrl = clone.url;
    const backendNote = "Started the Next.js clone and opened /health.";
    saveArtifact(root, "backend", backendNote);
    run.members = finishMember(run.members, "backend", backendNote);
    writeRun(run);

    setLogVersion(projectPath, "clone");
    try {
      run.members = lightMember(run.members, "tester", STAGE_NOTES.tester);
      writeRun(run);
      // Hold so the live screen can show the Tester before the checks finish.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const health = await fetch(`${clone.url}/health`);
      const home = await fetch(clone.url);
      const testerNote =
        health.ok && home.ok
          ? "Pass: the Next.js clone answered /health and the first page."
          : "The local clone did not answer.";
      saveArtifact(root, "tester", testerNote);
      if (!health.ok || !home.ok) throw new Error("The Tester could not open the local clone.");
      run.members = finishMember(run.members, "tester", testerNote);
      writeRun(run);
      groupBugs(projectPath, "clone");

      run.members = lightMember(run.members, "verifier", STAGE_NOTES.verifier);
      writeRun(run);
      const matches = await verifyVisual(run, pages, clone, crawled.browser);
      run.matches = matches;
      const report = matches
        .map((item) => `${item.label}: ${matchLabel(item.matchPercent)}`)
        .join("\n");
      saveArtifact(root, "verifier", report);
      run.members = finishMember(run.members, "verifier", report);
    } finally {
      await crawled.browser.close();
    }

    run.finishedAt = Date.now();
    run.estimate = buildEstimate({
      pages,
      features: crawled.visuals.map((page) => page.features),
      thumbs: run.pages,
      factoryMs: run.finishedAt - run.startedAt,
      unknowns: crawled.unknowns,
    });
    writeRunFile(run.id, "sample-estimate.json", `${JSON.stringify(run.estimate, null, 2)}\n`);
    writeRunFile(run.id, "sample-estimate.md", estimateMarkdown(run.estimate, run.url));
    run.status = "passed";
    run.screen = "estimate";
    run.error = null;
    writeRun(run);
  } catch (error) {
    run.status = "failed";
    run.error = calmError(error);
    run.finishedAt = Date.now();
    writeRun(run);
  }
}
