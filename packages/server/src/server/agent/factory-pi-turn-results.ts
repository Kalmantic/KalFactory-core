import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { FactoryPiReservations } from "./factory-pi-reservations.js";
import {
  FACTORY_SESSION_RECEIPT_MAX_BYTES,
  FACTORY_TURN_MAX_BYTES,
  FactoryTurnReceiptSchema,
  type FactoryTurnReceipt,
} from "./factory-turn-receipt.js";

const resultSchema = z
  .object({
    version: z.literal(1),
    reservationDigest: z.string().regex(/^[a-f0-9]{64}$/),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    promptDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    receipt: FactoryTurnReceiptSchema,
  })
  .strict();
const MAX_FILE_BYTES = FACTORY_TURN_MAX_BYTES + 4096;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uncertain = () =>
  new Error(
    "[FACTORY_TURN_RESULT_UNCERTAIN] Durable Factory turn result is unavailable or inconsistent.",
  );

async function verifyDirectory(directory: string) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)) !== directory)
    throw uncertain();
}
async function syncDir(directory: string) {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function readResult(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_FILE_BYTES)
    throw uncertain();
  const value = resultSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (
    !value.success ||
    Buffer.byteLength(JSON.stringify(value.data.receipt)) > FACTORY_TURN_MAX_BYTES
  )
    throw uncertain();
  return value.data;
}

async function assertResultBudget(results: string, nextBytes: number) {
  let retained = 0;
  for (const name of await readdir(results)) {
    if (name === ".write" || /^\.stage-[a-f0-9-]{36}$/.test(name)) continue;
    if (!/^[a-f0-9]{64}\.json$/.test(name)) throw uncertain();
    const info = await lstat(path.join(results, name));
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_FILE_BYTES)
      throw uncertain();
    retained += info.size;
    if (retained + nextBytes > FACTORY_SESSION_RECEIPT_MAX_BYTES) throw uncertain();
  }
}

/** Host-observed terminal results. A receipt never authorizes a replacement writer. */
export class FactoryPiTurnResults {
  private writes = new Map<string, Promise<void>>();
  constructor(private readonly reservations: FactoryPiReservations) {}

  private async location(owner: string, attemptId: string, agentId: string, dispatchId: string) {
    const captured = await this.reservations.getTurnAdmission(
      owner,
      attemptId,
      agentId,
      dispatchId,
    );
    const ownerDirectory = path.dirname(captured.reservation.sessionDir);
    const results = path.join(ownerDirectory, "results");
    const key = createHash("sha256").update(dispatchId).digest("hex");
    return { ...captured, ownerDirectory, results, file: path.join(results, `${key}.json`) };
  }

  async read(
    owner: string,
    attemptId: string,
    agentId: string,
    dispatchId: string,
    expectedPromptDigest?: string,
  ): Promise<FactoryTurnReceipt | null> {
    try {
      const location = await this.location(owner, attemptId, agentId, dispatchId);
      await verifyDirectory(location.results);
      const saved = await readResult(location.file);
      if (
        saved.reservationDigest !== digest(location.reservation) ||
        saved.fingerprint !== location.admission.fingerprint ||
        (expectedPromptDigest !== undefined && saved.promptDigest !== expectedPromptDigest) ||
        saved.receipt.dispatchId !== dispatchId ||
        saved.receipt.goalId !== location.reservation.goalId ||
        saved.receipt.generation !== location.reservation.generation
      )
        throw uncertain();
      return saved.receipt;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error(uncertain().message, { cause });
    }
  }

  async save(
    owner: string,
    attemptId: string,
    agentId: string,
    fingerprint: string,
    receipt: FactoryTurnReceipt,
    promptDigest?: string,
  ): Promise<void> {
    const key = digest([owner, attemptId]);
    const previous = this.writes.get(key) ?? Promise.resolve();
    const operation = previous.then(() =>
      this.saveNow(owner, attemptId, agentId, fingerprint, receipt, promptDigest),
    );
    const settled = operation.then(
      () => undefined,
      () => undefined,
    );
    this.writes.set(key, settled);
    try {
      await operation;
    } finally {
      if (this.writes.get(key) === settled) this.writes.delete(key);
    }
  }

  private async saveNow(
    owner: string,
    attemptId: string,
    agentId: string,
    fingerprint: string,
    receipt: FactoryTurnReceipt,
    promptDigest?: string,
  ) {
    FactoryTurnReceiptSchema.parse(receipt);
    resultSchema.shape.promptDigest.parse(promptDigest);
    if (Buffer.byteLength(JSON.stringify(receipt)) > FACTORY_TURN_MAX_BYTES) throw uncertain();
    const location = await this.location(owner, attemptId, agentId, receipt.dispatchId);
    if (
      location.admission.fingerprint !== fingerprint ||
      receipt.goalId !== location.reservation.goalId ||
      receipt.generation !== location.reservation.generation
    )
      throw uncertain();
    const entry = {
      version: 1 as const,
      reservationDigest: digest(location.reservation),
      fingerprint,
      ...(promptDigest !== undefined ? { promptDigest } : {}),
      receipt,
    };
    const existing = await this.read(owner, attemptId, agentId, receipt.dispatchId);
    if (existing) {
      if (!isDeepStrictEqual(await readResult(location.file), entry)) throw uncertain();
      return;
    }
    try {
      await mkdir(location.results, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    await verifyDirectory(location.results);
    await syncDir(location.ownerDirectory);
    const lock = path.join(location.results, ".write");
    // Queue normal writes in-process. A cross-process or abandoned publication
    // stays fenced; never infer that an old writer finished from its missing PID.
    try {
      await mkdir(lock, { mode: 0o700 });
    } catch (cause) {
      throw new Error(uncertain().message, { cause });
    }
    const stage = path.join(location.results, `.stage-${randomUUID()}`);
    try {
      await syncDir(location.results);
      const prior = await this.read(owner, attemptId, agentId, receipt.dispatchId);
      if (prior) {
        if (!isDeepStrictEqual(await readResult(location.file), entry)) throw uncertain();
        return;
      }
      const bytes = `${JSON.stringify(entry)}\n`;
      await assertResultBudget(location.results, Buffer.byteLength(bytes));
      const file = await open(stage, "wx", 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      // Exclusive publication cannot overwrite another terminal result.
      await link(stage, location.file);
      await syncDir(location.results);
    } finally {
      await rm(stage, { force: true });
      await rm(lock, { recursive: true });
      await syncDir(location.results);
    }
  }
}
