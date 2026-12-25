import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { cloneFactoryRoot, jobsRoot, limitsPath } from "./paths.js";

interface LimitsFile {
  domains: Record<string, string>;
  days: Record<string, number>;
}

export interface LimitHit {
  ok: false;
  message: string;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function dailyCap(): number {
  const raw = process.env.CLONEFACTORY_DAILY_CAP?.trim();
  const parsed = raw ? Number(raw) : 20;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 20;
}

function readLimits(): LimitsFile {
  if (!existsSync(limitsPath())) return { domains: {}, days: {} };
  const parsed: unknown = JSON.parse(readFileSync(limitsPath(), "utf8"));
  if (!parsed || typeof parsed !== "object") return { domains: {}, days: {} };
  const domains =
    "domains" in parsed && parsed.domains && typeof parsed.domains === "object"
      ? (parsed.domains as Record<string, string>)
      : {};
  const days =
    "days" in parsed && parsed.days && typeof parsed.days === "object"
      ? (parsed.days as Record<string, number>)
      : {};
  return { domains, days };
}

function writeLimits(next: LimitsFile): void {
  mkdirSync(cloneFactoryRoot(), { recursive: true });
  writeFileSync(limitsPath(), `${JSON.stringify(next, null, 2)}\n`);
}

function runPassed(runId: string): boolean {
  const file = path.join(jobsRoot(), runId, "run.json");
  if (!existsSync(file)) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Boolean(
      parsed && typeof parsed === "object" && "status" in parsed && parsed.status === "passed",
    );
  } catch {
    return false;
  }
}

function runStillOpen(runId: string): boolean {
  const file = path.join(jobsRoot(), runId, "run.json");
  if (!existsSync(file)) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !("status" in parsed)) return false;
    const status = parsed.status;
    return status === "waiting" || status === "queued" || status === "running";
  } catch {
    return false;
  }
}

/** One successful run per company. A failed or missing run does not keep the slot. */
export function checkLimits(domain: string): { ok: true } | LimitHit {
  const limits = readLimits();
  const held = limits.domains[domain];
  if (held && (runPassed(held) || runStillOpen(held))) {
    return {
      ok: false,
      message: "This company already has a clone. One run per company keeps the factory fair.",
    };
  }
  const used = limits.days[today()] ?? 0;
  if (used >= dailyCap()) {
    return {
      ok: false,
      message: "The factory is full for today. Try again tomorrow.",
    };
  }
  return { ok: true };
}

export function recordRun(domain: string, runId: string): void {
  const limits = readLimits();
  limits.domains[domain] = runId;
  const day = today();
  limits.days[day] = (limits.days[day] ?? 0) + 1;
  writeLimits(limits);
}

/** Drop the company slot when this run failed, so a retry is allowed. */
export function releaseDomain(domain: string, runId: string): void {
  const limits = readLimits();
  if (limits.domains[domain] !== runId) return;
  delete limits.domains[domain];
  writeLimits(limits);
}

/** Clears domain and daily caps so a local demo can run again. */
export function resetLimits(): void {
  writeLimits({ domains: {}, days: {} });
}
