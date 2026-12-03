import http from "node:http";
import { AddressInfo } from "node:net";
import { afterAll, describe, expect, test } from "vitest";
import {
  OpenCodeV2Client,
  OpenCodeV2Error,
  parseOpenCodeV2ServerPassword,
  parseSseEvent,
} from "./v2-client.js";

let server: http.Server;
let baseUrl: string;
let lastAuthorization: string | null = null;
let lastBody: unknown = null;

type SendJson = (status: number, body: string, type?: string) => void;

function readBodyAndReply(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  onBody: (body: unknown) => void,
): void {
  let raw = "";
  request.on("data", (chunk) => (raw += chunk));
  request.on("end", () => {
    lastBody = JSON.parse(raw);
    onBody(lastBody);
  });
}

/** The /api/session list/create routes. */
function routeSession(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: SendJson,
): boolean {
  const method = request.method ?? "";
  const path = request.url ?? "";
  if (path === "/api/session" && method === "GET") {
    send(200, JSON.stringify({ data: [{ id: "ses_list" }] }));
    return true;
  }
  if (path === "/api/session" && method === "POST") {
    readBodyAndReply(request, response, () => {
      send(200, JSON.stringify({ data: { id: "ses_new", location: { directory: "/tmp/x" } } }));
    });
    return true;
  }
  if (path === "/api/session/ses_new" && method === "GET") {
    send(
      200,
      JSON.stringify({ data: { id: "ses_new", cost: 3, time: { created: 1, updated: 2 } } }),
    );
    return true;
  }
  if (path === "/api/session/ses_new" && method === "DELETE") {
    response.writeHead(204);
    response.end();
    return true;
  }
  return false;
}

/** The /api/session/ses_new/... action routes. */
function routeSessionAction(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: SendJson,
): boolean {
  const method = request.method ?? "";
  const path = request.url ?? "";
  if (path === "/api/session/ses_new/prompt" && method === "POST") {
    send(200, JSON.stringify({ data: { admitted: true } }));
    return true;
  }
  // The real 2.3 answers the switch and reply endpoints with 204 No Content.
  if (path === "/api/session/ses_new/model" && method === "POST") {
    readBodyAndReply(request, response, () => {
      response.writeHead(204);
      response.end();
    });
    return true;
  }
  if (path === "/api/session/ses_new/agent" && method === "POST") {
    readBodyAndReply(request, response, () => {
      response.writeHead(204);
      response.end();
    });
    return true;
  }
  if (path === "/api/session/ses_new/interrupt" && method === "POST") {
    send(200, JSON.stringify({ data: { interrupted: true } }));
    return true;
  }
  if (path === "/api/session/ses_new/message" && method === "GET") {
    send(200, JSON.stringify({ data: [{ id: "msg_1" }] }));
    return true;
  }
  if (path === "/api/session/ses_new/permission" && method === "GET") {
    send(200, JSON.stringify({ data: [{ id: "per_1", action: "shell" }] }));
    return true;
  }
  if (path === "/api/session/ses_new/permission/per_1/reply" && method === "POST") {
    readBodyAndReply(request, response, () => {
      response.writeHead(204);
      response.end();
    });
    return true;
  }
  return false;
}

/** The metadata and failure-surface routes. */
function routeMisc(url: string, send: SendJson): boolean {
  if (url === "/api/info") {
    send(200, JSON.stringify({ version: "2.3.0" }));
    return true;
  }
  if (url === "/api/model") {
    send(200, JSON.stringify({ data: [{ id: "m1" }] }));
    return true;
  }
  if (url === "/api/spa-trap") {
    send(200, "<!doctype html><html></html>", "text/html");
    return true;
  }
  if (url === "/api/denied") {
    send(401, JSON.stringify({ _tag: "UnauthorizedError" }));
    return true;
  }
  return false;
}

