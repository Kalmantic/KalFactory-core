import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { Session } from "../session.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { FileAgentTimelineStore } from "../agent/file-agent-timeline-store.js";

let context: DaemonTestContext | undefined;
let cwd: string | undefined;
const releaseWaits: Array<() => void> = [];
afterEach(async () => {
  for (const release of releaseWaits.splice(0)) release();
  vi.restoreAllMocks();
  await context?.cleanup();
  if (cwd) await rm(cwd, { recursive: true, force: true });
  context = undefined;
  cwd = undefined;
});

test("public archived complete transcript survives a removed cwd without provider resume", async () => {
  const clients = createTestAgentClients();
  const codex = clients.codex!;
  const resume = vi.spyOn(codex, "resumeSession");
  const create = vi.spyOn(codex, "createSession");
  context = await createDaemonTestContext({ agentClients: clients });
  cwd = await mkdtemp(path.join(tmpdir(), "archived-complete-cwd-"));
  const agent = { id: "00000000-0000-4000-8000-000000000701" };
  await context.daemon.daemon.agentStorage.upsert({
    id: agent.id,
    provider: "codex",
    cwd,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: "2026-01-01T01:00:00.000Z",
    lastStatus: "closed",
    labels: {},
    config: {},
    persistence: { provider: "codex", sessionId: "owned-complete-session" },
  });
  const stored = new FileAgentTimelineStore(
    path.join(context.daemon.openkalsHome, "agent-timelines"),
  );
  await stored.replaceCommittedSnapshot(agent.id, {
    historyComplete: true,
    rows: [
      {
        seq: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        turnId: "original-turn",
        item: { type: "user_message", text: "retained request" },
      },
      {
        seq: 2,
        timestamp: "2026-01-01T00:00:01.000Z",
        turnId: "original-turn",
        item: { type: "assistant_message", text: "retained answer" },
      },
    ],
  });
  expect((await stored.getCommittedSnapshot(agent.id)).historyComplete).toBe(true);
  const expected = await stored.fetchCommitted(agent.id, { direction: "tail", limit: 0 });
  expect(expected.rows.length).toBeGreaterThan(0);
  expect(expected.rows.some((row) => row.turnId)).toBe(true);
  await rm(cwd, { recursive: true, force: true });
  create.mockClear();
  resume.mockClear();
  const page = await context.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
    projection: "canonical",
  });
  expect(page.error).toBeNull();
  expect(page.epoch).toBe(expected.epoch);
  expect(
    page.entries.map((row) => ({ seq: row.seqEnd, item: row.item, turnId: row.turnId })),
  ).toEqual(expected.rows.map((row) => ({ seq: row.seq, item: row.item, turnId: row.turnId })));
  expect(page.agent.archivedAt).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});

test("a finished agent whose worktree was removed still shows its conversation, without resume", async () => {
  // A Factory station's agent is closed, not archived, and its worktree is removed after the
  // run delivers. Opening its conversation must read the stored transcript, not resume it.
  const clients = createTestAgentClients();
  const codex = clients.codex!;
  const resume = vi.spyOn(codex, "resumeSession");
  const create = vi.spyOn(codex, "createSession");
  context = await createDaemonTestContext({ agentClients: clients });
  cwd = await mkdtemp(path.join(tmpdir(), "closed-removed-cwd-"));
  const agent = { id: "00000000-0000-4000-8000-000000000709" };
  await context.daemon.daemon.agentStorage.upsert({
    id: agent.id,
    provider: "codex",
    cwd,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastStatus: "closed",
    labels: {},
    config: {},
    persistence: { provider: "codex", sessionId: "closed-station-session" },
  });
  const stored = new FileAgentTimelineStore(
    path.join(context.daemon.openkalsHome, "agent-timelines"),
  );
  await stored.replaceCommittedSnapshot(agent.id, {
    historyComplete: true,
    rows: [
      {
        seq: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        turnId: "station-turn",
        item: { type: "user_message", text: "build the page" },
      },
      {
        seq: 2,
        timestamp: "2026-01-01T00:00:01.000Z",
        turnId: "station-turn",
        item: { type: "assistant_message", text: "built and tested" },
      },
    ],
  });
  await rm(cwd, { recursive: true, force: true });
  create.mockClear();
  resume.mockClear();
  const page = await context.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
    projection: "canonical",
  });
  expect(page.error).toBeNull();
  expect(page.entries.map((row) => row.item)).toEqual([
    { type: "user_message", text: "build the page" },
    { type: "assistant_message", text: "built and tested" },
  ]);
  expect(create).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});

