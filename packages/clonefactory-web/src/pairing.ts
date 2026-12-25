import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { frontRoot, pairingPath } from "./paths.js";
import type { WorkerHardware } from "./types.js";

interface PairingFile {
  token: string;
  lastSeen: number;
  hardware: WorkerHardware | null;
  modelReady: boolean;
  modelMessage: string;
}

function empty(): PairingFile {
  return {
    token: randomBytes(24).toString("hex"),
    lastSeen: 0,
    hardware: null,
    modelReady: true,
    modelMessage: "",
  };
}

function readPairing(): PairingFile {
  if (!existsSync(pairingPath())) {
    const created = empty();
    writePairing(created);
    return created;
  }
  const parsed: unknown = JSON.parse(readFileSync(pairingPath(), "utf8"));
  if (!parsed || typeof parsed !== "object" || !("token" in parsed)) return empty();
  const token = typeof parsed.token === "string" ? parsed.token : empty().token;
  const lastSeen =
    "lastSeen" in parsed && typeof parsed.lastSeen === "number" ? parsed.lastSeen : 0;
  const hardware =
    "hardware" in parsed && parsed.hardware && typeof parsed.hardware === "object"
      ? (parsed.hardware as WorkerHardware)
      : null;
  const modelReady = !("modelReady" in parsed) || parsed.modelReady !== false;
  const modelMessage =
    "modelMessage" in parsed && typeof parsed.modelMessage === "string" ? parsed.modelMessage : "";
  return { token, lastSeen, hardware, modelReady, modelMessage };
}

function writePairing(next: PairingFile): void {
  mkdirSync(frontRoot(), { recursive: true });
  writeFileSync(pairingPath(), `${JSON.stringify(next, null, 2)}\n`);
}

/** The shared token the Mac worker types into Settings. */
export function pairingToken(): string {
  return readPairing().token;
}

export function tokenMatches(header: string | undefined): boolean {
  const got = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const want = pairingToken();
  const left = Buffer.from(got);
  const right = Buffer.from(want);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function noteWorker(
  hardware: WorkerHardware,
  model?: { ready: boolean; message: string },
): void {
  const current = readPairing();
  writePairing({
    ...current,
    lastSeen: Date.now(),
    hardware,
    modelReady: model ? model.ready : current.modelReady,
    modelMessage: model ? model.message : current.modelMessage,
  });
}

export function lastModelNote(): string {
  const current = readPairing();
  if (current.modelReady) return "";
  return current.modelMessage;
}

/** A worker is online when it checked in during the last twelve seconds. */
export function workerOnline(): boolean {
  return Date.now() - readPairing().lastSeen < 12_000;
}

export function lastHardware(): WorkerHardware | null {
  return readPairing().hardware;
}
