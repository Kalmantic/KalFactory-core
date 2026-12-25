import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";

export interface CloneServer {
  url: string;
  close(): Promise<void>;
}

async function waitForHealth(url: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      // The server is still binding the port.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The local clone server did not answer /health.");
}

/** Starts the project server on a local port. The process dies with close(). */
export async function serveCloneProject(projectPath: string): Promise<CloneServer> {
  const port = 4400 + randomInt(1000);
  // Keep the clone up after the window closes. close() still stops it.
  const child = spawn(process.execPath, ["backend/server.mjs"], {
    cwd: projectPath,
    env: { ...process.env, PORT: String(port) },
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(url);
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
