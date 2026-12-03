import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { dispatchComposerAgentMessage, queueComposerMessage } from "@/composer/actions";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { COWORKER_RUN_LABEL } from "@/utils/factory-owned-agent";
import { z } from "zod";

const CoworkerContinuationSchema = z.object({
  ok: z.literal(true),
  run: z.object({ agentId: z.string(), workspaceId: z.string() }),
});

/**
 * Sends text to an agent as a user message. An agent in the middle of a turn, or waiting on a
 * permission, is not interrupted: the message joins its queue and goes out when it stops.
 */
export async function sendPairText(input: {
  serverId: string;
  toAgentId: string;
  text: string;
}): Promise<"sent" | "queued"> {
  const { serverId, toAgentId, text } = input;
  const store = useSessionStore.getState();
  const session = store.sessions[serverId];
  const client = session?.client;
  if (!client) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
  const agent = session.agents.get(toAgentId);
  const runId = agent?.labels?.[COWORKER_RUN_LABEL];
  if (runId) {
    // Pair delivery bypasses the embedded composer's beforeSubmit hook. Preserve the
    // same ownership/stop fence before resuming a completed or stopped coworker.
    const result = CoworkerContinuationSchema.safeParse(
      await client.invokePluginRpc("software-factory", "factory.coworkers.runs.continue", {
        runId,
        documents: [],
      }),
    );
    if (
      !result.success ||
      result.data.run.agentId !== toAgentId ||
      result.data.run.workspaceId !== agent.workspaceId
    ) {
      throw new Error(
        "The coworker conversation could not be confirmed. Reopen its run before sending.",
      );
    }
  }
  // Continuation is asynchronous: a different client may have started a turn meanwhile.
  const current = useSessionStore.getState().sessions[serverId]?.agents.get(toAgentId);
  const busy =
    current?.status === "running" ||
    current?.status === "initializing" ||
    Boolean(current?.activeTurn) ||
    (current?.pendingPermissions.length ?? 0) > 0;
  if (busy) {
    queueComposerMessage({
      agentId: toAgentId,
      text,
      attachments: [],
      queue: {
        read: (id) => useSessionStore.getState().sessions[serverId]?.queuedMessages?.get(id) ?? [],
        write: (updater) => useSessionStore.getState().setQueuedMessages(serverId, updater),
      },
    });
    return "queued";
  }
  await dispatchComposerAgentMessage({
    client,
    agentId: toAgentId,
    text,
    attachments: [],
    encodeImages: async () => [],
    submission: createMessageSubmissionWriter(serverId),
  });
  return "sent";
}

/** One agent's whole session as text, for sending to its partner. */
export async function readSessionText(input: {
  serverId: string;
  agentId: string;
}): Promise<string> {
  const client = useSessionStore.getState().sessions[input.serverId]?.client;
  if (!client) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
  const payload = await client.buildAgentForkContext(input.agentId);
  const text = payload.attachment?.text.trim();
  if (!text) throw new Error(i18n.t("pairSplit.send.emptySession"));
  return text;
}
