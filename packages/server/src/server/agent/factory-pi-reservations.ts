import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const reservationSchema = z
  .object({
    version: z.literal(1),
    owner: z.string().min(1),
    attemptId: z.string().min(1).max(256),
    agentId: z.string().min(1),
    sessionId: z.string().min(1),
    sessionDir: z.string().min(1),
    cwd: z.string().min(1),
    workspaceId: z.string().nullable(),
    model: z.string().nullable(),
    goalId: z.string().min(1),
    generation: z.number().int().nonnegative(),
    objectiveDigest: z.string().regex(/^[0-9a-f]{64}$/),
    scope: z.enum(["station", "governor", "intake"]),
    factoryId: z.string().nullable(),
    stationId: z.string().nullable(),
    intakeId: z.string().nullable(),
  })
  .strict();
export type FactoryPiReservation = z.infer<typeof reservationSchema>;
export type FactoryPiReservationInput = Omit<
  FactoryPiReservation,
  "version" | "sessionId" | "sessionDir" | "cwd"
> & { cwd: string };

const turnAdmissionSchema = z
  .object({
    version: z.literal(1),
    dispatchId: z.string().min(1).max(256),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

function attemptKey(owner: string, attemptId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([owner, attemptId]))
    .digest("hex");
}
async function syncDir(directory: string): Promise<void> {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function ensureDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)) !== directory)
    throw new Error("Unsafe Factory Pi reservation directory");
}
function inside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** Durable reservation is authoritative even if no agent record was persisted. */
export class FactoryPiReservations {
  constructor(private readonly openkalsHome: string) {}

