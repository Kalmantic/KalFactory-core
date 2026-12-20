import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { CapturedPage } from "../../desktop/src/clone/model.js";
import type { RoleId } from "../../desktop/src/studio/personas.js";
import {
  buildProject,
  chooseDesignChange,
  ensureTeam,
  groupBugs,
  markMember,
  personaFor,
  probeSite,
  saveArtifact,
  serveCloneProject,
  setLogVersion,
  setupProject,
  startTeamRun,
  teamFor,
  verifyClone,
} from "./desktop.js";
import { crawlPublicSite } from "./crawl.js";
import { buildEstimate, estimateMarkdown } from "./estimate.js";
import { blankMembers, finishMember, lightMember, STAGE_NOTES } from "./members.js";
import { askFactoryModel, calmError } from "./model.js";
import { runDir } from "./paths.js";
import { writeRun, writeRunFile } from "./store.js";
import type { PreviewPage, RunRecord } from "./types.js";

function thumbsOf(pages: CapturedPage[]): PreviewPage[] {
  return pages.map((page) => ({
    name: page.name,
    title: page.title,
    url: page.url,
    thumbnail: page.screenshot,
  }));
}

function hold(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 1200));
}

function previewFrom(pages: CapturedPage[]): string {
  const sections = pages
    .map(
      (page) =>
        `<section><h1>${page.title}</h1>${page.headings.map((h) => `<h2>${h}</h2>`).join("")}</section>`,
    )
    .join("");
  return `<!doctype html><html><body><p>Local clone preview. Not for publishing.</p>${sections}</body></html>`;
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

/** Runs the public crawl, the nine-person team, the clone build, and the estimate. */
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
    const crawled = await crawlPublicSite(run.id, run.url, root, (pages) => {
      run.pages = thumbsOf(pages);
      run.previewHtml = previewFrom(pages);
      writeRun(run);
    });
    if (crawled.pages.length === 0) throw new Error("No public pages could be captured.");
    const pages = crawled.pages;
    const design = keepDesign(pages);
    const team = teamFor(run.url, pages, design);
    const facts = pages.map((page) => `${page.title}: ${page.headings.join("; ")}`).join("\n");

    const research = await speak(
      run,
      "researcher",
      `Research these public pages:\n${facts}\nNote: ${run.note}`,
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
      `Brief:\n${brief}\nDesign the screens from the captured pages.`,
    );
    saveArtifact(root, "designer", designNote);
    run.members = finishMember(run.members, "designer", designNote);
    writeRun(run);

    const plan = await speak(
      run,
      "architect",
      `Brief:\n${brief}\nWrite the architecture note and effort for each page.`,
    );
    saveArtifact(root, "architect", plan);
    run.members = finishMember(run.members, "architect", plan);
    writeRun(run);

    run.members = lightMember(run.members, "frontend", STAGE_NOTES.frontend);
    writeRun(run);
    await hold();
    const projectPath = path.join(root, "project");
    setupProject(projectPath, run.url);
    buildProject(projectPath, run.url, pages, design, team);
    const frontendNote = "Wrote the local pages from the captured public headings.";
    saveArtifact(root, "frontend", frontendNote);
    run.members = finishMember(run.members, "frontend", frontendNote);
    run.previewHtml = readFileSync(path.join(projectPath, "frontend", "index.html"), "utf8");
    writeRun(run);

    run.members = lightMember(run.members, "backend", STAGE_NOTES.backend);
    writeRun(run);
    await hold();
    const backendNote = "Added the local server with /health and /session.";
    saveArtifact(root, "backend", backendNote);
    run.members = finishMember(run.members, "backend", backendNote);
    writeRun(run);

    setLogVersion(projectPath, "clone");
    const server = await serveCloneProject(projectPath);
    try {
      run.members = lightMember(run.members, "tester", STAGE_NOTES.tester);
      writeRun(run);
      await hold();
      const health = await fetch(`${server.url}/health`);
      const testerNote = health.ok
        ? "Pass: the local clone answered /health."
        : "The local clone did not answer.";
      saveArtifact(root, "tester", testerNote);
      if (!health.ok) throw new Error("The Tester could not open the local clone.");
      run.members = finishMember(run.members, "tester", testerNote);
      writeRun(run);
      groupBugs(projectPath, "clone");

      run.members = lightMember(run.members, "verifier", STAGE_NOTES.verifier);
      writeRun(run);
      await hold();
      const shots = new Map<string, Buffer>();
      for (const page of pages) {
        if (page.screenshot) shots.set(page.screenshot, readFileSync(page.screenshot));
      }
      const verified = await verifyClone({
        root,
        id: run.id,
        pages,
        design,
        server,
        browser: crawled.browser,
        originals: shots,
      });
      saveArtifact(root, "verifier", verified.report);
      if (!verified.passed) throw new Error(verified.report);
      run.members = finishMember(run.members, "verifier", verified.report);
    } finally {
      await server.close();
      await crawled.browser.close();
    }

    run.finishedAt = Date.now();
    run.estimate = buildEstimate({
      pages,
      thumbs: thumbsOf(pages),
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
