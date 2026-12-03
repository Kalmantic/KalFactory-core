import { z } from "zod";
import { withTimeout } from "../../../../utils/promise-timeout.js";
import type { AgentPromptInput, AgentRunOptions } from "../../agent-sdk-types.js";

const Started = z.object({ threadId: z.string(), turn: z.object({ id: z.string() }) });
const LegacyStarted = z.object({
  threadId: z.string().optional(),
  thread_id: z.string().optional(),
  msg: z.object({
    type: z.literal("task_started"),
    threadId: z.string().optional(),
    thread_id: z.string().optional(),
    turn_id: z.string(),
    turn_attribution: z.object({ turn_id: z.string(), turn_trigger: z.string() }),
  }),
});

/** The activation ACK alone is insufficient: require the native goal-triggered turn too. */
export class RecoveryGoalStartup {
  private phase: "prepared" | "activating" | "finished" = "prepared";
  private nativeTurnId: string | null = null;
  private goalTurnId: string | null = null;
  private acknowledged = false;
  private resolveNative!: (turnId: string) => void;
  private rejectNative!: (error: Error) => void;
  private readonly nativeStarted = new Promise<string>((resolve, reject) => {
    this.resolveNative = resolve;
    this.rejectNative = reject;
  });
  private resolve!: (turnId: string) => void;
  private reject!: (error: Error) => void;
  private readonly ack = new Promise<string>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });

  constructor(
    readonly requestId: string,
    private readonly prompt: string,
    readonly threadId: string,
    private readonly confirmAttribution?: (
      turnId: string,
      admission: () => void,
    ) => Promise<boolean>,
  ) {
    void this.ack.catch(() => undefined);
    void this.nativeStarted.catch(() => undefined);
  }

  assertRequest(prompt: AgentPromptInput, options?: AgentRunOptions): void {
    if (
      this.phase !== "prepared" ||
      prompt !== this.prompt ||
      options?.clientMessageId !== this.requestId ||
      options.outputSchema !== undefined ||
      !options.recoveryStartupAdmission
    ) {
      this.close();
      throw new Error("The prepared native goal requires its exact attributed continuation");
    }
  }

  async start(activate: () => Promise<void>, admission: () => void): Promise<string> {
    if (this.phase !== "prepared") throw new Error("Native goal startup cannot be replayed");
    admission();
    this.phase = "activating";
    try {
      await activate();
      admission();
      const started = await withTimeout(
        this.nativeStarted,
        15_000,
        "Native goal startup was not acknowledged",
      );
      if (!this.acknowledged && this.confirmAttribution) {
        if (!(await this.confirmAttribution(started, admission)))
          throw new Error("Native goal attribution was not recorded");
        this.goalTurnId = started;
        this.confirm();
      }
      const turnId = await withTimeout(
        this.ack,
        15_000,
        "Native goal startup was not acknowledged",
      );
      admission();
      return turnId;
    } finally {
      this.phase = "finished";
    }
  }

  observe(method: string, params: unknown): void {
    if (this.phase !== "activating" || this.acknowledged) return;
    if (method === "turn/started") {
      const value = Started.safeParse(params);
      if (!value.success || value.data.threadId !== this.threadId) return;
      if (this.nativeTurnId === null) {
        this.nativeTurnId = value.data.turn.id;
        this.resolveNative(this.nativeTurnId);
      }
    } else if (method === "codex/event/task_started") {
      const value = LegacyStarted.safeParse(params);
      if (!value.success) return;
      const data = value.data,
        msg = data.msg;
      if ((data.threadId ?? data.thread_id ?? msg.threadId ?? msg.thread_id) !== this.threadId)
        return;
      if (
        msg.turn_id !== msg.turn_attribution.turn_id ||
        msg.turn_attribution.turn_trigger !== "goal"
      ) {
        this.reject(new Error("Native startup belongs to a different activity"));
        return;
      }
      this.goalTurnId = msg.turn_id;
    }
    this.confirm();
  }

  private confirm(): void {
    if (this.nativeTurnId && this.goalTurnId) {
      if (this.nativeTurnId !== this.goalTurnId) {
        this.reject(new Error("Native goal startup returned mismatched turn identities"));
        return;
      }
      this.acknowledged = true;
      this.resolve(this.nativeTurnId);
    }
  }

  close(): void {
    this.phase = "finished";
    this.reject(new Error("Native goal startup was stopped"));
    this.rejectNative(new Error("Native goal startup was stopped"));
  }
}
