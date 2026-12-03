import { afterEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { createCodexAppServerChildProcess } from "./test-utils/fake-app-server.js";
import { CodexAppServerClient } from "./app-server-transport.js";
vi.mock("../../../../utils/tree-kill.js", () => ({
  terminateWithTreeKill: vi.fn(async () => "terminated"),
}));
afterEach(() => vi.useRealTimers());
function errorObservationFixture() {
  const child = createCodexAppServerChildProcess();
  const events: import("./app-server-transport.js").CodexTransportObservation[] = [];
  let getReceipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const client = new CodexAppServerClient(
    child,
    createTestLogger(),
    () => ({ sessionId: "fixed-test-session", turnId: "fixed-test-turn" }),
    {
      observe: (event) => events.push(event),
      captureReceipt: (get) => {
        getReceipt = get;
      },
    },
  );
  const handler = vi.fn();
  client.setNotificationHandler(handler);
  return {
    child,
    client,
    events,
    handler,
    receipt: () => getReceipt?.(),
    async close() {
      await client.dispose();
      child.stdout.end();
      child.stderr.end();
      child.stdin.end();
    },
  };
}
test("malformed HTTP error payload is invalid rather than a non-HTTP status", async () => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({
        method: "error",
        params: { error: { codexErrorInfo: { httpConnectionFailed: null } }, willRetry: false },
      })}\n`,
    );
    expect(fixture.events).toMatchObject([
      {
        type: "notification",
        method: "error",
        unknownMethodHash: null,
        errorSummary: {
          kind: "httpConnectionFailed",
          httpStatusCode: null,
          httpStatusClass: "invalid",
          willRetry: false,
          projection: "invalid",
        },
      },
    ]);
  } finally {
    await fixture.close();
  }
});
test.each([
  "contextWindowExceeded",
  "sessionBudgetExceeded",
  "usageLimitExceeded",
  "serverOverloaded",
  "cyberPolicy",
  "internalServerError",
  "unauthorized",
  "badRequest",
  "threadRollbackFailed",
  "sandboxError",
  "other",
])("observes closed error tag %s without inferring an HTTP status", async (kind) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: kind }, willRetry: false } })}\n`,
    );
    expect(fixture.events).toMatchObject([
      {
        type: "notification",
        method: "error",
        unknownMethodHash: null,
        errorSummary: {
          kind,
          httpStatusCode: null,
          httpStatusClass: "not_applicable",
          willRetry: false,
          projection: "recognized",
        },
      },
    ]);
  } finally {
    await fixture.close();
  }
});
test.each([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
])("observes HTTP status only from the known %s payload", async (kind) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: { [kind]: { httpStatusCode: 429 } } }, willRetry: true } })}\n`,
    );
    expect(fixture.events).toMatchObject([
      {
        errorSummary: {
          kind,
          httpStatusCode: 429,
          httpStatusClass: "allowlisted",
          willRetry: true,
        },
      },
    ]);
  } finally {
    await fixture.close();
  }
});
test.each([
  { status: null, statusClass: "not_provided", projection: "recognized" },
  { status: undefined, statusClass: "not_provided", projection: "recognized" },
  { status: 418, statusClass: "other", projection: "recognized" },
  { status: "503", statusClass: "invalid", projection: "invalid" },
  { status: 400.5, statusClass: "invalid", projection: "invalid" },
  { status: 600, statusClass: "invalid", projection: "invalid" },
])("does not emit unsupported HTTP status $status", async ({ status, statusClass, projection }) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: status } } }, willRetry: true } })}\n`,
    );
    expect(fixture.events).toMatchObject([
      { errorSummary: { httpStatusCode: null, httpStatusClass: statusClass, projection } },
    ]);
  } finally {
    await fixture.close();
  }
});
test.each([
  { info: null, retry: false, kind: "none", projection: "recognized" },
  { info: "SENTINEL_PRIVATE_UNKNOWN", retry: true, kind: "unknown", projection: "unknown" },
  { info: "x".repeat(65), retry: true, kind: "unknown", projection: "invalid" },
  { info: { SENTINEL_PRIVATE_UNKNOWN: {} }, retry: true, kind: "unknown", projection: "unknown" },
  {
    info: { httpConnectionFailed: {}, responseStreamDisconnected: {} },
    retry: true,
    kind: "unknown",
    projection: "invalid",
  },
  {
    info: { activeTurnNotSteerable: { turnKind: "SENTINEL_PRIVATE_KIND" } },
    retry: false,
    kind: "activeTurnNotSteerable",
    projection: "recognized",
  },
  { info: "unauthorized", retry: "true", kind: "unauthorized", projection: "invalid" },
  { info: "unauthorized", retry: undefined, kind: "unauthorized", projection: "invalid" },
])("classifies only consumed error fields case %#", async ({ info, retry, kind, projection }) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: info }, willRetry: retry } })}\n`,
    );
    expect(fixture.events).toMatchObject([
      { errorSummary: { kind, projection, willRetry: typeof retry === "boolean" ? retry : null } },
    ]);
    expect(JSON.stringify(fixture.events)).not.toContain("SENTINEL_PRIVATE");
  } finally {
    await fixture.close();
  }
});
test("projection never reads private getters or freezes original notification params", async () => {
  const fixture = errorObservationFixture();
  const privateGetter = vi.fn(() => {
    throw new Error("SENTINEL_PRIVATE_GETTER");
  });
  const params = {
    error: { codexErrorInfo: "unauthorized" },
    willRetry: false,
  };
  for (const key of ["message", "additionalDetails"])
    Object.defineProperty(params.error, key, { get: privateGetter });
  for (const key of ["threadId", "turnId", "SENTINEL_PRIVATE_UNKNOWN"])
    Object.defineProperty(params, key, { get: privateGetter });
  const parser = vi.spyOn(JSON, "parse").mockReturnValueOnce({ method: "error", params });
  try {
    fixture.child.stdout.write('{"method":"error","params":{}}\n');
    expect(privateGetter).not.toHaveBeenCalled();
    expect(fixture.handler.mock.calls[0][1]).toBe(params);
    expect(Object.isFrozen(params)).toBe(false);
    expect(Object.isFrozen(params.error)).toBe(false);
    const notification = fixture.events.find((event) => event.type === "notification");
    expect(notification).toHaveProperty("errorSummary");
    expect(Object.isFrozen(notification)).toBe(true);
    expect(Object.isFrozen(notification?.errorSummary)).toBe(true);
    expect(JSON.stringify(fixture.events)).not.toContain("SENTINEL_PRIVATE");
  } finally {
    parser.mockRestore();
    await fixture.close();
  }
});
test("whole projection failure marks incomplete but preserves notification and request dispatch", async () => {
  const fixture = errorObservationFixture();
  const params = { error: { codexErrorInfo: "unauthorized" }, willRetry: false };
  const descriptor = vi.spyOn(Object, "getOwnPropertyDescriptor").mockImplementationOnce(() => {
    throw new Error("SENTINEL_PRIVATE_PROJECTION");
  });
  try {
    fixture.child.stdout.write(`${JSON.stringify({ method: "error", params })}\n`);
    expect(fixture.events).toMatchObject([
      { errorSummary: { kind: "unknown", projection: "invalid", willRetry: null } },
    ]);
    expect(fixture.handler).toHaveBeenCalledExactlyOnceWith("error", params);
    expect(fixture.receipt()?.incomplete).toBe(true);
    expect(JSON.stringify({ events: fixture.events, receipt: fixture.receipt() })).not.toContain(
      "SENTINEL_PRIVATE",
    );
    const request = fixture.client.request("turn/start", {});
    fixture.child.stdout.write('{"id":1,"result":{"accepted":true}}\n');
    await expect(request).resolves.toEqual({ accepted: true });
  } finally {
    descriptor.mockRestore();
    await fixture.close();
  }
});
test("error observer failure cannot suppress original notification dispatch", async () => {
  const child = createCodexAppServerChildProcess();
  let receipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const handler = vi.fn();
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: () => {
      throw new Error("SENTINEL_PRIVATE_OBSERVER");
    },
    captureReceipt: (get) => {
      receipt = get;
    },
  });
  client.setNotificationHandler(handler);
  const params = { error: { codexErrorInfo: "unauthorized" }, willRetry: false };
  try {
    child.stdout.write(`${JSON.stringify({ method: "error", params })}\n`);
    expect(handler).toHaveBeenCalledExactlyOnceWith("error", params);
    expect(receipt?.()).toMatchObject({ observerFailures: 1, incomplete: true });
    expect(JSON.stringify(receipt?.())).not.toContain("SENTINEL_PRIVATE");
  } finally {
    await client.dispose();
    child.stdout.end();
    child.stderr.end();
    child.stdin.end();
  }
});
test("observes structured retry error without exposing private notification fields or changing dispatch", async () => {
  const child = createCodexAppServerChildProcess();
  const events: import("./app-server-transport.js").CodexTransportObservation[] = [];
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: (event) => events.push(event),
    captureReceipt: () => undefined,
  });
  const handler = vi.fn();
  client.setNotificationHandler(handler);
  const params = {
    error: {
      message: "SENTINEL_PRIVATE_MESSAGE",
      additionalDetails: "SENTINEL_PRIVATE_DETAILS",
      codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 503 } },
    },
    willRetry: true,
    threadId: "SENTINEL_PRIVATE_THREAD",
    turnId: "SENTINEL_PRIVATE_TURN",
  };
  try {
    child.stdout.write(`${JSON.stringify({ method: "error", params })}\n`);
    expect(events).toMatchObject([
      {
        type: "notification",
        method: "error",
        unknownMethodHash: null,
        errorSummary: {
          kind: "responseStreamConnectionFailed",
          httpStatusCode: 503,
          httpStatusClass: "allowlisted",
          willRetry: true,
          projection: "recognized",
        },
      },
    ]);
    expect(handler).toHaveBeenCalledExactlyOnceWith("error", params);
    expect(JSON.stringify(events)).not.toContain("SENTINEL_PRIVATE");
  } finally {
    await client.dispose();
    child.stdout.end();
    child.stderr.end();
    child.stdin.end();
  }
});
test("dispose rejects pending requests and clears timers before normal shutdown", async () => {
  vi.useFakeTimers();
  const child = createCodexAppServerChildProcess();
  const client = new CodexAppServerClient(child, createTestLogger());
  const request = client.request("turn/start", {});
  const settled = request.then(
    () => "ok",
    () => "disposed",
  );
  await client.dispose();
  expect(vi.getTimerCount()).toBe(0);
  await expect(settled).resolves.toBe("disposed");
  child.stdout.write('{"id":1,"result":{"late":true}}\n');
  await client.dispose();
  child.stdout.end();
  child.stderr.end();
  child.stdin.end();
});

test("observes write vs matched ACK, sanitized notifications and stderr, immutable receipt", async () => {
  const child = createCodexAppServerChildProcess();
  const events: import("./app-server-transport.js").CodexTransportObservation[] = [];
  let receipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: (e) => events.push(e),
    captureReceipt: (get) => {
      receipt = get;
    },
  });
  const originalWrite = child.stdin.write.bind(child.stdin);
  vi.spyOn(child.stdin, "write").mockImplementation(
    (...args: Parameters<typeof child.stdin.write>) => {
      originalWrite(...args);
      return false;
    },
  );
  const request = client.request("turn/start", { secret: "SENTINEL_PRIVATE" });
  expect(events[0]).toMatchObject({ type: "write_returned", acceptedIntoBuffer: false });
  expect(events.map((e) => e.type)).toEqual(["write_returned"]);
  child.stdout.write('{"id":999,"result":"SENTINEL_PRIVATE"}\n');
  expect(events.map((e) => e.type)).toEqual(["write_returned"]);
  child.stdout.write('{"id":1,"result":{"secret":"SENTINEL_PRIVATE"}}\n');
  await expect(request).resolves.toEqual({ secret: "SENTINEL_PRIVATE" });
  child.stdout.write('{"method":"SENTINEL_PRIVATE","params":{"secret":"SENTINEL_PRIVATE"}}\n');
  child.stderr.write("SENTINEL_PRIVATE");
  expect(receipt?.().stderr.bytes).toBe(16);
  expect(events.map((e) => e.type)).toEqual(["write_returned", "response_matched", "notification"]);
  child.emit("close", 0, null);
  expect(receipt?.().close).toEqual({ code: 0, signal: null, disposed: false });
  expect(Object.isFrozen(receipt?.())).toBe(true);
  expect(JSON.stringify({ events, receipt: receipt?.() })).not.toContain("SENTINEL_PRIVATE");
  await client.dispose();
  child.stdout.end();
  child.stderr.end();
  child.stdin.end();
});

test("capture and event observer faults remain visible without changing original outcomes", async () => {
  const child = createCodexAppServerChildProcess();
  let receipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: () => {
      throw new Error("SENTINEL_PRIVATE");
    },
    captureReceipt: (get) => {
      receipt = get;
      throw new Error("SENTINEL_PRIVATE");
    },
  });
  const request = client.request("turn/start", {});
  child.stdout.write('{"id":1,"error":{"code":-32602,"message":"actual provider error"}}\n');
  await expect(request).rejects.toThrow("actual provider error");
  expect(receipt?.().observerFailures).toBe(3);
  expect(receipt?.().incomplete).toBe(true);
  expect(JSON.stringify(receipt?.())).not.toContain("SENTINEL_PRIVATE");
  await client.dispose();
  child.stdout.end();
  child.stderr.end();
  child.stdin.end();
});

test("timeout remains actual rejection and bounded stderr prefix/callback cap mark diagnostic incomplete", async () => {
  vi.useFakeTimers();
  const child = createCodexAppServerChildProcess();
  const events: import("./app-server-transport.js").CodexTransportObservation[] = [];
  let receipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: (e) => events.push(e),
    captureReceipt: (get) => {
      receipt = get;
    },
  });
  const request = client.request("turn/start", {}, 10).catch((e) => e);
  await vi.advanceTimersByTimeAsync(10);
  expect(await request).toBeInstanceOf(Error);
  expect(events.map((e) => e.type)).toEqual(["write_returned", "timeout"]);
  child.stderr.write(Buffer.alloc(70000, 65));
  expect(receipt?.().stderr).toMatchObject({ bytes: 70000, prefixBytes: 65536, overflow: true });
  for (let i = 0; i < 130; i++) child.stdout.write('{"method":"turn/started","params":{}}\n');
  expect(receipt?.()).toMatchObject({ capped: true, incomplete: true, emitted: 128 });
  await client.dispose();
  child.stdout.end();
  child.stderr.end();
  child.stdin.end();
});

test("correlation limit never changes requests and unknown oversized methods remain private", async () => {
  const child = createCodexAppServerChildProcess();
  const events: import("./app-server-transport.js").CodexTransportObservation[] = [];
  let receipt:
    | (() => import("./app-server-transport.js").CodexTransportObservationReceipt)
    | undefined;
  const client = new CodexAppServerClient(child, createTestLogger(), () => ({}), {
    observe: (event) => events.push(event),
    captureReceipt: (get) => {
      receipt = get;
    },
  });
  const requests = Array.from({ length: 65 }, () =>
    client.request("turn/start", {}).catch(() => "disposed"),
  );
  expect(receipt?.()).toMatchObject({ pendingCorrelations: 64, incomplete: true });
  child.stdout.write(
    JSON.stringify({
      method: "SENTINEL_PRIVATE".repeat(30),
      params: { secret: "SENTINEL_PRIVATE" },
    }) + "\n",
  );
  child.stdout.write('{"method":"__proto__","params":{}}\n');
  expect(
    events.filter((event) => event.type === "notification").map((event) => event.method),
  ).toEqual(["other", "other"]);
  expect(JSON.stringify(events)).not.toContain("SENTINEL_PRIVATE");
  await client.dispose();
  expect(await Promise.all(requests)).toEqual(Array(65).fill("disposed"));
  expect(receipt?.().pendingCorrelations).toBe(0);
  child.stdout.end();
  child.stderr.end();
  child.stdin.end();
});

test("infers closed response-read text category without retaining private suffix", async () => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, message: "Reconnecting... 2/5", additionalDetails: "Error while reading the server response: timeout, request id: SECRET_ID https://SECRET_URL" }, willRetry: true } })}\n`,
    );
    const event = fixture.events[0];
    expect(event).toHaveProperty("errorTextSummary", {
      provenance: "inferred_text",
      detailsStatus: "recognized",
      category: "response_read_failed",
      stage: "response_stream",
      transportHint: "unknown",
      inferredHttpStatusCode: null,
      retryNotice: true,
    });
    expect(JSON.stringify(event)).not.toContain("SECRET");
    expect(fixture.handler).toHaveBeenCalledOnce();
  } finally {
    await fixture.close();
  }
});

