import { createServer } from "node:net";

// The tests run in parallel and each releases its port before its daemon binds it. Ports the
// OS hands out for port 0 come from a narrow range in sequence, so two tests checking at
// nearly the same moment got the same one, and one daemon answered the other's test. A random
// port from a wide range that is free right now makes that collision vanishingly rare.
const LOW = 20_000;
const HIGH = 45_000;
const ATTEMPTS = 50;

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * A TCP port that is free now, chosen at random from a wide range so tests running in
 * parallel do not pick the same one.
 */
export async function getAvailablePort(): Promise<number> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const port = LOW + Math.floor(Math.random() * (HIGH - LOW));
    if (await isFree(port)) return port;
  }
  throw new Error("Failed to find an available TCP port");
}
