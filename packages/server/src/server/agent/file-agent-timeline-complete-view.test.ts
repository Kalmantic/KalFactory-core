import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AgentManager } from "./agent-manager.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import { writeJsonFileAtomic } from "../atomic-file.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function directory() {
  const root = await mkdtemp(path.join(tmpdir(), "complete-view-"));
  roots.push(root);
  return root;
}
const rows: AgentTimelineRow[] = Array.from({ length: 4 }, (_, i) => ({
  seq: i + 1,
  timestamp: "2026-01-01T00:00:00.000Z",
  turnId: `turn-${i}`,
  item: { type: "user_message", text: `row-${i}` },
}));
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
test("complete views preserve canonical before/after/tail/stale-cursor page and full-window semantics", async () => {
  const store = new FileAgentTimelineStore(await directory());
  expect(await store.fetchCompleteCommittedView("agent")).toBeNull();
  await store.replaceCommittedSnapshot("agent", { rows, historyComplete: false });
  expect(await store.fetchCompleteCommittedView("agent")).toBeNull();
  await store.replaceCommittedSnapshot("agent", { rows, historyComplete: true });
  const full = await store.fetchCommitted("agent", { direction: "tail", limit: 0 });
  for (const options of [
    { direction: "before" as const, cursor: { epoch: full.epoch, seq: 3 }, limit: 1 },
    { direction: "after" as const, cursor: { epoch: full.epoch, seq: 1 }, limit: 1 },
    { direction: "tail" as const, limit: 2 },
    { direction: "after" as const, cursor: { epoch: "stale", seq: 1 }, limit: 1 },
  ]) {
    const view = await store.fetchCompleteCommittedView("agent", options);
    expect(view).toEqual({
      page: await store.fetchCommitted("agent", options),
      fullTimeline: full,
    });
  }
});
test("complete page and full selection stay on one committed document while replacement is pending", async () => {
  const root = await directory();
  const reached = deferred(),
    release = deferred();
  let hold = false;
  const store = new FileAgentTimelineStore(root, {
    writeJson: async (file, value) => {
      if (hold) {
        reached.release();
        await release.promise;
      }
      await writeJsonFileAtomic(file, value);
    },
  });
  await store.replaceCommittedSnapshot("agent", { rows, historyComplete: true });
  const before = await store.fetchCompleteCommittedView("agent", { limit: 1 });
  hold = true;
  const replacement = store.replaceCommittedSnapshot("agent", { rows: [], historyComplete: false });
  await reached.promise;
  expect(await store.fetchCompleteCommittedView("agent", { limit: 1 })).toEqual(before);
  release.release();
  await replacement;
  expect(await store.fetchCompleteCommittedView("agent")).toBeNull();
  expect(before?.fullTimeline.rows).toEqual(rows);
});
test("a malformed durable document propagates read failure instead of claiming an incomplete view", async () => {
  const root = await directory();
  await writeFile(
    path.join(root, `agent-${Buffer.from("bad").toString("base64url")}.json`),
    "{not json",
  );
  await expect(
    new FileAgentTimelineStore(root).fetchCompleteCommittedView("bad"),
  ).rejects.toBeInstanceOf(SyntaxError);
});

test("manager without a durable store declines the optional view without requiring or starting an agent", async () => {
  const manager = new AgentManager({ clients: {}, logger: createTestLogger() });
  const create = vi.spyOn(manager, "createAgent"),
    resume = vi.spyOn(manager, "resumeAgentFromPersistence"),
    hydrate = vi.spyOn(manager, "hydrateTimelineFromProvider");
  expect(await manager.tryFetchCompleteCommittedTimelineView("no-runtime")).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  expect(hydrate).not.toHaveBeenCalled();
});
