import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { OpenCodeV2Client } from "./v2-client.js";
import { createOpenCodeV2SessionBridge, mapV2SessionToV1 } from "./v2-session-bridge.js";
import { OpenCodeV2EventSource } from "./v2-event-source.js";

/**
 * Assembles the OpenCode 2.x session surface: one wire client shared by the
 * verified session bridge and the SSE event source, exposed to the adapter as
 * a v1 `OpencodeClient`-shaped facade.
 *
 * Fail-closed policy, per surface:
 * - Verified operations (session create/abort/prompt/messages/status,
 *   session get/delete/children, session list, permission list/reply, MCP
 *   registration) delegate to the wire client / bridge (MCP registration,
 *   the children filter and the direct get/delete/status calls go to the
 *   wire client directly).
 * - Metadata reads with graceful callers (`command.list`, `app.agents`)
 *   answer with an error envelope so callers fall back to their defaults.
 * - Everything else rejects with OpenCodeV2UnsupportedError: an async
 *   rejection, not a sync throw, so existing .then/.catch chains in the
 *   adapter translate it into turn failures and warn logs like any API error.
 * No endpoint is called that was not exercised against a real 2.3 server.
 */
export class OpenCodeV2UnsupportedError extends Error {
  constructor(operation: string) {
    super(
      `OpenCode 2.x support does not cover '${operation}' yet; this surface is not verified against a real 2.x server.`,
    );
    this.name = "OpenCodeV2UnsupportedError";
  }
}

function unsupported(operation: string): () => Promise<never> {
  return async () => {
    throw new OpenCodeV2UnsupportedError(operation);
  };
}

function unsupportedEnvelope(operation: string): () => Promise<{ data: undefined; error: Error }> {
  return async () => ({ data: undefined, error: new OpenCodeV2UnsupportedError(operation) });
}

export interface OpenCodeV2AdapterOptions {
  baseUrl: string;
  password: string;
  processExit?: Promise<Error>;
  /** Test seam: reuse an existing wire client instead of building one. */
  client?: OpenCodeV2Client;
}

export interface OpenCodeV2Adapter {
  /** V1-shaped facade over the verified v2 session operations. */
  client: OpencodeClient;
  /** SSE stream translated into the v1 event shapes. */
  eventSource: OpenCodeV2EventSource;
}