test.each(["missing", "legacy", "incomplete"] as const)(
  "public archived %s history keeps the successful provider import path",
  async (kind) => {
    const clients = createTestAgentClients();
    const codex = clients.codex!;
    const originalResume = codex.resumeSession.bind(codex);
    const resume = vi.spyOn(codex, "resumeSession").mockImplementation(async (...args) => {
      const session = await originalResume(...args);
      vi.spyOn(session, "streamHistory").mockImplementation(async function* () {
        yield {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: "successfully imported provider history" },
        };
      });
      return session;
    });
    context = await createDaemonTestContext({ agentClients: clients });
    cwd = await mkdtemp(path.join(tmpdir(), "archived-import-cwd-"));
    const id = "00000000-0000-4000-8000-000000000702";
    await context.daemon.daemon.agentStorage.upsert({
      id,
      provider: "codex",
      cwd,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: "2026-01-01T01:00:00.000Z",
      lastStatus: "closed",
      labels: {},
      config: {},
      persistence: { provider: "codex", sessionId: "owned-import-session" },
    });
    if (kind !== "missing") {
      const directory = path.join(context.daemon.openkalsHome, "agent-timelines");
      const store = new FileAgentTimelineStore(directory);
      await store.replaceCommittedSnapshot(id, { rows: [], historyComplete: false });
      if (kind === "legacy") {
        const file = path.join(directory, `agent-${Buffer.from(id).toString("base64url")}.json`);
        const doc = JSON.parse(await readFile(file, "utf8"));
        delete doc.historyComplete;
        await writeFile(file, JSON.stringify(doc));
      }
    }
    const response = await context.client.fetchAgentTimeline(id, {
      direction: "tail",
      limit: 0,
      projection: "canonical",
    });
    expect(response.entries.map((row) => row.item)).toEqual([
      { type: "assistant_message", text: "successfully imported provider history" },
    ]);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(context.daemon.daemon.agentManager.getAgent(id)).not.toBeNull();
  },
);

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  releaseWaits.push(release);
  return { promise, release };
}
async function seedArchived(
  ctx: DaemonTestContext,
  id: string,
  rows: import("../agent/agent-timeline-store-types.js").AgentTimelineRow[],
) {
  await ctx.daemon.daemon.agentStorage.upsert({
    id,
    provider: "codex",
    cwd: cwd!,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: "2026-01-01T01:00:00.000Z",
    lastStatus: "closed",
    labels: {},
    config: {},
    persistence: { provider: "codex", sessionId: "owned-race-session" },
  });
  const store = new FileAgentTimelineStore(path.join(ctx.daemon.openkalsHome, "agent-timelines"));
  await store.replaceCommittedSnapshot(id, { rows, historyComplete: true });
  return store;
}
const retainedRows: import("../agent/agent-timeline-store-types.js").AgentTimelineRow[] = [
  {
    seq: 1,
    timestamp: "2026-01-01T00:00:00.000Z",
    turnId: "retained-turn",
    item: { type: "user_message", text: "archived source" },
  },
];
test("complete archived canonical paging and projected tool catch-up use the durable full window", async () => {
  const clients = createTestAgentClients(),
    resume = vi.spyOn(clients.codex!, "resumeSession");
  context = await createDaemonTestContext({ agentClients: clients });
  cwd = await mkdtemp(path.join(tmpdir(), "archived-projection-"));
  const id = "00000000-0000-4000-8000-000000000703";
  const tool = {
    type: "tool_call" as const,
    callId: "same-tool",
    name: "shell",
    error: null,
    detail: { type: "unknown" as const, input: { cmd: "owned" }, output: null },
  };
  const rows: import("../agent/agent-timeline-store-types.js").AgentTimelineRow[] = [
    { seq: 1, timestamp: "2026-01-01T00:00:00.000Z", item: { ...tool, status: "running" } },
    {
      seq: 2,
      timestamp: "2026-01-01T00:00:01.000Z",
      item: { type: "user_message", text: "middle" },
    },
    { seq: 3, timestamp: "2026-01-01T00:00:02.000Z", item: { ...tool, status: "completed" } },
  ];
  const store = await seedArchived(context, id, rows),
    full = await store.fetchCommitted(id, { direction: "tail", limit: 0 });
  await rm(cwd, { recursive: true, force: true });
  const liveFetch = vi.spyOn(context.daemon.daemon.agentManager, "fetchTimeline");
  for (const options of [
    { direction: "before" as const, cursor: { epoch: full.epoch, seq: 3 }, limit: 1 },
    { direction: "after" as const, cursor: { epoch: full.epoch, seq: 1 }, limit: 1 },
    { direction: "tail" as const, limit: 1 },
    { direction: "after" as const, cursor: { epoch: "stale", seq: 1 }, limit: 1 },
  ]) {
    const expected = await store.fetchCommitted(id, options),
      actual = await context.client.fetchAgentTimeline(id, { ...options, projection: "canonical" });
    expect(actual.epoch).toBe(expected.epoch);
    expect(actual.window).toEqual(expected.window);
    expect(actual.reset).toBe(expected.reset);
    expect(actual.staleCursor).toBe(expected.staleCursor);
    expect(actual.entries.map((row) => row.seqEnd)).toEqual(expected.rows.map((row) => row.seq));
  }
  const projected = await context.client.fetchAgentTimeline(id, {
    direction: "after",
    cursor: { epoch: full.epoch, seq: 2 },
    limit: 100,
    projection: "projected",
  });
  expect(projected.entries).toHaveLength(1);
  expect(projected.entries[0]?.seqStart).toBe(1);
  expect(projected.entries[0]?.seqEnd).toBe(3);
  expect(projected.entries[0]?.sourceSeqRanges).toEqual([
    { startSeq: 1, endSeq: 1 },
    { startSeq: 3, endSeq: 3 },
  ]);
  expect(liveFetch).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});
