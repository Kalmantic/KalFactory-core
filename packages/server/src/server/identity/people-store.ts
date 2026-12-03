import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeJsonFileAtomic } from "../atomic-file.js";
import { SteeringPolicySchema, type SteeringPolicy } from "@openkals/protocol/multiplayer/steering";

export const PEOPLE_FILE_NAME = "people.json";

const OwnerRecordSchema = z.object({
  uid: z.string().min(1),
  email: z.string().nullable(),
  setAt: z.string(),
});

const BlockedRecordSchema = z.object({
  id: z.string().min(1),
  clientId: z.string().optional(),
  uid: z.string().optional(),
  email: z.string().nullable().optional(),
  blockedAt: z.string(),
});

const SteeringStateSchema = SteeringPolicySchema.extend({
  revision: z.string(),
  deniedUids: z.array(z.string()),
});

const PeopleFileSchema = z.object({
  version: z.literal(1),
  owner: OwnerRecordSchema.nullable(),
  blocked: z.array(BlockedRecordSchema),
  steering: SteeringStateSchema.optional(),
});

export type OwnerRecord = z.infer<typeof OwnerRecordSchema>;
export type BlockedRecord = z.infer<typeof BlockedRecordSchema>;
export type SteeringState = z.infer<typeof SteeringStateSchema>;
type PeopleFile = z.infer<typeof PeopleFileSchema> & { steering: SteeringState };

function initialSteeringState(): SteeringState {
  return { revision: "initial", allow: [], others: "ask", deniedUids: [] };
}

function copySteeringState(state: SteeringState): SteeringState {
  return { ...state, allow: [...state.allow], deniedUids: [...state.deniedUids] };
}

export class SteeringPolicyConflictError extends Error {
  readonly code = "conflict";
  constructor() {
    super("Steering settings changed. Reload before saving your edits.");
    this.name = "SteeringPolicyConflictError";
  }
}

export class PeopleStoreCorruptError extends Error {
  readonly code = "people_store_corrupt";
  constructor(filePath: string) {
    super(
      `People permissions could not be loaded from ${filePath}. Restore this file before starting the host.`,
    );
    this.name = "PeopleStoreCorruptError";
  }
}

export interface BlockInput {
  clientId?: string;
  uid?: string;
  email?: string | null;
}

/**
 * `$OPENKALS_HOME/people.json`: the desktop owner and the block list.
 *
 * Permissions publish only after the serialized atomic write succeeds.
 * Keep damaged authority data in place: treating it as a fresh unowned host
 * would grant steering to every paired session on the next startup.
 */
export class PeopleStore {
  private readonly filePath: string;
  private state: PeopleFile = {
    version: 1,
    owner: null,
    blocked: [],
    steering: initialSteeringState(),
  };
  private writeTail: Promise<void> = Promise.resolve();
  private readonly now: () => Date;