  private async root(create: boolean): Promise<string> {
    const home = await realpath(this.openkalsHome);
    const root = path.join(home, "factory-pi-session-reservations-v1");
    if (create) {
      try {
        await mkdir(root, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      await syncDir(home);
    }
    await ensureDirectory(root);
    return root;
  }

  async reserve(
    input: FactoryPiReservationInput,
  ): Promise<{ reservation: FactoryPiReservation; created: boolean }> {
    const root = await this.root(true);
    const key = attemptKey(input.owner, input.attemptId);
    const ownerDir = path.join(root, key);
    const sessionDir = path.join(ownerDir, "session");
    const candidate = reservationSchema.parse({
      ...input,
      cwd: await realpath(input.cwd),
      version: 1,
      sessionId: `factory-${key.slice(0, 40)}`,
      sessionDir,
    });
    const claim = path.join(root, `.claim-${key}`);
    try {
      await mkdir(claim, { mode: 0o700 });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      throw new Error(
        "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Factory Pi reservation is already claimed; manual recovery is required.",
        { cause },
      );
    }
    const stage = path.join(root, `.stage-${randomUUID()}`);
    try {
      try {
        await lstat(ownerDir);
        let prior: FactoryPiReservation;
        try {
          prior = await this.readReservation(root, key);
        } catch (cause) {
          throw new Error(
            "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Factory Pi reservation is incomplete; manual recovery is required.",
            { cause },
          );
        }
        const { agentId: priorAgent, ...priorInputs } = prior;
        const { agentId: newAgent, ...newInputs } = candidate;
        void priorAgent;
        void newAgent;
        if (JSON.stringify(priorInputs) !== JSON.stringify(newInputs))
          throw new Error("Factory Pi attempt identity conflicts with its durable reservation");
        return { reservation: prior, created: false };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      // Stage contents are never used by Pi. Publication and release of the
      // claim are both synced before this method can authorize a spawn.
      await mkdir(stage, { mode: 0o700 });
      await mkdir(path.join(stage, "session"), { mode: 0o700 });
      await mkdir(path.join(stage, "turns"), { mode: 0o700 });
      const file = await open(path.join(stage, "reservation.json"), "wx", 0o600);
      try {
        await file.writeFile(`${JSON.stringify(candidate)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      await syncDir(path.join(stage, "session"));
      await syncDir(path.join(stage, "turns"));
      await syncDir(stage);
      await rename(stage, ownerDir);
      await syncDir(root);
      return { reservation: candidate, created: true };
    } finally {
      await rm(stage, { recursive: true, force: true });
      await rm(claim, { recursive: true, force: true });
      await syncDir(root);
    }
  }

  private async readReservation(root: string, key: string): Promise<FactoryPiReservation> {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid Factory Pi reservation key");
    const ownerDir = path.join(root, key);
    await ensureDirectory(ownerDir);
    const marker = path.join(ownerDir, "reservation.json");
    const info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024)
      throw new Error("Invalid Factory Pi reservation marker");
    const parsed = reservationSchema.parse(JSON.parse(await readFile(marker, "utf8")));
    if (
      attemptKey(parsed.owner, parsed.attemptId) !== key ||
      parsed.sessionDir !== path.join(ownerDir, "session")
    )
      throw new Error("Factory Pi reservation identity does not match its location");
    await ensureDirectory(parsed.sessionDir);
    return parsed;
  }

  async inventory(): Promise<FactoryPiReservation[]> {
    let root: string;
    try {
      root = await this.root(false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const keys = await readdir(root);
    const reservations: FactoryPiReservation[] = [];
    for (const key of keys) {
      if (/^\.claim-[a-f0-9]{64}$/.test(key) || /^\.stage-[a-f0-9-]{36}$/.test(key)) continue;
      reservations.push(await this.readReservation(root, key));
    }
    return reservations;
  }

  async get(owner: string, attemptId: string): Promise<FactoryPiReservation> {
    const root = await this.root(false);
    return this.readReservation(root, attemptKey(owner, attemptId));
  }

  /** A claim is never removed: loss of the native acknowledgement must not permit replay. */
  async claimTurn(
    owner: string,
    attemptId: string,
    agentId: string,
    dispatchId: string,
    fingerprint: string,
  ): Promise<boolean> {
    const reservation = await this.get(owner, attemptId);
    if (reservation.agentId !== agentId)
      throw new Error("Factory turn reservation does not match the agent");
    const admission = turnAdmissionSchema.parse({ version: 1, dispatchId, fingerprint });
    const directory = path.join(path.dirname(reservation.sessionDir), "turns");
    try {
      // This directory is published with new reservations. Absence on an older
      // reservation cannot prove that no prompt has already been dispatched.
      await ensureDirectory(directory);
    } catch (cause) {
      throw new Error(
        "[FACTORY_TURN_RESULT_UNCERTAIN] Durable Factory turn admission is not recorded.",
        { cause },
      );
    }
    const key = createHash("sha256").update(dispatchId).digest("hex");
    const marker = path.join(directory, `${key}.json`);
    const prior = async () => {
      const saved = await this.readAdmission(marker, dispatchId);
      if (saved.fingerprint !== fingerprint)
        throw new Error("Factory dispatch ID was reused with different data");
      return false;
    };
    try {
      return await prior();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if ((await readdir(directory)).length >= 10_000)
      throw new Error("Factory dispatch limit reached; recovery is required");
    let file;
    try {
      file = await open(marker, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return prior();
      throw error;
    }
    // A partial or unsynced claim stays uncertain. Never remove it on failure.
    try {
      await file.writeFile(`${JSON.stringify(admission)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await syncDir(directory);
    return true;
  }

  private async readAdmission(marker: string, dispatchId: string) {
    const info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 4096)
      throw new Error("[FACTORY_TURN_RESULT_UNCERTAIN] Invalid Factory turn admission marker");
    let saved: z.infer<typeof turnAdmissionSchema>;
    try {
      saved = turnAdmissionSchema.parse(JSON.parse(await readFile(marker, "utf8")));
    } catch (cause) {
      throw new Error("[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn admission is incomplete.", {
        cause,
      });
    }
    if (saved.dispatchId !== dispatchId)
      throw new Error("[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn admission identity changed");
    return saved;
  }

  async getTurnAdmission(owner: string, attemptId: string, agentId: string, dispatchId: string) {
    turnAdmissionSchema.shape.dispatchId.parse(dispatchId);
    const reservation = await this.get(owner, attemptId);
    if (reservation.agentId !== agentId)
      throw new Error("Factory turn reservation does not match the agent");
    const directory = path.join(path.dirname(reservation.sessionDir), "turns");
    await ensureDirectory(directory);
    const key = createHash("sha256").update(dispatchId).digest("hex");
    const admission = await this.readAdmission(path.join(directory, `${key}.json`), dispatchId);
    return { reservation, admission };
  }

  async assertUnmanagedFile(file: string): Promise<Set<string>> {
    const targetPath = await realpath(file);
    const target = await stat(targetPath);
    if (!target.isFile()) throw new Error("Cannot verify Pi session file identity");
    const reservations = await this.inventory();
    const agentIds = new Set<string>();
    for (const reservation of reservations) {
      agentIds.add(reservation.agentId);
      if (inside(reservation.sessionDir, targetPath))
        throw new Error("Factory-managed Pi sessions must be resumed from their stored agent");
      const files = await readdir(reservation.sessionDir, { withFileTypes: true });
      for (const fileEntry of files) {
        if (!fileEntry.isFile() || fileEntry.isSymbolicLink())
          throw new Error("Cannot verify Factory Pi reservation inventory");
        const candidate = await stat(path.join(reservation.sessionDir, fileEntry.name));
        if (candidate.dev === target.dev && candidate.ino === target.ino)
          throw new Error("Factory-managed Pi sessions must be resumed from their stored agent");
      }
    }
    return agentIds;
  }
}