test("a runtime appearing during the final stored reread routes to active ownership", async () => {
  context = await createDaemonTestContext();
  cwd = await mkdtemp(path.join(tmpdir(), "archived-live-race-"));
  const id = "00000000-0000-4000-8000-000000000704";
  await seedArchived(context, id, retainedRows);
  const manager = context.daemon.daemon.agentManager,
    storage = context.daemon.daemon.agentStorage;
  const get = storage.get.bind(storage);
  const reached = deferred(),
    release = deferred();
  let reads = 0;
  vi.spyOn(storage, "get").mockImplementation(async (agentId) => {
    const value = await get(agentId);
    if (agentId === id && ++reads === 2) {
      reached.release();
      await release.promise;
    }
    return value;
  });
  const response = context.client.fetchAgentTimeline(id, {
    direction: "tail",
    limit: 0,
    projection: "canonical",
  });
  await reached.promise;
  const record = (await get(id))!;
  await storage.upsert({ ...record, archivedAt: null });
  await manager.resumeAgentFromPersistence(
    { provider: "codex", sessionId: "owned-race-session" },
    { provider: "codex", cwd },
    id,
  );
  await manager.appendTimelineItem(id, { type: "user_message", text: "current live owner" });
  release.release();
  const page = await response;
  expect(page.agent.archivedAt).toBeNull();
  expect(page.entries.at(-1)?.item).toEqual({ type: "user_message", text: "current live owner" });
});
test("an already pending initialization is joined instead of publishing archived complete history", async () => {
  const clients = createTestAgentClients(),
    codex = clients.codex!,
    originalResume = codex.resumeSession.bind(codex);
  const resumed = deferred(),
    release = deferred();
  const resume = vi.spyOn(codex, "resumeSession").mockImplementation(async (...args) => {
    resumed.release();
    await release.promise;
    return originalResume(...args);
  });
  context = await createDaemonTestContext({ agentClients: clients });
  cwd = await mkdtemp(path.join(tmpdir(), "archived-loading-"));
  const id = "00000000-0000-4000-8000-000000000705";
  await seedArchived(context, id, retainedRows);
  const manager = context.daemon.daemon.agentManager,
    storage = context.daemon.daemon.agentStorage,
    wait = manager.waitForAgentClose.bind(manager);
  const entered = deferred();
  let closes = 0;
  vi.spyOn(manager, "waitForAgentClose").mockImplementation(async (agentId) => {
    await wait(agentId);
    if (agentId === id && ++closes === 4) entered.release();
  });
  const complete = vi.spyOn(manager, "tryFetchCompleteCommittedTimelineView");
  const initialization = ensureAgentLoaded(id, {
    agentManager: manager,
    agentStorage: storage,
    logger: createTestLogger(),
  });
  await resumed.promise;
  const response = context.client.fetchAgentTimeline(id, {
    direction: "tail",
    limit: 0,
    projection: "canonical",
  });
  await entered.promise;
  expect(manager.getAgent(id)).toBeNull();
  expect(complete).not.toHaveBeenCalled();
  release.release();
  await initialization;
  await response;
  expect(resume).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
});
test("public archived read waits the actual in-flight close original before durable admission", async () => {
  const reached = deferred(),
    release = deferred();
  let armed = false;
  const clients = createTestAgentClients({
    closeSession: async () => {
      if (armed) {
        reached.release();
        await release.promise;
      }
    },
  });
  context = await createDaemonTestContext({ agentClients: clients });
  cwd = await mkdtemp(path.join(tmpdir(), "archived-close-"));
  const created = await context.client.createAgent({ provider: "codex", cwd });
  const manager = context.daemon.daemon.agentManager;
  armed = true;
  const close = manager.archiveAgent(created.id);
  await reached.promise;
  const wait = manager.waitForAgentClose.bind(manager),
    waiting = deferred();
  vi.spyOn(manager, "waitForAgentClose").mockImplementation(async (id) => {
    waiting.release();
    await wait(id);
  });
  let settled = false;
  const response = context.client
    .fetchAgentTimeline(created.id, { direction: "tail", limit: 0, projection: "canonical" })
    .then((value) => {
      settled = true;
      return value;
    });
  await waiting.promise;
  expect(settled).toBe(false);
  release.release();
  await close;
  await response;
  expect(manager.getAgent(created.id)).toBeNull();
});

