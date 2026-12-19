import { spawn, type ChildProcess } from "node:child_process";
import { openSync } from "node:fs";
import { createServer } from "node:net";

import { serverLogPath, setLogVersion } from "./logs.js";
import { ensureWatchFiles } from "./watch-files.js";

export interface RunningApp {
  name: string;
  url: string;
  child: ChildProcess | null;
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
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      const html = await response.text();
      // Next shows this until error.tsx exists and the first compile finishes.
      if (html.includes("missing required error components")) continue;
      // A 500 still means the server is up. The log watch reads the error.
      return;
    } catch {
      // Next is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The app did not start. Open it in the editor and check the install.");
}

/** Starts next dev and leaves it running after the window closes. */
export async function startApp(name: string, cwd: string, version = "live"): Promise<RunningApp> {
  ensureWatchFiles(cwd);
  setLogVersion(cwd, version);
  const port = await freePort();
  const log = openSync(serverLogPath(cwd, version), "a");
  const child = spawn("npx", ["next", "dev", "--port", String(port), "--hostname", "127.0.0.1"], {
    cwd,
    env: process.env,
    stdio: ["ignore", log, log],
    detached: true,
  });
  child.unref();
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitFor(url);
  } catch (error) {
    child.kill();
    throw error;
  }
  return { name, url, child };
}