/** The experimental MCP registration and listing routes. */
function routeMcp(request: http.IncomingMessage, response: http.ServerResponse): boolean {
  if (request.method === "PUT" && request.url === "/api/experimental/mcp/probe") {
    readBodyAndReply(request, response, () => {
      response.writeHead(204);
      response.end();
    });
    return true;
  }
  if (request.method === "GET" && request.url === "/api/mcp") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ name: "probe", status: { status: "pending" } }] }));
    return true;
  }
  return false;
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    lastAuthorization = request.headers.authorization ?? null;
    const send: SendJson = (status, body, type = "application/json") => {
      response.writeHead(status, { "content-type": type });
      response.end(body);
    };
    if (routeSession(request, response, send)) return;
    if (routeSessionAction(request, response, send)) return;
    if (routeMcp(request, response)) return;
    if (routeMisc(request.url ?? "", send)) return;
    if (request.url === "/api/event") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"type":"server.connected","data":{}}\n\n');
      response.write(": heartbeat\n\n");
      response.write('data: {"type":"session.created","data":{"id":"ses_1"}}\n\n');
      setTimeout(() => response.end(), 50);
      return;
    }
    send(404, JSON.stringify({}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function client() {
  return new OpenCodeV2Client({ baseUrl, password: "secret" });
}

import { beforeAll } from "vitest";

describe("opencode v2 client", () => {
  test("parses the serve password line and rejects other lines", () => {
    expect(parseOpenCodeV2ServerPassword("server password abc123 ")).toBe("abc123");
    expect(parseOpenCodeV2ServerPassword("server listening on http://x")).toBeNull();
    expect(parseOpenCodeV2ServerPassword("random noise")).toBeNull();
  });

  test("authorizes with Basic opencode:<password>", async () => {
    await client().info();
    const expected = `Basic ${Buffer.from("opencode:secret").toString("base64")}`;
    expect(lastAuthorization).toBe(expected);
  });

  test("lists, creates, prompts, interrupts and reads messages", async () => {
    const api = client();
    await expect(api.sessionList()).resolves.toEqual([{ id: "ses_list" }]);
    const session = await api.sessionCreate("/tmp/x");
    expect(session.id).toBe("ses_new");
    expect(lastBody).toEqual({ directory: "/tmp/x" });
    await expect(api.sessionPrompt("ses_new", { parts: [] })).resolves.toEqual({
      data: { admitted: true },
    });
    await expect(api.sessionInterrupt("ses_new")).resolves.toEqual({
      data: { interrupted: true },
    });
    await expect(api.sessionMessages("ses_new")).resolves.toEqual([{ id: "msg_1" }]);
    await expect(api.models()).resolves.toEqual([{ id: "m1" }]);
  });

  test("switches the session model and agent over the 204 endpoints", async () => {
    const api = client();
    await expect(
      api.sessionSwitchModel("ses_new", { id: "m1", providerID: "opencode" }),
    ).resolves.toBeUndefined();
    expect(lastBody).toEqual({ model: { id: "m1", providerID: "opencode" } });
    await expect(api.sessionSwitchAgent("ses_new", "build")).resolves.toBeUndefined();
    expect(lastBody).toEqual({ agent: "build" });
    // Unknown /api routes answer 404 on the real 2.3 — the switch must fail
    // closed instead of treating the miss as success.
    await expect(
      api.sessionSwitchModel("ses_missing", { id: "m1", providerID: "opencode" }),
    ).rejects.toMatchObject({ name: "OpenCodeV2Error", status: 404 });
  });

  test("ends silent event streams through the watchdog", async () => {
    const api = new OpenCodeV2Client({
      baseUrl: "http://127.0.0.1:1",
      password: "secret",
      watchdogMs: 40,
      fetchImpl: (async (_url: string, init?: { signal?: AbortSignal }) => ({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        body: {
          getReader: () => ({
            read: () =>
              new Promise((_resolve, reject) => {
                // Like a real fetch body reader, the pending read rejects on
                // abort; it never delivers anything else.
                init?.signal?.addEventListener(
                  "abort",
                  () => reject(init.signal?.reason ?? new Error("aborted")),
                  { once: true },
                );
              }),
          }),
        },
      })) as unknown as typeof fetch,
    });
    let streamEnded = false;
    await new Promise<void>((resolve) => {
      api.subscribeEvents(
        () => undefined,
        () => {
          streamEnded = true;
          resolve();
        },
      );
    });
    expect(streamEnded).toBe(true);
  });

  test("registers and lists MCP servers over the experimental endpoints", async () => {
    const api = client();
    await expect(
      api.mcpAdd("probe", { type: "local", command: ["false"] }),
    ).resolves.toBeUndefined();
    expect(lastBody).toEqual({ config: { type: "local", command: ["false"] } });
    await expect(api.mcpList()).resolves.toEqual([
      { name: "probe", status: { status: "pending" } },
    ]);
    // Unknown servers answer 404 on the real 2.3 — fail closed.
    await expect(api.mcpAdd("other", { type: "local", command: ["false"] })).rejects.toMatchObject({
      name: "OpenCodeV2Error",
      status: 404,
    });
  });

  test("lists pending permissions and replies over the session endpoints", async () => {
    const api = client();
    await expect(api.sessionPermissionList("ses_new")).resolves.toEqual([
      { id: "per_1", action: "shell" },
    ]);
    await expect(api.sessionPermissionReply("ses_new", "per_1", "once")).resolves.toBeUndefined();
    expect(lastBody).toEqual({ decision: "once" });
    await expect(
      api.sessionPermissionReply("ses_new", "per_1", "reject", "not allowed"),
    ).resolves.toBeUndefined();
    expect(lastBody).toEqual({ decision: "reject", message: "not allowed" });
    await expect(api.sessionPermissionList("ses_missing")).rejects.toMatchObject({
      name: "OpenCodeV2Error",
      status: 404,
    });
  });

  test("refuses the SPA HTML trap and reports non-2xx statuses", async () => {
    const api = new OpenCodeV2Client({ baseUrl, password: "secret" });
    await expect(api.getJson("/api/spa-trap")).rejects.toMatchObject({ name: "OpenCodeV2Error" });
    await expect(api.getJson("/api/denied")).rejects.toMatchObject({
      name: "OpenCodeV2Error",
      status: 401,
    });
    expect(new OpenCodeV2Error(401, "denied").status).toBe(401);
  });

  test("parses SSE events and skips heartbeat comments", () => {
    expect(parseSseEvent('data: {"type":"a"}')).toEqual({ type: "a" });
    expect(parseSseEvent(": heartbeat")).toBeNull();
    expect(parseSseEvent("data: not-json")).toBeNull();
    expect(parseSseEvent('data: {"noType":1}')).toBeNull();
  });

  test("streams events from /api/event until the server ends the response", async () => {
    const events: string[] = [];
    const stop = client().subscribeEvents((event) => events.push(event.type));
    await new Promise((resolve) => setTimeout(resolve, 150));
    stop();
    expect(events).toEqual(["server.connected", "session.created"]);
  });
});
