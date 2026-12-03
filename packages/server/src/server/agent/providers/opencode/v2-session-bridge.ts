import type { Session as OpenCodeSession } from "@opencode-ai/sdk/v2/client";
import type { OpenCodeV2Client, OpenCodeV2Session } from "./v2-client.js";
import {
  buildV2PromptText,
  mapV2Messages,
  type BridgedSessionMessage,
  type V2Message,
} from "./v2-messages.js";

/**
 * Bridges the v2 wire client into the v1 SDK's client shape for the session
 * operations whose v2 mapping is verified against real 2.3 output. The
 * opencode adapter reads only `{ data, error }` from every result, so the
 * bridge produces exactly that envelope.
 *
 * First-cut limits, deliberate: prompt bodies keep only the flattened text
 * plus the client message id (v2 accepts `id` matching ^msg_); the v1
 * per-prompt model/agent/variant pins map onto the v2 session.switchModel /
 * session.switchAgent calls issued before the prompt (the v2 prompt body
 * carries no model field — vendor OpenAPI). File/image parts and
 * output-schema/system body fields have no verified v2 mapping yet and are
 * dropped; message reads rely on the verified content[] part mapping in
 * v2-messages.ts. The permission flow is wired in v2-adapter-client.ts.
 */
type BridgeResult<T> = { data: T; error: undefined } | { data: undefined; error: unknown };

function ok<T>(data: T): BridgeResult<T> {
  return { data, error: undefined };
}

function failure(error: unknown): BridgeResult<never> {
  return { data: undefined, error };
}

/** Map a v2 session payload into the v1 Session shape the adapter consumes. */
export function mapV2SessionToV1(session: OpenCodeV2Session): OpenCodeSession {
  return {
    id: session.id,
    projectID: session.projectID ?? "",
    directory: session.location?.directory ?? "",
    // v2 infos carry the title when set (children name their task); the
    // adapter tolerates an empty title (normalizeOpenCodeSessionTitle →
    // null). Child linkage rides parentID; v2 has no version field.
    title: session.title ?? "",
    version: "",
    ...(session.parentID ? { parentID: session.parentID } : {}),
    time: {
      created: session.time?.created ?? Date.now(),
      updated: session.time?.updated ?? Date.now(),
    },
  } as unknown as OpenCodeSession;
}

export interface OpenCodeV2PromptInput {
  sessionID: string;
  directory?: string;
  /** v1 client message id; v2 accepts it as the prompt body `id` (^msg_). */
  messageID?: string;
  parts: Array<{ type: string; text?: string }>;
  /** v1 per-prompt model pin, mapped onto session.switchModel before the prompt. */
  model?: { providerID: string; modelID: string };
  /** v1 per-prompt thinking variant, carried inside the model switch. */
  variant?: string;
  /** v1 per-prompt agent (mode), mapped onto session.switchAgent before the prompt. */
  agent?: string;
}

export interface OpenCodeV2Bridge {
  session: {
    create(input: {
      directory: string;
      permission?: unknown;
    }): Promise<BridgeResult<OpenCodeSession>>;
    abort(input: { sessionID: string; directory?: string }): Promise<BridgeResult<unknown>>;
    promptAsync(input: OpenCodeV2PromptInput): Promise<BridgeResult<unknown>>;
    messages(input: {
      sessionID: string;
      directory?: string;
    }): Promise<BridgeResult<BridgedSessionMessage[]>>;
  };
  experimental: {
    session: {
      list(input?: { directory?: string }): Promise<BridgeResult<OpenCodeSession[]>>;
    };
  };
}

export function createOpenCodeV2SessionBridge(options: {
  client: OpenCodeV2Client;
}): OpenCodeV2Bridge {
  const { client } = options;
  return {
    session: {
      create: async (input) => {
        try {
          const created = await client.sessionCreate(input.directory);
          return ok(mapV2SessionToV1(created));
        } catch (error) {
          return failure(error);
        }
      },
      abort: async (input) => {
        try {
          await client.sessionInterrupt(input.sessionID);
          return ok({});
        } catch (error) {
          return failure(error);
        }
      },
      promptAsync: async (input) => {
        try {
          // The v2 prompt body carries no model/agent, so translate the v1
          // per-prompt pins into the v2 session switches right before the
          // prompt. Both are idempotent for an unchanged selection.
          if (input.model) {
            await client.sessionSwitchModel(input.sessionID, {
              id: input.model.modelID,
              providerID: input.model.providerID,
              ...(input.variant ? { variant: input.variant } : {}),
            });
          }
          if (input.agent) {
            await client.sessionSwitchAgent(input.sessionID, input.agent);
          }
          const text = buildV2PromptText(input.parts ?? []);
          const admitted = await client.sessionPrompt(input.sessionID, {
            text,
            resume: true,
            ...(typeof input.messageID === "string" && input.messageID.startsWith("msg_")
              ? { id: input.messageID }
              : {}),
          });
          return ok(admitted as object);
        } catch (error) {
          return failure(error);
        }
      },
      messages: async (input) => {
        try {
          const messages = (await client.sessionMessages(input.sessionID)) as V2Message[];
          return ok(mapV2Messages(input.sessionID, messages));
        } catch (error) {
          return failure(error);
        }
      },
    },
    experimental: {
      session: {
        list: async (input) => {
          try {
            const sessions = await client.sessionList();
            const mapped = sessions
              .filter(
                (session) => !input?.directory || session.location?.directory === input.directory,
              )
              .map(mapV2SessionToV1);
            return ok(mapped);
          } catch (error) {
            return failure(error);
          }
        },
      },
    },
  };
}
