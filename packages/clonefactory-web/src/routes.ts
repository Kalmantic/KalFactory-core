import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";

import { APP_COPY } from "./copy.js";
import { applyWorkerRun, claimJob } from "./jobs.js";
import { checkLimits } from "./limits.js";
import { lastHardware, lastModelNote, noteWorker, tokenMatches, workerOnline } from "./pairing.js";
import { findByToken, jobFile, writeJobFile, writeRun } from "./store.js";
import type { RunRecord, WorkerHardware } from "./types.js";
import { validateIntake } from "./validate.js";

export function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    ...extra,
  };
}

export function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.writeHead(status, headers({ "content-type": type }));
  res.end(body);
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, `${JSON.stringify(body)}\n`, "application/json; charset=utf-8");
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  const parsed = await readJson(req);
  if (!parsed || typeof parsed !== "object") return {};
  return parsed as Record<string, string>;
}

function asHardware(value: unknown): WorkerHardware | null {
  if (!value || typeof value !== "object") return null;
  if (!("badge" in value) || typeof value.badge !== "string") return null;
  if (!("machine" in value) || typeof value.machine !== "string") return null;
  if (!("chip" in value) || typeof value.chip !== "string") return null;
  if (!("platform" in value) || typeof value.platform !== "string") return null;
  const localTest = "localTest" in value && value.localTest === true;
  return {
    platform: value.platform,
    localTest,
    machine: value.machine,
    chip: value.chip,
    badge: value.badge,
  };
}

export function requireWorker(req: IncomingMessage, res: ServerResponse): boolean {
  if (tokenMatches(req.headers.authorization)) return true;
  json(res, 401, { error: "The pairing token does not match." });
  return false;
}

export async function handleValidate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  json(
    res,
    200,
    validateIntake({
      url: body.url ?? "",
      note: body.note ?? "",
      companySite: body.companySite ?? "",
      email: body.email ?? "",
    }),
  );
}

export async function handleStart(
  req: IncomingMessage,
  res: ServerResponse,
  startRun: (input: {
    url: string;
    note: string;
    companySite: string;
    email: string;
    domain: string;
  }) => { token: string },
): Promise<void> {
  const body = await readBody(req);
  const checked = validateIntake({
    url: body.url ?? "",
    note: body.note ?? "",
    companySite: body.companySite ?? "",
    email: body.email ?? "",
  });
  if (!checked.ok) {
    json(res, 400, checked);
    return;
  }
  const limit = checkLimits(checked.domain);
  if (!limit.ok) {
    json(res, 429, { ok: false, screen: "limit", message: limit.message });
    return;
  }
  json(res, 200, { ok: true, token: startRun(checked).token });
}

/** CEO view. Absolute worker paths never leave the Mac. */
function publicPages(pages: RunRecord["pages"]): RunRecord["pages"] {
  return pages.map((page) => ({
    ...page,
    thumbnail: page.thumbnail ? page.name : null,
    cloneShot: page.cloneShot ? page.name : null,
  }));
}

export function publicRun(run: RunRecord): RunRecord {
  return {
    ...run,
    pages: publicPages(run.pages),
    estimate: run.estimate ? { ...run.estimate, built: publicPages(run.estimate.built) } : null,
  };
}

export function handleRun(res: ServerResponse, token: string): void {
  const run = findByToken(token);
  if (!run) {
    json(res, 404, { error: "That clone is private." });
    return;
  }
  json(res, 200, publicRun(run));
}

function sendPng(res: ServerResponse, file: string | null): void {
  if (!file || !existsSync(file)) {
    send(res, 404, "Not found", "text/plain");
    return;
  }
  res.writeHead(200, headers({ "content-type": "image/png" }));
  res.end(readFileSync(file));
}

export function handleShot(res: ServerResponse, token: string, name: string): void {
  const run = findByToken(token);
  sendPng(res, run ? jobFile(run.id, `original/${name}.png`) : null);
}

export function handleCloneShot(res: ServerResponse, token: string, name: string): void {
  const run = findByToken(token);
  sendPng(res, run ? jobFile(run.id, `clone/${name}.png`) : null);
}

