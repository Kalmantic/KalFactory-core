import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";

import { createCloneHandlers } from "../clone/commands.js";
import { createStudioHandlers } from "./commands.js";

function home(): string {
  const fromEnv = process.env.OPENKALS_HOME?.trim();
  if (fromEnv) return fromEnv;
  return path.join(homedir(), ".openkals");
}

const handlers = { ...createStudioHandlers(), ...createCloneHandlers(home) };

const HEADERS = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

/** Local invoke for the web preview. Bound to this machine only. */
export function startStudioHttp(port: number): void {
  const server = createServer((request, response) => {
    if (request.method === "OPTIONS") {
      response.writeHead(204, HEADERS);
      response.end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/invoke") {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      void answer(Buffer.concat(chunks).toString("utf8"), response);
    });
  });
  server.listen(port, "127.0.0.1");
}

async function answer(
  raw: string,
  response: {
    writeHead: (code: number, headers: Record<string, string>) => void;
    end: (body: string) => void;
  },
): Promise<void> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("command" in parsed) ||
      typeof parsed.command !== "string"
    ) {
      response.writeHead(400, HEADERS);
      response.end(JSON.stringify({ error: "That request was not a command." }));
      return;
    }
    const handler = handlers[parsed.command];
    if (!handler) {
      response.writeHead(404, HEADERS);
      response.end(JSON.stringify({ error: "That command is not available." }));
      return;
    }
    const args =
      "args" in parsed && parsed.args && typeof parsed.args === "object" ? parsed.args : {};
    const result = await handler(args as Record<string, unknown>);
    response.writeHead(200, HEADERS);
    response.end(JSON.stringify(result ?? {}));
  } catch (error) {
    const message = error instanceof Error ? error.message : "That step stopped.";
    response.writeHead(200, HEADERS);
    response.end(JSON.stringify({ error: message }));
  }
}