export function createOpenCodeV2Adapter(options: OpenCodeV2AdapterOptions): OpenCodeV2Adapter {
  const wire =
    options.client ??
    new OpenCodeV2Client({ baseUrl: options.baseUrl, password: options.password });
  const bridge = createOpenCodeV2SessionBridge({ client: wire });
  const eventSource = new OpenCodeV2EventSource({
    client: wire,
    processExit: options.processExit,
  });
  // v2 permission list/reply are session-scoped endpoints; memoize the id of
  // the session this facade created so permission.list stays scoped to it,
  // like the 1.x directory-scoped listing.
  let sessionId: string | undefined;

  const client = {
    session: {
      create: async (input: { directory: string; permission?: unknown }) => {
        const result = await bridge.session.create(input);
        if (!result.error && result.data?.id) {
          sessionId = result.data.id;
        }
        return result;
      },
      abort: bridge.session.abort,
      promptAsync: bridge.session.promptAsync,
      messages: bridge.session.messages,
      get: async (input: { sessionID: string; directory?: string }) => {
        // The single-session GET is live-probed and carries cost + tokens,
        // richer than the list entries the first cut composed from.
        try {
          return {
            data: mapV2SessionToV1(await wire.sessionGet(input.sessionID)),
            error: undefined,
          };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      update: unsupported("session.update"),
      delete: async (input: { sessionID: string; directory?: string }) => {
        try {
          await wire.sessionDelete(input.sessionID);
          return { data: true, error: undefined };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      status: async () => {
        // GET /api/session/active maps straight onto v1's status contract:
        // the reader treats a session absent from the record as idle, and
        // the v2 enum's "running" translates to v1's "busy".
        if (!sessionId) {
          return { data: {}, error: undefined };
        }
        try {
          const active = await wire.sessionActive();
          if (!Object.prototype.hasOwnProperty.call(active, sessionId)) {
            return { data: {}, error: undefined };
          }
          return { data: { [sessionId]: { type: "busy" } }, error: undefined };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      children: async (input: { sessionID: string; directory?: string }) => {
        // v2 has no dedicated children endpoint, but the session list carries
        // parentID on child entries (live-captured from a real task-tool
        // child) — filter it to the v1 child-info shape the adapter hydrates.
        try {
          const sessions = (await wire.sessionList()) as Array<{
            id?: unknown;
            parentID?: unknown;
            title?: unknown;
            agent?: unknown;
            model?: { id?: unknown; providerID?: unknown; variant?: unknown };
            location?: { directory?: unknown };
          }>;
          const children = [];
          for (const session of sessions) {
            if (session.parentID !== input.sessionID || typeof session.id !== "string") {
              continue;
            }
            const model =
              typeof session.model?.id === "string"
                ? {
                    id: session.model.id,
                    ...(typeof session.model.providerID === "string"
                      ? { providerID: session.model.providerID }
                      : {}),
                    ...(typeof session.model.variant === "string"
                      ? { variant: session.model.variant }
                      : {}),
                  }
                : undefined;
            children.push({
              id: session.id,
              parentID: session.parentID,
              ...(typeof session.title === "string" ? { title: session.title } : {}),
              ...(typeof session.location?.directory === "string"
                ? { directory: session.location.directory }
                : {}),
              ...(typeof session.agent === "string" ? { agent: session.agent } : {}),
              ...(model ? { model } : {}),
            });
          }
          return { data: children, error: undefined };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      summarize: unsupported("session.summarize"),
      command: unsupported("session.command"),
      revert: unsupported("session.revert"),
    },
    experimental: bridge.experimental,
    permission: {
      list: async () => {
        if (!sessionId) {
          return { data: [], error: undefined };
        }
        try {
          return { data: await wire.sessionPermissionList(sessionId), error: undefined };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      set: unsupported("permission.set"),
      reply: async (input: {
        requestID: string;
        directory?: string;
        reply: "once" | "always" | "reject";
        message?: string;
      }) => {
        if (!sessionId) {
          return {
            data: undefined,
            error: new Error("OpenCode v2 permission reply before a session exists."),
          };
        }
        try {
          await wire.sessionPermissionReply(sessionId, input.requestID, input.reply, input.message);
          // v1's reply resolves {data: true}; the adapter's confirmation
          // helper rejects any other envelope shape.
          return { data: true, error: undefined };
        } catch (error) {
          return { data: undefined, error };
        }
      },
    },
    question: {
      list: unsupported("question.list"),
      reject: unsupported("question.reject"),
      reply: unsupported("question.reply"),
    },
    // Metadata reads answer with an error envelope: listOpenCodeCommandsFromSdk
    // falls back to the built-in slash commands and getAvailableModes returns
    // an empty mode list instead of erroring the whole surface.
    command: {
      list: unsupportedEnvelope("command.list"),
    },
    app: {
      agents: unsupportedEnvelope("app.agents"),
    },
    mcp: {
      add: async (input: { directory?: string; name: string; config: Record<string, unknown> }) => {
        try {
          // v1's enabled flag inverts to v2's disabled; everything else on the
          // local/remote config passes through (live-probed: the PUT registers
          // and auto-connects, answering 204).
          const { enabled, ...rest } = input.config;
          await wire.mcpAdd(input.name, {
            ...rest,
            ...(enabled === false ? { disabled: true } : {}),
          });
          const servers = (await wire.mcpList()) as Array<{
            name?: unknown;
            status?: { status?: unknown; error?: unknown };
          }>;
          const entry = servers.find((server) => server.name === input.name);
          // v1's add resolves a name-keyed server map that the adapter scans
          // for failed entries.
          const serverEntry: Record<string, unknown> = { status: entry?.status?.status };
          if (entry?.status?.error !== undefined) {
            serverEntry.error = entry.status.error;
          }
          return {
            data: { [input.name]: serverEntry },
            error: undefined,
          };
        } catch (error) {
          return { data: undefined, error };
        }
      },
    },
    provider: {
      list: unsupported("provider.list"),
    },
  } as unknown as OpencodeClient;

  return { client, eventSource };
}