test("a runtime registered after helper resolution wins before the awaiting handler publishes", async () => {
  context = await createDaemonTestContext();
  cwd = await mkdtemp(path.join(tmpdir(), "archived-helper-boundary-"));
  const id = "00000000-0000-4000-8000-000000000706";
  await seedArchived(context, id, retainedRows);
  const manager = context.daemon.daemon.agentManager;
  const storage = context.daemon.daemon.agentStorage;
  const key = "tryFetchArchivedCompleteTimeline";
  const descriptor = Object.getOwnPropertyDescriptor(Session.prototype, key)!;
  const original = descriptor.value;
  if (typeof original !== "function") throw new Error("expected archived view helper");
  Object.defineProperty(Session.prototype, key, {
    ...descriptor,
    value: async function (this: Session, ...args: unknown[]) {
      Object.defineProperty(Session.prototype, key, descriptor);
      const view = await Reflect.apply(original, this, args);
      const record = (await storage.get(id))!;
      await storage.upsert({ ...record, archivedAt: null });
      await manager.resumeAgentFromPersistence(
        { provider: "codex", sessionId: "owned-race-session" },
        { provider: "codex", cwd },
        id,
      );
      await manager.appendTimelineItem(id, { type: "user_message", text: "owner after helper" });
      return view;
    },
  });
  try {
    const page = await context.client.fetchAgentTimeline(id, {
      direction: "tail",
      limit: 0,
      projection: "canonical",
    });
    expect(page.agent.archivedAt).toBeNull();
    expect(page.entries.at(-1)?.item).toEqual({ type: "user_message", text: "owner after helper" });
  } finally {
    Object.defineProperty(Session.prototype, key, descriptor);
  }
});
