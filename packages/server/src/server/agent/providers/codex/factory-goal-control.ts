import { z } from "zod";

// This command uses the existing authorized agent-message envelope. Callers must
// gate factoryNativeCodexGoalsV1: an older host would send it to the model.
export const FACTORY_CODEX_GOAL_COMMAND = "/openkals_factory_codex_goal_v1 ";
export const FactoryCodexGoalCommandSchema = z
  .object({
    operation: z.enum(["start", "complete"]),
    goalId: z.string().min(1).max(512),
    objective: z.string().trim().min(1).max(32_768),
    tokenBudget: z.number().int().positive().nullable().optional(),
    deferActivation: z.boolean().optional(),
  })
  .strict();
type Command = z.infer<typeof FactoryCodexGoalCommandSchema>;
interface Goal {
  objective: string;
  status: string;
}
function requireStatus(
  goal: Goal | null,
  statuses: readonly string[],
  message: string,
): asserts goal is Goal {
  if (!goal || !statuses.includes(goal.status)) throw new Error(message);
}
interface Transport {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  threadId: string;
  stopCurrentTurn(admission: () => void): Promise<void>;
}

/** Session-local ownership deliberately fails closed after native-session reload. */
export class FactoryCodexGoalControl {
  unsettled = false;
  constructor(private readonly changed: () => void = () => {}) {}
  restoreUnsettled(value: boolean): void {
    this.unsettled = value;
  }
  confirmStopped(): void {
    this.unsettled = false;
    this.changed();
  }
  private lease: Command | null = null;
  private prepared = false;
  private queue: Promise<unknown> = Promise.resolve();

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const work = this.queue.then(run);
    this.queue = work.catch(() => {});
    return work;
  }

  userCommand<T>(run: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      this.lease = null;
      this.prepared = false;
      return run();
    });
  }

  observePrompt(messageId?: string): void {
    if (
      this.lease &&
      messageId !== this.lease.goalId &&
      !messageId?.startsWith(`${this.lease.goalId}:`)
    )
      this.lease = null;
  }

  run(args: string, connect: () => Promise<Transport>): Promise<string> {
    return this.execute(args, connect, false);
  }

  /** Daemon recovery only: reserve the goal before its attributed start owns the run lane. */
  prepare(args: string, connect: () => Promise<Transport>): Promise<string> {
    return this.execute(args, connect, true);
  }

  /** Activate only the prepared phase whose actual task has been acknowledged. */
  async activatePreparedPrompt(
    messageId: string | undefined,
    connect: () => Promise<Transport>,
  ): Promise<void> {
    const lease = this.lease;
    if (!this.prepared || !lease || lease.deferActivation !== true || messageId !== lease.goalId)
      return;
    await this.execute(JSON.stringify({ ...lease, deferActivation: false }), connect, false);
  }

  private admitStart({
    command,
    current,
    prepare,
  }: {
    command: Command;
    current: Goal | null;
    prepare: boolean;
  }): "new" | "activate" | "acknowledged" {
    const desired = prepare ? "paused" : "active";
    const owned =
      this.lease?.goalId === command.goalId && this.lease.objective === command.objective;
    if (owned && current?.objective === command.objective) {
      if (current.status === desired || current.status === "complete") return "acknowledged";
      if (this.prepared && !prepare && current.status === "paused") return "activate";
      throw new Error("Factory native goal is no longer active");
    }
    if (
      current &&
      (!this.lease || current.objective !== this.lease.objective || current.status !== "complete")
    )
      throw new Error("An existing native goal needs recovery before Factory can start another");
    return "new";
  }

  private execute(
    args: string,
    connect: () => Promise<Transport>,
    prepare: boolean,
  ): Promise<string> {
    return this.serialize(async () => {
      const input = FactoryCodexGoalCommandSchema.parse(JSON.parse(args));
      prepare = prepare || (input.operation === "start" && input.deferActivation === true);
      const transport = await connect();
      const read = async (): Promise<Goal | null> => {
        const result = await transport.request("thread/goal/get", { threadId: transport.threadId });
        return z
          .object({
            goal: z
              .object({
                objective: z.string(),
                status: z.string(),
              })
              .nullable(),
          })
          .parse(result).goal;
      };
      const matches = () =>
        this.lease?.goalId === input.goalId && this.lease.objective === input.objective;
      const requireOwned = (goal: Goal | null) => {
        if (!matches() || goal?.objective !== input.objective)
          throw new Error("Factory native goal changed; the newer goal was preserved");
      };
      const current = await read();
      if (input.operation === "start") {
        const desired = prepare ? "paused" : "active";
        const start = this.admitStart({ command: input, current, prepare });
        if (start === "acknowledged") return "Factory native goal already acknowledged.";
        const activatingPrepared = start === "activate";
        this.lease = input;
        this.prepared = prepare;
        this.unsettled = true;
        this.changed();
        await transport.request("thread/goal/set", {
          threadId: transport.threadId,
          ...(!activatingPrepared ? { objective: input.objective } : {}),
          status: desired,
          origin: "automatic",
          ...(!activatingPrepared && input.tokenBudget !== undefined
            ? { tokenBudget: input.tokenBudget }
            : {}),
        });
        const acknowledged = await read();
        requireOwned(acknowledged);
        requireStatus(
          acknowledged,
          [desired, "complete"],
          "Factory native goal setup was not acknowledged",
        );
        return "Factory native goal started.";
      }
      requireOwned(current);
      requireStatus(current, ["active", "complete"], "Factory native goal is no longer active");
      if (current.status !== "complete") {
        await transport.request("thread/goal/set", {
          threadId: transport.threadId,
          status: "complete",
          origin: "automatic",
        });
      }
      const completed = await read();
      requireOwned(completed);
      requireStatus(completed, ["complete"], "Factory native goal completion was not acknowledged");
      // Completion prevents future autonomous turns. Interrupt an already
      // running turn as well; the Factory separately confirms daemon quiescence.
      await transport.stopCurrentTurn(() => {
        if (!matches())
          throw new Error("Factory native goal changed; the newer goal was preserved");
      });
      const settled = await read();
      requireOwned(settled);
      requireStatus(
        settled,
        ["complete"],
        "Factory native goal completion changed during settlement",
      );
      this.confirmStopped();
      return "Factory native goal completed.";
    });
  }
}
