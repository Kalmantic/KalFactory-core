/**
 * Hand-rolled client for the OpenCode 2.x server API ("v2"). The vendor SDK
 * (`@opencode-ai/sdk`) only speaks the 1.x API and no 2.x SDK is published,
 * so this module owns the wire protocol directly.
 *
 * Authentication: HTTP Basic with username "opencode" and the server password
 * printed at `opencode serve` startup ("server password <token>" on the
 * serve output). Unknown paths answer with the web UI HTML and a 200, so
 * every request checks the content type instead of trusting the status alone.
 */
export interface OpenCodeV2Session {
  id: string;
  projectID?: string;
  /** Present on child sessions (live-captured from a real task-tool child). */
  parentID?: string;
  title?: string;
  agent?: string;
  model?: { id?: string; providerID?: string; variant?: string };
  cost?: number;
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
  location?: { directory?: string };
  time?: { created?: number; updated?: number; busy?: number };
}

export interface OpenCodeV2Event {
  id?: string;
  type: string;
  data: unknown;
}

export interface OpenCodeV2ClientOptions {
  baseUrl: string;
  password: string;
  fetchImpl?: typeof fetch;
  /** SSE silence budget; tests shrink it to observe the watchdog. */
  watchdogMs?: number;
}

/** Silence budget for the SSE stream; the real server heartbeats well inside it. */
const SSE_WATCHDOG_MS = 30_000;

export class OpenCodeV2Error extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OpenCodeV2Error";
  }
}

/** Extract the server password from a serve-output line, or null. */
export function parseOpenCodeV2ServerPassword(line: string): string | null {
  const match = /^\s*server password (\S+)\s*$/.exec(line);
  return match?.[1] ?? null;
}

export class OpenCodeV2Client {
  private readonly baseUrl: string;
  private readonly authorization: string;
  private readonly fetchImpl: typeof fetch;
  private readonly watchdogMs: number;

  constructor(options: OpenCodeV2ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.watchdogMs = options.watchdogMs ?? SSE_WATCHDOG_MS;
  }

  async info(): Promise<Record<string, unknown>> {
    return (await this.getJson("/api/info")) as Record<string, unknown>;
  }

  async models(): Promise<unknown[]> {
    const payload = (await this.getJson("/api/model")) as { data?: unknown[] };
    return payload.data ?? [];
  }

  /** GET /api/provider — provider infos (id, name, activation, package). */
  async providers(): Promise<unknown[]> {
    const payload = (await this.getJson("/api/provider")) as { data?: unknown[] };
    return payload.data ?? [];
  }

  /** GET /api/agent — agent infos (id, name, mode, hidden, description). */
  async agents(): Promise<unknown[]> {
    const payload = (await this.getJson("/api/agent")) as { data?: unknown[] };
    return payload.data ?? [];
  }

  async sessionList(): Promise<OpenCodeV2Session[]> {
    const payload = (await this.getJson("/api/session")) as { data?: OpenCodeV2Session[] };
    return payload.data ?? [];
  }

  async sessionCreate(directory: string): Promise<OpenCodeV2Session> {
    const payload = (await this.postJson("/api/session", { directory })) as {
      data?: OpenCodeV2Session;
    };
    if (!payload.data?.id)
      throw new OpenCodeV2Error(502, "OpenCode v2 session create returned no session.");
    return payload.data;
  }

  async sessionPrompt(sessionId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.postJson(`/api/session/${encodeURIComponent(sessionId)}/prompt`, body);
  }

  /**
   * POST /api/session/{id}/model — switch the model for subsequent provider
   * turns. v2 prompt bodies carry no model field, so per-prompt model pins map
   * onto this call (body schema Model.Ref from the vendor OpenAPI spec). The
   * real 2.3 answers 204 No Content; anything else goes through the JSON guard
   * so 404s and HTML bodies still fail closed.
   */
  async sessionSwitchModel(
    sessionId: string,
    model: { id: string; providerID: string; variant?: string },
  ): Promise<unknown> {
    return this.postNoContent(`/api/session/${encodeURIComponent(sessionId)}/model`, { model });
  }

  /** GET /api/session/{id}/agent — switch the agent for subsequent turns. */
  async sessionSwitchAgent(sessionId: string, agent: string): Promise<unknown> {
    return this.postNoContent(`/api/session/${encodeURIComponent(sessionId)}/agent`, { agent });
  }

  /** GET /api/session/{id}/permission — the session's pending permission requests. */
  async sessionPermissionList(sessionId: string): Promise<unknown[]> {
    const payload = (await this.getJson(
      `/api/session/${encodeURIComponent(sessionId)}/permission`,
    )) as { data?: unknown[] };
    return payload.data ?? [];
  }

  /**
   * POST /api/session/{id}/permission/{requestId}/reply — answer a pending
   * permission request. Answers 204 No Content like the other switches.
   */
  async sessionPermissionReply(
    sessionId: string,
    requestId: string,
    decision: "once" | "always" | "reject",
    message?: string,
  ): Promise<unknown> {
    return this.postNoContent(
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
      {
        decision,
        ...(message !== undefined ? { message } : {}),
      },
    );
  }

  /**
   * PUT /api/experimental/mcp/{server} — register an MCP server. Live-probed
   * on the real 2.3: answers 204 and auto-connects the server; connection
   * state lands on the /api/mcp listing.
   */
  async mcpAdd(name: string, config: Record<string, unknown>): Promise<unknown> {
    return this.putNoContent(`/api/experimental/mcp/${encodeURIComponent(name)}`, { config });
  }