  constructor(input: { openkalsHome: string; now?: () => Date }) {
    this.filePath = path.join(input.openkalsHome, PEOPLE_FILE_NAME);
    this.now = input.now ?? (() => new Date());
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new PeopleStoreCorruptError(this.filePath);
    }
    const parsed = PeopleFileSchema.safeParse(value);
    if (!parsed.success) throw new PeopleStoreCorruptError(this.filePath);
    // COMPAT(steeringPolicy): added in v2.6.24; legacy authority files default to Ask me. Remove after 2027-05-18.
    this.state = { ...parsed.data, steering: parsed.data.steering ?? initialSteeringState() };
  }

  getOwner(): OwnerRecord | null {
    return this.state.owner ? { ...this.state.owner } : null;
  }

  listBlocked(): readonly BlockedRecord[] {
    return this.state.blocked.map((entry) => ({ ...entry }));
  }

  isBlocked(input: { clientId?: string; uid?: string }): boolean {
    return this.state.blocked.some(
      (entry) =>
        (input.clientId !== undefined && entry.clientId === input.clientId) ||
        (input.uid !== undefined && entry.uid === input.uid),
    );
  }

  /** Returns true when the owner changed. */
  async setOwner(owner: { uid: string; email: string | null } | null): Promise<boolean> {
    return this.mutate((state) => {
      const current = state.owner;
      const unchanged =
        owner === null
          ? current === null
          : current?.uid === owner.uid && current.email === owner.email;
      if (unchanged) return { next: state, result: false };
      const nextOwner = owner
        ? { uid: owner.uid, email: owner.email, setAt: this.now().toISOString() }
        : null;
      const steering =
        current?.uid === nextOwner?.uid
          ? state.steering
          : { ...initialSteeringState(), revision: randomUUID() };
      return { next: { ...state, owner: nextOwner, steering }, result: true };
    });
  }

  async block(input: BlockInput): Promise<BlockedRecord> {
    if (!input.clientId && !input.uid) {
      throw new Error("A block needs a client id or a user id");
    }
    const entry: BlockedRecord = {
      id: `blk_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      ...(input.clientId ? { clientId: input.clientId } : {}),
      ...(input.uid ? { uid: input.uid } : {}),
      ...(input.email ? { email: input.email } : {}),
      blockedAt: this.now().toISOString(),
    };
    return this.mutate((state) => ({
      next: { ...state, blocked: [...state.blocked, entry] },
      result: { ...entry },
    }));
  }

  /** Returns true when an entry was removed. */
  async unblock(id: string): Promise<boolean> {
    return this.mutate((state) => {
      const blocked = state.blocked.filter((entry) => entry.id !== id);
      if (blocked.length === state.blocked.length) return { next: state, result: false };
      return { next: { ...state, blocked }, result: true };
    });
  }

  getSteeringPolicy(): SteeringState {
    return copySteeringState(this.state.steering);
  }

  async setSteeringPolicy(
    input: SteeringPolicy & { expectedRevision: string },
  ): Promise<SteeringState> {
    const policy = SteeringPolicySchema.parse({
      allow: [...new Set(input.allow.map((email) => email.trim().toLowerCase()))].sort(),
      others: input.others,
    });
    return this.mutate((state) => {
      if (state.steering.revision !== input.expectedRevision)
        throw new SteeringPolicyConflictError();
      const unchanged =
        state.steering.others === policy.others &&
        state.steering.allow.length === policy.allow.length &&
        policy.allow.every((email) => state.steering.allow.includes(email));
      if (unchanged) return { next: state, result: copySteeringState(state.steering) };
      const steering = { ...state.steering, ...policy, revision: randomUUID() };
      return { next: { ...state, steering }, result: copySteeringState(steering) };
    });
  }

  async allowSteeringAccount(input: {
    uid: string;
    email: string;
    expectedOwnerUid: string | null;
  }): Promise<SteeringState> {
    const email = z.email().parse(input.email.trim().toLowerCase());
    return this.mutate((state) => {
      if ((state.owner?.uid ?? null) !== input.expectedOwnerUid)
        throw new SteeringPolicyConflictError();
      const policy = SteeringPolicySchema.parse({
        allow: [...new Set([...state.steering.allow, email])],
        others: state.steering.others,
      });
      const steering: SteeringState = {
        ...state.steering,
        revision: randomUUID(),
        allow: policy.allow,
        deniedUids: state.steering.deniedUids.filter((uid) => uid !== input.uid),
      };
      return { next: { ...state, steering }, result: copySteeringState(steering) };
    });
  }

  async blockSteeringAccount(input: {
    uid: string;
    email: string | null;
    expectedOwnerUid: string | null;
  }): Promise<SteeringState> {
    return this.mutate((state) => {
      if ((state.owner?.uid ?? null) !== input.expectedOwnerUid)
        throw new SteeringPolicyConflictError();
      const steering = {
        ...state.steering,
        revision: randomUUID(),
        allow: state.steering.allow.filter((email) => email !== input.email?.toLowerCase()),
        deniedUids: [...new Set([...state.steering.deniedUids, input.uid])],
      };
      return { next: { ...state, steering }, result: copySteeringState(steering) };
    });
  }

  private mutate<T>(change: (state: PeopleFile) => { next: PeopleFile; result: T }): Promise<T> {
    const task = this.writeTail.then(async () => {
      const { next, result } = change(this.state);
      if (next !== this.state) {
        await writeJsonFileAtomic(this.filePath, next);
        this.state = next;
      }
      return result;
    });
    this.writeTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}
