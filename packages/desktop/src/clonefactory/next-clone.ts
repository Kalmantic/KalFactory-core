import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import type { VisualPage } from "./visual.js";

export interface NextClone {
  url: string;
  close(): Promise<void>;
}

function write(root: string, relative: string, contents: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function startDir(): string {
  // Packaged desktop is CommonJS. The headless tsx worker may be ESM.
  try {
    return __dirname;
  } catch {
    return process.cwd();
  }
}

/** Walk up until a node_modules folder that holds Next is found. */
function repoModules(): string {
  const roots = [startDir(), process.cwd()];
  for (const root of roots) {
    let dir = root;
    for (let step = 0; step < 8; step += 1) {
      const candidate = path.join(dir, "node_modules");
      if (existsSync(path.join(candidate, "next"))) return candidate;
      dir = path.dirname(dir);
    }
  }
  throw new Error("Next.js is not installed.");
}

function linkModules(projectPath: string): void {
  const target = path.join(projectPath, "node_modules");
  if (existsSync(target)) return;
  symlinkSync(repoModules(), target);
}

function pageModule(name: string): string {
  return `import { readFileSync } from "node:fs";
import path from "node:path";

export default function Page() {
  const html = readFileSync(path.join(process.cwd(), "captured", ${JSON.stringify(`${name}.html`)}), "utf8");
  const css = readFileSync(path.join(process.cwd(), "captured", ${JSON.stringify(`${name}.css`)}), "utf8");
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
}
`;
}

function copyDir(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    writeFileSync(path.join(to, name), readFileSync(path.join(from, name)));
  }
}

/** Write a Next.js app that serves the captured DOM, CSS, and images. */
export function writeNextClone(projectPath: string, runRoot: string, pages: VisualPage[]): void {
  mkdirSync(projectPath, { recursive: true });
  copyDir(path.join(runRoot, "captured"), path.join(projectPath, "captured"));
  copyDir(path.join(runRoot, "assets"), path.join(projectPath, "public", "assets"));
  write(
    projectPath,
    "package.json",
    `${JSON.stringify(
      {
        name: "local-clone",
        private: true,
        scripts: { dev: "next dev", build: "next build" },
        dependencies: { next: "15.5.9", react: "19.2.3", "react-dom": "19.2.3" },
      },
      null,
      2,
    )}\n`,
  );
  write(
    projectPath,
    "next.config.mjs",
    "export default { reactStrictMode: false, devIndicators: false };\n",
  );
  write(
    projectPath,
    "app/layout.jsx",
    `export const metadata = { title: "Local clone" };
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
`,
  );
  write(
    projectPath,
    "app/health/route.js",
    `export function GET() {
  return new Response("ok");
}
`,
  );
  const first = pages[0];
  if (!first) throw new Error("No captured page to build.");
  write(projectPath, "app/page.jsx", pageModule(first.name));
  for (const page of pages.slice(1)) {
    write(projectPath, `app/${page.name}/page.jsx`, pageModule(page.name));
  }
  linkModules(projectPath);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("No local port was free."));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Next is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("The Next.js clone did not start.");
}

/** Start next dev for the clone. The first compile is part of the measured build. */
export async function serveNextClone(projectPath: string): Promise<NextClone> {
  const port = await freePort();
  const nextBin = path.join(repoModules(), "next", "dist", "bin", "next");
  const child: ChildProcess = spawn(
    process.execPath,
    [nextBin, "dev", "--port", String(port), "--hostname", "127.0.0.1"],
    { cwd: projectPath, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, stdio: "ignore" },
  );
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${url}/health`);
    await waitFor(url);
  } catch (error) {
    child.kill();
    throw error;
  }
  return {
    url,
    close: () => {
      child.kill();
      return Promise.resolve();
    },
  };
}