  /** GET /api/mcp — registered MCP servers with connection status. */
  async mcpList(): Promise<unknown[]> {
    const payload = (await this.getJson("/api/mcp")) as { data?: unknown[] };
    return payload.data ?? [];
  }

  async sessionInterrupt(sessionId: string): Promise<unknown> {
    return this.postJson(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, {});
  }

  /**
   * GET /api/session/{id}/message — cursor-paginated NEWEST-FIRST (live
   * captured: each page carries `cursor.next`, a base64 continuation token).
   * Follows up to five pages and returns the aggregate in chronological
   * order, which is what the adapter's history replay and child hydration
   * expect. Without page-following, a child's trailing answer message lands
   * on page two and its text is silently lost (live-observed).
   */
  async sessionMessages(sessionId: string): Promise<unknown[]> {
    const collected: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const payload = (await this.getJson(
        `/api/session/${encodeURIComponent(sessionId)}/message${suffix}`,
      )) as { data?: unknown[]; cursor?: { next?: string | null } };
      collected.push(...(payload.data ?? []));
      const next = payload.cursor?.next;
      if (!next) break;
      cursor = next;
    }
    return collected.toReversed();
  }

  /**
   * GET /api/session/{id} — the single-session read (live-probed: carries id,
   * cost, tokens, time and location, richer than the list entries).
   */
  async sessionGet(sessionId: string): Promise<OpenCodeV2Session> {
    const payload = (await this.getJson(`/api/session/${encodeURIComponent(sessionId)}`)) as {
      data?: OpenCodeV2Session;
    };
    if (!payload.data?.id) {
      throw new OpenCodeV2Error(502, "OpenCode v2 session read returned no session.");
    }
    return payload.data;
  }

  /** DELETE /api/session/{id} — live-probed to answer 204. */
  async sessionDelete(sessionId: string): Promise<unknown> {
    return this.deleteNoContent(`/api/session/${encodeURIComponent(sessionId)}`);
  }

  /**
   * GET /api/session/active — live-probed `{data: {<sesId>: {type: "running"}}}`;
   * idle sessions are absent from the map, which is v1's status semantics.
   */
  async sessionActive(): Promise<Record<string, unknown>> {
    const payload = (await this.getJson("/api/session/active")) as {
      data?: Record<string, unknown>;
    };
    return payload.data ?? {};
  }

  /**
   * Subscribe to the /api/event SSE stream until the returned stop() is
   * called. `onStreamEnd` fires when the stream ends for any reason (server
   * close, watchdog abort, stop()) so callers can reconnect.
   */
  subscribeEvents(
    listener: (event: OpenCodeV2Event) => void,
    onStreamEnd?: () => void,
  ): () => void {
    const controller = new AbortController();
    void this.runEventStream(controller, listener, onStreamEnd).catch(() => {
      // The stream failures surface through onStreamEnd; nothing else to do.
    });
    return () => controller.abort();
  }

  private async runEventStream(
    controller: AbortController,
    listener: (event: OpenCodeV2Event) => void,
    onStreamEnd?: () => void,
  ): Promise<void> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/event`, {
        headers: { authorization: this.authorization, accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new OpenCodeV2Error(response.status, "OpenCode v2 event stream failed to connect.");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      // The real server keepalives with `: heartbeat` comment blocks; silence
      // past this budget means the connection died without a FIN, same job as
      // the 1.x consumer's watchdog.
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const armWatchdog = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(
          () => controller.abort(new Error("OpenCode v2 event stream watchdog fired")),
          this.watchdogMs,
        );
      };
      armWatchdog();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        armWatchdog();
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
          const parsed = parseSseEvent(rawEvent);
          if (parsed) listener(parsed);
        }
      }
      clearTimeout(watchdog);
    } finally {
      onStreamEnd?.();
    }
  }

  private async getJson(path: string): Promise<unknown> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { authorization: this.authorization, accept: "application/json" },
    });
    return assertJson(response, path);
  }

  private async postJson(path: string, body: Record<string, unknown>): Promise<unknown> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: this.authorization,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    return assertJson(response, path);
  }

  /** POST that settles on the real 2.3's 204 No Content switch responses. */
  private async postNoContent(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.writeNoContent("POST", path, body);
  }

  private async putNoContent(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.writeNoContent("PUT", path, body);
  }

  private async deleteNoContent(path: string): Promise<unknown> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "DELETE",
      headers: {
        authorization: this.authorization,
        accept: "application/json",
      },
    });
    if (response.status === 204) return undefined;
    return assertJson(response, path);
  }

  /** POST/PUT that settles on the real 2.3's 204 No Content responses. */
  private async writeNoContent(
    method: "POST" | "PUT",
    path: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: this.authorization,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (response.status === 204) return undefined;
    return assertJson(response, path);
  }
}

async function assertJson(
  response: {
    ok: boolean;
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  },
  path: string,
): Promise<unknown> {
  if (!response.ok) {
    throw new OpenCodeV2Error(response.status, `OpenCode v2 ${path} answered ${response.status}.`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new OpenCodeV2Error(
      502,
      `OpenCode v2 ${path} answered ${contentType || "without a content type"} instead of JSON.`,
    );
  }
  return JSON.parse(await response.text());
}

/** Parse one SSE block: data lines joined, comments (heartbeats) skipped. */
export function parseSseEvent(block: string): OpenCodeV2Event | null {
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    const parsed = JSON.parse(dataLines.join("\n")) as OpenCodeV2Event;
    if (typeof parsed?.type !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}
