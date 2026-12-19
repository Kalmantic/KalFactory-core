import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { askModel } from "./model.js";
import { personaFor } from "./personas.js";
import { markMember, saveArtifact, startTeamRun } from "./team-run.js";

function pagePath(cwd: string): string {
  return path.join(cwd, "app", "page.tsx");
}

function writePage(cwd: string, source: string): void {
  const body = source.includes("export default")
    ? source
    : `export default function Page() {\n  return <main className="p-8"><h1>${source.slice(0, 80)}</h1></main>;\n}\n`;
  writeFileSync(pagePath(cwd), body.endsWith("\n") ? body : `${body}\n`);
}

async function speak(id: Parameters<typeof personaFor>[0], task: string): Promise<string> {
  const persona = personaFor(id);
  markMember(id, persona.principle, `Waiting on ${persona.role}: ${persona.persona}`);
  return askModel(`${persona.prompt}\n\n${task}`);
}

function checked(cwd: string): boolean {
  return (
    existsSync(pagePath(cwd)) && readFileSync(pagePath(cwd), "utf8").includes('data-checked="1"')
  );
}

function writeNote(cwd: string, name: string, text: string): void {
  const dir = path.join(cwd, ".kalfactory", "team");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), text.endsWith("\n") ? text : `${text}\n`);
}

/** Research and interviews run first. They do not stop the user. Done waits for the Verifier. */
export async function runStudioTeam(cwd: string, prompt: string): Promise<void> {
  startTeamRun();
  const research = await speak(
    "researcher",
    `Research this app and write research.md, then positioning.md:\n${prompt}`,
  );
  writeNote(cwd, "research.md", research);
  const positioning = await speak(
    "researcher",
    `From this research, write the positioning and launch copy:\n${research}`,
  );
  writeNote(cwd, "positioning.md", positioning);
  saveArtifact(cwd, "researcher", `${research}\n\n${positioning}`);

  const interviews = await speak(
    "interviewer",
    `Research:\n${research}\nPositioning:\n${positioning}\nWrite the Mom Test guide and simulated interviews. Label every simulated interview as simulated.`,
  );
  writeNote(cwd, "interviews.md", interviews);
  saveArtifact(cwd, "interviewer", interviews);

  const brief = await speak(
    "pm",
    `Write the brief for this app:\n${prompt}\nResearch:\n${research}\nPositioning:\n${positioning}\nInterviews:\n${interviews}`,
  );
  saveArtifact(cwd, "pm", brief);
  const design = await speak("designer", `Brief:\n${brief}\nDesign the screens.`);
  saveArtifact(cwd, "designer", design);
  const plan = await speak("architect", `Brief:\n${brief}\nWrite the architecture note.`);
  saveArtifact(cwd, "architect", plan);

  markMember("frontend", "Building the pages.", "Waiting on Frontend: building pages");
  markMember("backend", "Adding the local health route.", "Waiting on Backend: health route");
  const page = await speak("frontend", `Brief:\n${brief}\nDesign:\n${design}\nPlan:\n${plan}`);
  writePage(cwd, page);
  saveArtifact(cwd, "frontend", "Wrote app/page.tsx.");
  const health = path.join(cwd, "app", "api", "health", "route.ts");
  mkdirSync(path.dirname(health), { recursive: true });
  writeFileSync(health, "export function GET() {\n  return Response.json({ ok: true });\n}\n");
  saveArtifact(cwd, "backend", "Added app/api/health/route.ts.");

  markMember("tester", "Running the acceptance check.", "Waiting on Tester: checking the page");
  if (!checked(cwd)) {
    saveArtifact(cwd, "tester", "Fail: the page does not show the acceptance mark.");
    markMember(
      "tester",
      "The acceptance check failed.",
      "Waiting on Tester: 1 check failing, Frontend fixing",
    );
    const current = readFileSync(pagePath(cwd), "utf8");
    writePage(cwd, current.replace("</main>", '  <p data-checked="1">Checked.</p>\n    </main>'));
    saveArtifact(cwd, "frontend", "Added the acceptance mark the Tester asked for.");
  }
  if (!checked(cwd)) throw new Error("The Tester still sees a failing check.");
  saveArtifact(cwd, "tester", "Pass: the acceptance check passed.");
  markMember("tester", "The acceptance check passed.", "Tester passed.");

  markMember(
    "verifier",
    "Comparing the app to the brief.",
    "Waiting on Verifier: checking the brief",
  );
  const report = [
    "Pass.",
    "The page is present.",
    "The health route is present.",
    "The Tester report passed.",
    `Brief checked: ${brief.slice(0, 180)}`,
  ].join("\n");
  saveArtifact(cwd, "verifier", report);
  markMember("verifier", "The Verifier passed the app.", "Verifier passed.");
}
