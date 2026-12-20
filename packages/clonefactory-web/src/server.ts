import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cloneFactoryRoot, requestsPath, runDir } from "./paths.js";
import { runFactory } from "./pipeline.js";
import { recordRun } from "./limits.js";
import {
  handleCopy,
  handlePlan,
  handlePreview,
  handleRun,
  handleShot,
  handleStart,
  handleValidate,
  json,
  readBody,
  send,
} from "./routes.js";
import { findByToken, writeRun } from "./store.js";
import type { RunRecord } from "./types.js";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const PORT = Number(process.env.CLONEFACTORY_PORT ?? "8787");
const HOST = "127.0.0.1";

function publicFile(name: string): string | null {
  const file = path.join(PUBLIC, name);
  if (!file.startsWith(PUBLIC) || !existsSync(file)) return null;
  return readFileSync(file, "utf8");
}

function mime(name: string): string {
  if (name.endsWith(".css")) return "text/css; charset=utf-8";
  if (name.endsWith(".js")) return "text/javascript; charset=utf-8";
  return "text/html; charset=utf-8";
}

function startRun(input: {
  url: string;
  note: string;
  companySite: string;
  email: string;
  domain: string;
}): RunRecord {
  const id = randomBytes(6).toString("hex");
  const token = randomBytes(24).toString("hex");
  const run: RunRecord = {
    id,
    token,
    url: input.url,
    note: input.note,
    companySite: input.companySite,
    email: input.email,
    domain: input.domain,
    screen: "build",
    status: "running",
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    members: [],
    pages: [],
    previewHtml: "",
    estimate: null,
    requestSaved: false,
    provider: "Antigravity",
  };
  mkdirSync(runDir(id), { recursive: true });
  writeRun(run);
  recordRun(input.domain, id);
  void runFactory(run);
  return run;
}

function saveRequest(run: RunRecord): void {
  mkdirSync(cloneFactoryRoot(), { recursive: true });
  const prior = existsSync(requestsPath())
    ? (JSON.parse(readFileSync(requestsPath(), "utf8")) as unknown[])
    : [];
  prior.push({
    at: new Date().toISOString(),
    email: run.email,
    domain: run.domain,
    url: run.url,
    runId: run.id,
  });
  writeFileSync(requestsPath(), `${JSON.stringify(prior, null, 2)}\n`);
}

async function handleStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method !== "GET") return false;
  if (pathname === "/" || pathname === "/index.html") {
    send(res, 200, publicFile("index.html") ?? "", mime("index.html"));
    return true;
  }
  if (pathname === "/app.css" || pathname === "/app.js") {
    const name = pathname.slice(1);
    send(res, 200, publicFile(name) ?? "", mime(name));
    return true;
  }
  return false;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method === "GET" && pathname === "/api/copy") {
    handleCopy(res);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/validate") {
    await handleValidate(req, res);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/start") {
    await handleStart(req, res, startRun);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/plan") {
    await handlePlan(req, res);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/request") {
    const body = await readBody(req);
    const run = body.token ? findByToken(body.token) : null;
    if (!run) {
      json(res, 404, { error: "That clone is private." });
      return true;
    }
    saveRequest(run);
    run.requestSaved = true;
    run.screen = "thanks";
    writeRun(run);
    json(res, 200, { ok: true });
    return true;
  }
  return false;
}

function handlePrivate(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  if (req.method !== "GET") return false;
  const tokenMatch = pathname.match(/^\/api\/run\/([a-f0-9]+)$/);
  if (tokenMatch) {
    handleRun(res, tokenMatch[1] ?? "");
    return true;
  }
  const shotMatch = pathname.match(/^\/api\/run\/([a-f0-9]+)\/shot\/([^/]+)$/);
  if (shotMatch) {
    handleShot(res, shotMatch[1] ?? "", shotMatch[2] ?? "");
    return true;
  }
  const previewMatch = pathname.match(/^\/run\/([a-f0-9]+)\/preview$/);
  if (previewMatch) {
    handlePreview(res, previewMatch[1] ?? "");
    return true;
  }
  return false;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  if (await handleStatic(req, res, url.pathname)) return;
  if (await handleApi(req, res, url.pathname)) return;
  if (handlePrivate(req, res, url.pathname)) return;
  send(res, 404, "Not found", "text/plain");
}

const server = createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch {
    json(res, 500, { error: "The factory hit a snag. Try again." });
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`CloneFactory is on http://${HOST}:${PORT}\n`);
});
