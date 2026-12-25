import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import type { CapturedPage, DesignChange, SignupIdentity, TeamRole } from "./model.js";
import { specMarkdown } from "./team.js";

export function createIdentity(): SignupIdentity {
  return {
    email: `clone.${randomBytes(4).toString("hex")}@example.com`,
    password: randomBytes(12).toString("base64url"),
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, encoding: "utf8" });
}

export function setupProject(projectPath: string, url: string): void {
  mkdirSync(path.join(projectPath, "frontend"), { recursive: true });
  mkdirSync(path.join(projectPath, "backend"), { recursive: true });
  mkdirSync(path.join(projectPath, "team"), { recursive: true });
  writeFileSync(
    path.join(projectPath, "README.md"),
    `# Local clone\n\nLearning clone of ${url}.\n\nThis folder stays on this machine. Do not publish the original brand assets.\n`,
  );
  writeFileSync(
    path.join(projectPath, "package.json"),
    `${JSON.stringify({ name: "local-clone", private: true, type: "module" }, null, 2)}\n`,
  );
  writeFileSync(path.join(projectPath, ".gitignore"), "identity.json\n");
  writeFileSync(
    path.join(projectPath, "frontend", "index.html"),
    "<!doctype html><title>Clone</title>\n",
  );
  writeFileSync(path.join(projectPath, "backend", "server.mjs"), serverSource());
  git(projectPath, ["init"]);
  git(projectPath, ["config", "user.email", "clone@localhost"]);
  git(projectPath, ["config", "user.name", "KalFactory"]);
  git(projectPath, ["add", "."]);
  git(projectPath, ["commit", "-m", "Start a local clone"]);
}

export function writeIdentity(projectPath: string, identity: SignupIdentity): void {
  const file = path.join(projectPath, "identity.json");
  writeFileSync(file, `${JSON.stringify(identity)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function readIdentity(projectPath: string): SignupIdentity | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(projectPath, "identity.json"), "utf8"),
    );
    if (!parsed || typeof parsed !== "object") return null;
    if (!("email" in parsed) || typeof parsed.email !== "string") return null;
    if (!("password" in parsed) || typeof parsed.password !== "string") return null;
    return { email: parsed.email, password: parsed.password };
  } catch {
    return null;
  }
}

function pageHtml(pages: CapturedPage[], design: DesignChange): string {
  const sections = pages
    .map((page) => {
      const headings = page.headings.map((heading) => `<h2>${escapeHtml(heading)}</h2>`).join("");
      return `<section><h1>${escapeHtml(page.title || page.name)}</h1>${headings}</section>`;
    })
    .join("");
  const vague = design.title.startsWith("Say what");
  const buttons = pages[0]?.buttons ?? [];
  const primary = vague
    ? "Create your account"
    : (buttons.find((label) => /request a demo|get started|sign up|upload/i.test(label)) ??
      buttons.find(
        (label) =>
          !label.includes("\n") &&
          label.trim().length > 0 &&
          label.trim().length <= 32 &&
          !/read more|solutions|resources|stories|company/i.test(label),
      ) ??
      "Continue");
  const button = `<button>${escapeHtml(primary.split("\n")[0] ?? primary)}</button>`;
  // Plain layout keeps the local page readable beside the original.
  const style =
    "<style>body{font:16px/1.45 sans-serif;margin:32px;max-width:960px;color:#161616;background:#fff}h1{font-size:28px}h2{font-size:20px;margin-top:28px}button{font:inherit;padding:8px 14px}</style>";
  return `<!doctype html><html><head><meta charset="utf-8"><title>Local clone</title>${style}</head><body><p>Local learning clone. Not for publishing.</p>${sections}${button}<p data-change="1">${escapeHtml(design.detail)}</p></body></html>\n`;
}

function serverSource(): string {
  return `import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? "4317");
createServer((req, res) => {
  if (req.url === "/health") {
    res.end("ok");
    return;
  }
  if (req.url === "/session" && req.method === "POST") {
    res.setHeader("set-cookie", "clone=1; Path=/");
    res.end("ok");
    return;
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(readFileSync(join(root, "../frontend/index.html")));
}).listen(port, "127.0.0.1");
`;
}

export function buildProject(
  projectPath: string,
  url: string,
  pages: CapturedPage[],
  design: DesignChange,
  team: TeamRole[],
): void {
  writeFileSync(path.join(projectPath, "frontend", "index.html"), pageHtml(pages, design));
  writeFileSync(path.join(projectPath, "backend", "server.mjs"), serverSource());
  writeFileSync(path.join(projectPath, "SPEC.md"), specMarkdown(url, pages, design));
  for (const role of team) {
    // Keep the note the role already wrote. The prompt alone is not the work.
    const note = role.artifact?.trim() ? role.artifact : role.prompt;
    writeFileSync(
      path.join(projectPath, "team", `${role.id}.md`),
      `# ${role.name}\n\n${role.role}\n\n${note}\n`,
    );
  }
  git(projectPath, ["add", "."]);
  git(projectPath, ["commit", "-m", "Build the local clone", "--allow-empty"]);
}

export function repairProject(
  projectPath: string,
  design: DesignChange,
  headings: readonly string[],
): void {
  const file = path.join(projectPath, "frontend", "index.html");
  let html = readFileSync(file, "utf8");
  if (!html.includes('data-change="1"')) {
    html = html.replace("</body>", `<p data-change="1">${escapeHtml(design.detail)}</p></body>`);
  }
  for (const heading of headings) {
    if (!html.includes(escapeHtml(heading))) {
      html = html.replace("</body>", `<h2>${escapeHtml(heading)}</h2></body>`);
    }
  }
  writeFileSync(file, html);
}