test.each([
  ["Connection failed: timeout", "connection_failed", "timeout", null],
  ["Connection failed: network error: SECRET_URL", "connection_failed", "network", null],
  [
    "Connection failed: request build error: SECRET_KEY",
    "connection_failed",
    "request_build",
    null,
  ],
  ["Error while reading the server response: timeout", "response_read_failed", "timeout", null],
  [
    "stream disconnected before completion: SECRET_BODY",
    "stream_before_completion",
    "unknown",
    null,
  ],
  ["request timed out", "request_timeout", "unknown", null],
  ["timeout", "timeout", "unknown", null],
  ["unexpected status 401: SECRET_BODY", "unexpected_http_status", "unknown", 401],
  ["unexpected status 401evil SECRET_BODY", "unexpected_http_status", "unknown", null],
  ["unexpected status 4010 SECRET_BODY", "unexpected_http_status", "unknown", null],
  ["unexpected status ٤٠١: SECRET_BODY", "unexpected_http_status", "unknown", null],
  ["unexpected status 418: SECRET_BODY", "unexpected_http_status", "unknown", null],
  ["SECRET_BODY timeout auth DNS TLS", "unknown", "unknown", null],
])("closed text inference for %s", async (details, category, hint, status) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: null, additionalDetails: details, message: "SECRET_MESSAGE" }, willRetry: true } })}\n`,
    );
    const event = fixture.events[0];
    expect(event).toMatchObject({
      errorTextSummary: {
        provenance: "inferred_text",
        category,
        transportHint: hint,
        inferredHttpStatusCode: status,
        retryNotice: false,
      },
    });
    if (event.type !== "notification") throw new Error("Expected notification");
    expect(Object.isFrozen(event.errorTextSummary)).toBe(true);
    expect(JSON.stringify(event)).not.toContain("SECRET");
  } finally {
    await fixture.close();
  }
});
test.each([
  [null, "absent"],
  [123, "nonstring"],
  ["x".repeat(8193), "oversize"],
  ["x".repeat(8192), "unknown"],
  ["\nConnection failed: timeout", "unknown"],
  ["((.*)+)+SECRET", "unknown"],
])("bounded text field classification %s", async (details, status) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: null, additionalDetails: details }, willRetry: false } })}\n`,
    );
    expect(fixture.events[0]).toMatchObject({ errorTextSummary: { detailsStatus: status } });
  } finally {
    await fixture.close();
  }
});
test.each([
  "Reconnecting... 1/3",
  "Reconnecting... 01/003",
  "Reconnecting... 1/3 SECRET",
  "Reconnecting... ١/٣",
])("retry notice whole fixed grammar %s", async (message) => {
  const fixture = errorObservationFixture();
  try {
    fixture.child.stdout.write(
      `${JSON.stringify({ method: "error", params: { error: { codexErrorInfo: null, message }, willRetry: true } })}\n`,
    );
    expect(fixture.events[0]).toMatchObject({
      errorTextSummary: {
        retryNotice: message === "Reconnecting... 1/3" || message === "Reconnecting... 01/003",
      },
    });
  } finally {
    await fixture.close();
  }
});