function assetType(file: string): string {
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".jpg") || file.endsWith(".jpeg")) return "image/jpeg";
  if (file.endsWith(".webp")) return "image/webp";
  if (file.endsWith(".gif")) return "image/gif";
  if (file.endsWith(".woff2")) return "font/woff2";
  if (file.endsWith(".woff")) return "font/woff";
  if (file.endsWith(".ttf")) return "font/ttf";
  if (file.endsWith(".otf")) return "font/otf";
  return "image/png";
}

export function handleAsset(res: ServerResponse, token: string, file: string): void {
  const run = findByToken(token);
  if (!run || !/^[a-f0-9]+\.[a-z0-9]+$/i.test(file)) {
    send(res, 404, "Not found", "text/plain");
    return;
  }
  const full = jobFile(run.id, `assets/${file}`);
  if (!full) {
    send(res, 404, "Not found", "text/plain");
    return;
  }
  res.writeHead(200, headers({ "content-type": assetType(file) }));
  res.end(readFileSync(full));
}

export function handlePreview(res: ServerResponse, token: string): void {
  const run = findByToken(token);
  if (!run) {
    send(res, 404, "That clone is private.", "text/plain");
    return;
  }
  const html = (run.previewHtml || "<p>The preview is still growing.</p>").replaceAll(
    "/assets/",
    `/api/run/${token}/asset/`,
  );
  send(res, 200, html, "text/html; charset=utf-8");
}

export async function handlePlan(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const run = body.token ? findByToken(body.token) : null;
  if (!run?.estimate) {
    json(res, 400, { error: "The estimate is not ready." });
    return;
  }
  run.screen = "plan";
  writeRun(run);
  json(res, 200, { ok: true });
}

export function handleCopy(res: ServerResponse): void {
  json(res, 200, APP_COPY);
}

export function handleStatus(res: ServerResponse): void {
  const hardware = lastHardware();
  json(res, 200, {
    workerOnline: workerOnline(),
    badge: hardware?.badge ?? null,
    machine: hardware?.machine ?? null,
    localTest: hardware?.localTest ?? false,
    modelMessage: lastModelNote(),
  });
}

export async function handleHello(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  const hardware =
    body && typeof body === "object" && "hardware" in body ? asHardware(body.hardware) : null;
  if (!hardware) {
    json(res, 400, { error: "The worker did not report its machine." });
    return;
  }
  const model = asModel(body);
  noteWorker(hardware, model);
  json(res, 200, { ok: true });
}

function asModel(body: unknown): { ready: boolean; message: string } | undefined {
  if (!body || typeof body !== "object" || !("model" in body) || !body.model) return undefined;
  const model = body.model;
  if (!model || typeof model !== "object") return undefined;
  const ready = "ready" in model && model.ready === true;
  const message = "message" in model && typeof model.message === "string" ? model.message : "";
  return { ready, message };
}

export function handleClaim(res: ServerResponse): void {
  const job = claimJob();
  if (!job) {
    json(res, 200, { job: null });
    return;
  }
  json(res, 200, {
    job: {
      id: job.id,
      token: job.token,
      url: job.url,
      note: job.note,
      companySite: job.companySite,
      domain: job.domain,
      startedAt: job.startedAt,
    },
  });
}

export async function handleWorkerUpdate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  if (
    !body ||
    typeof body !== "object" ||
    !("run" in body) ||
    !body.run ||
    typeof body.run !== "object"
  ) {
    json(res, 400, { error: "The worker update was empty." });
    return;
  }
  const saved = applyWorkerRun(body.run as RunRecord);
  if (!saved) {
    json(res, 404, { error: "That job is not on this front." });
    return;
  }
  json(res, 200, { ok: true });
}

export async function handleWorkerBlob(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  if (!body || typeof body !== "object") {
    json(res, 400, { error: "The worker file was empty." });
    return;
  }
  const runId = "runId" in body && typeof body.runId === "string" ? body.runId : "";
  const name = "name" in body && typeof body.name === "string" ? body.name : "";
  const encoded = "body" in body && typeof body.body === "string" ? body.body : "";
  if (!runId || !name || name.includes("..") || name.startsWith("/")) {
    json(res, 400, { error: "The worker file name was not allowed." });
    return;
  }
  writeJobFile(runId, name, Buffer.from(encoded, "base64"));
  json(res, 200, { ok: true });
}
