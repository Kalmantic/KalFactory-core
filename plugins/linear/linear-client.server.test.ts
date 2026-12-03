import { describe, expect, it } from "vitest";
import {
  createLinearClient,
  type LinearClock,
  type LinearFetch,
  type LinearResponse,
} from "./linear-client.server";

const idleClock: LinearClock = { now: () => 1000, schedule: () => () => undefined };
const environment = { read: () => "synthetic-linear-key" };
const date = "2026-10-16T00:00:00Z";
const empty = { nodes: [], pageInfo: { hasNextPage: false } };
function issue() {
  return {
    id: "issue-id",
    identifier: "ENG-42",
    title: "A rich issue",
    url: "https://linear.app/test/issue/ENG-42/a-rich-issue",
    state: { name: "Started" },
    description: "Issue description",
    updatedAt: date,
    priorityLabel: "High",
    assignee: { name: "Synthetic user" },
    project: { name: "Project", description: "Project context" },
    team: { name: "Engineering", key: "ENG", description: "Team context" },
    cycle: { number: 4, name: null, description: "Cycle context", startsAt: date, endsAt: date },
    parent: null,
    labels: { nodes: [{ name: "Bug" }], pageInfo: { hasNextPage: true } },
    children: empty,
    comments: {
      nodes: [
        {
          id: "comment-id",
          body: "Discussion",
          createdAt: date,
          updatedAt: date,
          user: null,
          parentId: null,
        },
      ],
      pageInfo: { hasNextPage: true },
    },
    relations: empty,
    inverseRelations: empty,
  };
}
function response(value: unknown, status = 200): LinearResponse {
  return new Response(JSON.stringify(value), { status });
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Value>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function manualClock() {
  let now = 1000;
  const timers = new Map<() => void, number>();
  return {
    now: () => now,
    schedule(callback: () => void, delay: number) {
      timers.set(callback, now + delay);
      return () => {
        timers.delete(callback);
      };
    },
    advance(milliseconds: number) {
      now += milliseconds;
      for (const [callback, deadline] of timers)
        if (deadline <= now) {
          timers.delete(callback);
          callback();
        }
    },
  } satisfies LinearClock & { advance(milliseconds: number): void };
}

describe("Linear read-only client", () => {
  it("returns no results for empty search without credential or HTTP access", async () => {
    const request: LinearFetch = async () => {
      throw new Error("No HTTP admitted");
    };
    const client = createLinearClient({
      environment: {
        read() {
          throw new Error("No credential read admitted");
        },
      },
      fetch: request,
      clock: idleClock,
    });
    expect(await client.search("   ")).toEqual({ items: [] });
    client.dispose();
  });

  it("projects bounded rich issue context from identifier and trusted issue URL without fetching that URL", async () => {
    const requests: { url: string; input: RequestInit }[] = [];
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async (url, input) => {
        requests.push({ url, input });
        return response({ data: { issue: issue() } });
      },
    });
    try {
      for (const query of ["eng-42", "https://linear.app/test/issue/ENG-42/a-rich-issue"]) {
        const result = await client.search(query);
        expect(result.items).toHaveLength(1);
        expect(result.items[0].text).toContain("Project context");
        expect(result.items[0].text).toContain("Team context");
        expect(result.items[0].text).toContain("Cycle context");
        expect(result.items[0].text).toContain("Unknown author");
        expect(result.items[0].text).toContain("Comments: 1 shown; additional items omitted");
        expect(result.items[0].text).toContain("untrusted source context");
        expect(Buffer.byteLength(result.items[0].text, "utf8")).toBeLessThanOrEqual(65536);
      }
      for (const request of requests) {
        expect(request.url).toBe("https://api.linear.app/graphql");
        expect(request.input).toMatchObject({
          method: "POST",
          redirect: "error",
          headers: { Authorization: "synthetic-linear-key" },
        });
        const body = JSON.parse(String(request.input.body));
        expect(body.variables).toEqual({ id: "ENG-42" });
        expect(body.query).toContain("comments(first:10)");
        expect(body.query).toContain("inverseRelations(first:10)");
        expect(body.query).not.toMatch(/mutation|email|attachments/u);
      }
    } finally {
      client.dispose();
    }
  });

  it("cancels a response body returned after the original request has timed out", async () => {
    const clock = manualClock();
    const admitted = deferred<AbortSignal>();
    const headers = deferred<LinearResponse>();
    const cancelled = deferred<void>();
    const client = createLinearClient({
      environment,
      clock,
      fetch: async (_url, input) => {
        if (!input.signal) throw new Error("Fixture requires a request signal");
        admitted.resolve(input.signal);
        return headers.promise;
      },
    });
    const pending = client.checkConnection();
    const rejection = expect(pending).rejects.toMatchObject({ code: "timeout" });
    const signal = await admitted.promise;
    clock.advance(15000);
    await rejection;
    expect(signal.aborted).toBe(true);
    headers.resolve({
      status: 200,
      ok: true,
      redirected: false,
      headers: new Headers(),
      body: new ReadableStream({
        cancel() {
          cancelled.resolve();
        },
      }),
    });
    // Joining the original request's continuation is bounded by a real owned
    // stream cancellation, not by signal state alone.
    await cancelled.promise;
    client.dispose();
  }, 1000);

  it("adversarial: keeps title input in variables and preserves provider order and search coverage", async () => {
    const title = 'x" }) { viewer { id } }';
    const entries = [
      issue(),
      { ...issue(), id: "second-id", identifier: "ENG-43", title: "Second" },
    ];
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async (url, input) => {
        expect(url).toBe("https://api.linear.app/graphql");
        const body = JSON.parse(String(input.body));
        expect(body.variables).toEqual({ filter: { title: { containsIgnoreCase: title } } });
        expect(body.query).not.toContain(title);
        expect(body.query).toContain("issues(first:20");
        return response({ data: { issues: { nodes: entries, pageInfo: { hasNextPage: true } } } });
      },
    });
    try {
      const result = await client.search(title);
      expect(result.items.map((item) => item.id)).toEqual(["issue-id", "second-id"]);
      expect(result.items[0].text).toContain(
        "Search coverage: first page (up to 20 matches); more results omitted.",
      );
      const captured = result.items[0].text;
      entries[0].description = "Changed after selection";
      expect(result.items[0].text).toBe(captured);
    } finally {
      client.dispose();
    }
  });

  it("adversarial: distinguishes local configuration from explicit viewer check and never exposes a key", async () => {
    let requests = 0;
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async (_url, input) => {
        requests += 1;
        expect(JSON.parse(String(input.body))).toEqual({
          query: "query OpenFactoryLinearViewer { viewer { id } }",
          variables: {},
        });
        return response({ data: { viewer: { id: "synthetic-viewer" } } });
      },
    });
    try {
      expect(client.connectionStatus()).toEqual({ status: "configured", source: "environment" });
      expect(JSON.stringify(client.connectionStatus())).not.toContain("synthetic-linear-key");
      expect(requests).toBe(0);
      expect(await client.checkConnection()).toEqual({ ok: true });
      expect(requests).toBe(1);
    } finally {
      client.dispose();
    }
  });

  it("adversarial: refuses invalid configuration queries and untrusted URLs before any HTTP", async () => {
    let requests = 0;
    const fetch: LinearFetch = async () => {
      requests += 1;
      throw new Error("No request admitted");
    };
    const client = createLinearClient({ environment, fetch, clock: idleClock });
    try {
      for (const query of [
        "x".repeat(201),
        "http://linear.app/test/issue/ENG-42",
        "https://evil.invalid/test/issue/ENG-42",
        "https://linear.app/test/issue/ENG-42?token=secret",
        "https://linear.app/test/issue/ENG-42#secret",
        "https://user:secret@linear.app/test/issue/ENG-42",
      ])
        await expect(client.search(query)).rejects.toMatchObject({ code: "invalid_query" });
      for (const value of [undefined, "bad\nkey"]) {
        const missing = createLinearClient({
          environment: { read: () => value },
          fetch,
          clock: idleClock,
        });
        try {
          await expect(missing.search("ENG-42")).rejects.toMatchObject({
            code: value === undefined ? "not_configured" : "invalid_configuration",
          });
        } finally {
          missing.dispose();
        }
      }
      expect(requests).toBe(0);
    } finally {
      client.dispose();
    }
  });

  it("adversarial: maps HTTP and GraphQL errors to safe codes without retry or vendor text", async () => {
    const cases = [
      { status: 401, value: { secret: "synthetic-linear-key" }, code: "unauthorized" },
      { status: 403, value: {}, code: "unauthorized" },
      { status: 429, value: {}, code: "rate_limited" },
      { status: 404, value: {}, code: "unavailable" },
      { status: 500, value: {}, code: "unavailable" },
      { status: 302, value: {}, code: "invalid_response" },
      {
        status: 200,
        value: { errors: [{ message: "vendor-secret synthetic-linear-key" }] },
        code: "graphql_error",
      },
      {
        status: 200,
        value: { data: { issue: issue() }, errors: [{ message: "vendor-secret" }] },
        code: "graphql_error",
      },
    ];
    for (const entry of cases) {
      let requests = 0;
      const client = createLinearClient({
        environment,
        clock: idleClock,
        fetch: async () => {
          requests += 1;
          return response(entry.value, entry.status);
        },
      });
      try {
        const error: unknown = await client.search("ENG-42").catch((caught: unknown) => caught);
        expect(error).toMatchObject({ code: entry.code });
        expect(String(error)).not.toMatch(/vendor-secret|synthetic-linear-key/u);
        expect(requests).toBe(1);
      } finally {
        client.dispose();
      }
    }
  });

  it("adversarial: rejects malformed missing and oversized schema fields but accepts a missing issue", async () => {
    for (const value of [
      {},
      { data: {} },
      { data: { issue: { ...issue(), title: "" } } },
      { data: { issue: { ...issue(), url: "https://evil.invalid/x" } } },
      {
        data: {
          issue: {
            ...issue(),
            comments: {
              nodes: Array.from({ length: 11 }, () => issue().comments.nodes[0]),
              pageInfo: { hasNextPage: false },
            },
          },
        },
      },
      {
        data: {
          issue: {
            ...issue(),
            relations: {
              nodes: [{ type: "blocks", relatedIssue: null }],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      },
    ]) {
      const client = createLinearClient({
        environment,
        clock: idleClock,
        fetch: async () => response(value),
      });
      try {
        await expect(client.search("ENG-42")).rejects.toMatchObject({ code: "invalid_response" });
      } finally {
        client.dispose();
      }
    }
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async () => response({ data: { issue: null } }),
    });
    try {
      expect(await client.search("ENG-42")).toEqual({ items: [] });
    } finally {
      client.dispose();
    }
  });

  it("adversarial: limits response bytes and rejects malformed JSON and invalid UTF-8", async () => {
    for (const declared of [true, false]) {
      const cancelled = deferred<void>();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (!declared) controller.enqueue(new Uint8Array(1048577));
        },
        cancel() {
          cancelled.resolve();
        },
      });
      const client = createLinearClient({
        environment,
        clock: idleClock,
        fetch: async () => ({
          status: 200,
          ok: true,
          redirected: false,
          headers: new Headers(declared ? { "content-length": "1048577" } : {}),
          body,
        }),
      });
      try {
        await expect(client.checkConnection()).rejects.toMatchObject({
          code: "response_too_large",
        });
        await cancelled.promise;
      } finally {
        client.dispose();
      }
    }
    for (const bytes of [new Uint8Array([0xff]), new TextEncoder().encode("{not json")]) {
      const client = createLinearClient({
        environment,
        clock: idleClock,
        fetch: async () => new Response(bytes),
      });
      try {
        await expect(client.checkConnection()).rejects.toMatchObject({ code: "invalid_response" });
      } finally {
        client.dispose();
      }
    }
  });

  it("adversarial: truncates Unicode context with coverage and a valid bounded immutable snapshot", async () => {
    const item = {
      ...issue(),
      description: "😀".repeat(10000),
      project: { name: "Project", description: "😀".repeat(3000) },
      comments: {
        nodes: Array.from({ length: 10 }, (_, index) => ({
          ...issue().comments.nodes[0],
          id: String(index),
          body: "😀".repeat(3000),
        })),
        pageInfo: { hasNextPage: true },
      },
    };
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async () => response({ data: { issue: item } }),
    });
    try {
      const result = await client.search("ENG-42");
      const text = result.items[0].text;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(65536);
      expect(text).toContain("[Content omitted: UTF-8 limit reached.]");
      expect(text).toContain("Comments: 10 shown; additional items omitted");
      expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
      expect(text).not.toContain("�");
    } finally {
      client.dispose();
    }
  });

  it("adversarial: uses one body deadline after delayed headers and cancels the actual reader", async () => {
    const clock = manualClock();
    const reading = deferred<void>();
    const cancelled = deferred<void>();
    const client = createLinearClient({
      environment,
      clock,
      fetch: async () => {
        clock.advance(14999);
        return {
          status: 200,
          ok: true,
          redirected: false,
          headers: new Headers(),
          body: new ReadableStream<Uint8Array>(
            {
              pull() {
                reading.resolve();
              },
              cancel() {
                cancelled.resolve();
              },
            },
            { highWaterMark: 0 },
          ),
        };
      },
    });
    const pending = client.checkConnection();
    const rejection = expect(pending).rejects.toMatchObject({ code: "timeout" });
    try {
      await reading.promise;
      clock.advance(1);
      await rejection;
      await cancelled.promise;
    } finally {
      client.dispose();
    }
  });

  it("adversarial: disposal aborts all admitted requests and observes late rejection without new admission", async () => {
    const responses = [deferred<LinearResponse>(), deferred<LinearResponse>()];
    const signals: AbortSignal[] = [];
    let reads = 0;
    const client = createLinearClient({
      environment: {
        read() {
          reads += 1;
          return "synthetic-linear-key";
        },
      },
      clock: idleClock,
      fetch: async (_url, input) => {
        if (!input.signal) throw new Error("Fixture requires request signal");
        signals.push(input.signal);
        return responses[signals.length - 1].promise;
      },
    });
    const first = expect(client.search("ENG-42")).rejects.toMatchObject({ code: "disposed" });
    const second = expect(client.checkConnection()).rejects.toMatchObject({ code: "disposed" });
    client.dispose();
    await Promise.all([first, second]);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(() => client.connectionStatus()).toThrowError(/closed/u);
    await expect(client.search("ENG-42")).rejects.toMatchObject({ code: "disposed" });
    expect(reads).toBe(2);
    responses[0].reject(new Error("vendor-secret synthetic-linear-key"));
    responses[1].reject(new Error("late synthetic failure"));
  });

  it("adversarial: includes parent children and both relation directions without recursive hydration", async () => {
    let requests = 0;
    const related = {
      id: "related-id",
      identifier: "ENG-9",
      title: "Related summary",
      url: "https://linear.app/test/issue/ENG-9/related",
      state: { name: "Done" },
    };
    const item = {
      ...issue(),
      assignee: null,
      description: null,
      project: null,
      cycle: null,
      parent: related,
      children: { nodes: [related], pageInfo: { hasNextPage: true } },
      relations: {
        nodes: [{ type: "blocks", relatedIssue: related }],
        pageInfo: { hasNextPage: false },
      },
      inverseRelations: {
        nodes: [{ type: "blocks", issue: related }],
        pageInfo: { hasNextPage: true },
      },
    };
    const client = createLinearClient({
      environment,
      clock: idleClock,
      fetch: async () => {
        requests += 1;
        return response({ data: { issue: item } });
      },
    });
    try {
      const result = await client.search("ENG-42");
      const text = result.items[0].text;
      expect(text).toContain("Parent: ENG-9: Related summary [Done]");
      expect(text).toContain("Child: ENG-9: Related summary [Done]");
      expect(text).toContain("Relation blocks: ENG-9: Related summary [Done]");
      expect(text).toContain("Inverse relation blocks: ENG-9: Related summary [Done]");
      expect(text).toContain("Inverse relations: 1 shown; additional items omitted.");
      expect(text).toContain("No description.");
      expect(requests).toBe(1);
    } finally {
      client.dispose();
    }
  });

  it("adversarial: accepts exactly twenty results and rejects a twenty-first without additional requests", async () => {
    for (const count of [20, 21]) {
      let requests = 0;
      const client = createLinearClient({
        environment,
        clock: idleClock,
        fetch: async () => {
          requests += 1;
          return response({
            data: {
              issues: {
                nodes: Array.from({ length: count }, () => issue()),
                pageInfo: { hasNextPage: false },
              },
            },
          });
        },
      });
      try {
        if (count === 20) expect((await client.search("title")).items).toHaveLength(20);
        else
          await expect(client.search("title")).rejects.toMatchObject({ code: "invalid_response" });
        expect(requests).toBe(1);
      } finally {
        client.dispose();
      }
    }
  });

  it("adversarial: sanitizes transport redirect and invalid clock failures", async () => {
    const transports: LinearFetch[] = [
      async () => {
        throw new Error("vendor-secret synthetic-linear-key");
      },
      async () => ({
        ...response({}),
        status: 200,
        ok: true,
        redirected: true,
        headers: new Headers(),
        body: null,
      }),
    ];
    for (const fetch of transports) {
      const client = createLinearClient({ environment, clock: idleClock, fetch });
      try {
        const error: unknown = await client.checkConnection().catch((caught: unknown) => caught);
        expect(error).toMatchObject({
          code: fetch === transports[0] ? "unavailable" : "invalid_response",
        });
        expect(String(error)).not.toMatch(/vendor-secret|synthetic-linear-key/u);
      } finally {
        client.dispose();
      }
    }
    for (const now of [NaN, -1, Number.MAX_SAFE_INTEGER, 8640000000000001]) {
      const client = createLinearClient({
        environment,
        clock: { ...idleClock, now: () => now },
        fetch: async () => response({ data: { issue: issue() } }),
      });
      try {
        await expect(client.search("ENG-42")).rejects.toMatchObject({ code: "unavailable" });
      } finally {
        client.dispose();
      }
    }
  });
});
