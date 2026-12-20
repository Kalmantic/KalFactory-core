import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";

import { PLAN_COPY } from "./copy.js";
import { checkLimits } from "./limits.js";
import { findByToken, writeRun } from "./store.js";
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

export async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object") return {};
  return parsed as Record<string, string>;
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
  }) => {
    token: string;
  },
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

export function handleRun(res: ServerResponse, token: string): void {
  const run = findByToken(token);
  if (!run) {
    json(res, 404, { error: "That clone is private." });
    return;
  }
  json(res, 200, run);
}

export function handleShot(res: ServerResponse, token: string, name: string): void {
  const run = findByToken(token);
  const page = run?.pages.find((item) => item.name === name);
  if (!run || !page?.thumbnail || !existsSync(page.thumbnail)) {
    send(res, 404, "Not found", "text/plain");
    return;
  }
  res.writeHead(200, headers({ "content-type": "image/png" }));
  res.end(readFileSync(page.thumbnail));
}

export function handlePreview(res: ServerResponse, token: string): void {
  const run = findByToken(token);
  if (!run) {
    send(res, 404, "That clone is private.", "text/plain");
    return;
  }
  send(
    res,
    200,
    run.previewHtml || "<p>The preview is still growing.</p>",
    "text/html; charset=utf-8",
  );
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
  json(res, 200, PLAN_COPY);
}
