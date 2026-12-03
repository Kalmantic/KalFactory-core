import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";
import { SquadProposalService } from "./squad-proposal.js";
import { verifySelectedHistory } from "./squad-history-authorization.js";

function fixture() {
  const timelines = new Map<string, AgentTimelineRow[]>();
  const calls: Array<{ method: string; input: unknown }> = [];
  let valid = true;
  let runnable = true;
  let beforeValidation: (() => Promise<void>) | undefined;
  const rows = (id: string) => {
    let result = timelines.get(id);
    if (!result) {
      result = [];
      timelines.set(id, result);
    }
    return result;
  };
  const add = (id: string, item: AgentTimelineRow["item"]) => {
    const target = rows(id);
    target.push({ seq: target.length + 1, timestamp: "2026-01-01T00:00:00.000Z", item });
  };
  const service = new SquadProposalService(
    {
      appendTimelineItem: async (id, item) => {
        add(id, item);
      },
      getTimelineRows: async (id) => rows(id),
    },
    async (method, input) => {
      calls.push({ method, input });
      if (method === "factory.template.validate") {
        await beforeValidation?.();
        return {
          ok: true,
          message: null,
          validation: {
            valid,
            runnable: valid && runnable,
            issues: valid ? [] : [{ code: "invalid", message: "Invalid template" }],
          },
        };
      }
      return {
        ok: true,
        message: null,
        template: { ...(input as { template: object }).template, revision: 1 },
      };
    },
    async () => undefined,
    async () => ({ workspaceId: "w", projectId: "p" }),
  );
  const template = {
    name: "Team",
    description: "Test team",
    executionProfile: "general.v1",
    target: "existing_workspace",
    defaultModelChoice: { mode: "auto" },
    stations: [
      {
        id: "maker",
        name: "Maker",
        role: "maker",
        authority: "write",
        binding: { kind: "general" },
        checks: [],
        instructions: "Build the app",
        modelChoice: { mode: "auto" },
      },
    ],
    dependencies: [],
    layout: {},
    limits: { maxConcurrentStations: 1, stationTimeoutMinutes: 30 },
  };
  return {
    service,
    calls,
    rows,
    add,
    template,
    setBeforeValidation: (callback: () => Promise<void>) => {
      beforeValidation = callback;
    },
    setRunnable: (value: boolean) => {
      runnable = value;
    },
    setValid: (value: boolean) => {
      valid = value;
    },
  };
}

describe("squad proposal consent boundary", () => {
  it("displays the complete proposal and saves only after the accepted exact user reply in the same chat", async () => {
    const f = fixture();
    const proposal = await f.service.propose("chat-a", { template: f.template });
    expect(f.rows("chat-a")[0]?.item).toMatchObject({
      type: "assistant_message",
      text: expect.stringContaining("Build the app"),
    });
    expect(f.calls.map(({ method }) => method)).toEqual(["factory.template.validate"]);
    await expect(f.service.confirm("chat-a", proposal.digest)).rejects.toThrow(
      "No matching user confirmation",
    );
    f.add("chat-a", { type: "user_message", text: proposal.phrase, clientMessageId: "forged" });
    await expect(f.service.confirm("chat-a", proposal.digest)).rejects.toThrow(
      "No matching user confirmation",
    );
    expect(
      f.service.beginInteractiveMessage("chat-b", proposal.phrase, "wrong-chat"),
    ).toBeUndefined();
    const finish = f.service.beginInteractiveMessage("chat-a", proposal.phrase, "human-1");
    expect(finish).toBeTypeOf("function");
    f.add("chat-a", { type: "user_message", text: proposal.phrase, clientMessageId: "human-1" });
    finish!(true);
    const result = await f.service.confirm("chat-a", proposal.digest);
    expect(result).toMatchObject({
      ok: true,
      template: { name: "Team", origin: { kind: "user" }, revision: 1 },
    });
    expect(f.calls.map(({ method }) => method)).toEqual([
      "factory.template.validate",
      "factory.template.validate",
      "factory.template.save",
    ]);
    await expect(f.service.confirm("chat-a", proposal.digest)).rejects.toThrow(
      "No matching user confirmation",
    );
  });

  it("rejects stale approvals, unaccepted messages, and unverified timeline entries", async () => {
    const f = fixture();
    const first = await f.service.propose("a", { template: f.template });
    const finishFirst = f.service.beginInteractiveMessage("a", first.phrase, "old");
    f.add("a", { type: "user_message", text: first.phrase, clientMessageId: "old" });
    finishFirst!(true);
    const second = await f.service.propose("a", { template: { ...f.template, name: "Revised" } });
    await expect(f.service.confirm("a", first.digest)).rejects.toThrow(
      "No matching user confirmation",
    );
    expect(f.service.beginInteractiveMessage("a", first.phrase, "stale")).toBeUndefined();
    const finishRejected = f.service.beginInteractiveMessage("a", second.phrase, "rejected");
    finishRejected!(false);
    await expect(f.service.confirm("a", second.digest)).rejects.toThrow("not accepted");
    const finishForged = f.service.beginInteractiveMessage("a", second.phrase, "missing");
    finishForged!(true);
    await expect(f.service.confirm("a", second.digest)).rejects.toThrow("not found in this chat");
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
  });

  it("rechecks validity after approval and refuses unselected or revoked citations", async () => {
    const f = fixture();
    const citation = {
      hostId: "h",
      agentId: "source",
      workspaceId: "w",
      title: "Source",
      sequenceStart: 1,
      sequenceEnd: 1,
      timestamp: "2026-01-01T00:00:00.000Z",
      excerptSha256: "a".repeat(64),
    };
    await expect(
      f.service.propose("a", { template: f.template, citations: { maker: [citation] } }),
    ).rejects.toThrow("not selected");
    const epoch = f.service.beginCitationSelection("a");
    f.service.authorizeSelectedCitations("a", epoch, [citation]);
    await expect(f.service.propose("a", { template: f.template })).rejects.toThrow(
      "Every proposed role must cite",
    );
    const proposal = await f.service.propose("a", {
      template: f.template,
      citations: { maker: [citation] },
    });
    const finish = f.service.beginInteractiveMessage("a", proposal.phrase, "confirmed");
    f.add("a", { type: "user_message", text: proposal.phrase, clientMessageId: "confirmed" });
    finish!(true);
    f.service.beginCitationSelection("a");
    await expect(f.service.confirm("a", proposal.digest)).rejects.toThrow(
      "select history again or explicitly clear",
    );
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
    const cleared = f.service.beginCitationSelection("a");
    f.service.authorizeSelectedCitations("a", cleared, []);
    await expect(f.service.propose("a", { template: f.template })).resolves.toMatchObject({
      citations: {},
    });
    const newer = f.service.beginCitationSelection("b");
    f.service.beginCitationSelection("b");
    expect(() => f.service.authorizeSelectedCitations("b", newer, [citation])).toThrow(
      "selection changed",
    );
  });

  it("expires an abandoned token-owned selection even if cleanup never arrives", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const citation = {
        hostId: "h",
        agentId: "source",
        workspaceId: "w",
        title: "Source",
        sequenceStart: 1,
        sequenceEnd: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        excerptSha256: "a".repeat(64),
      };
      const epoch = f.service.beginCitationSelection("a", "lost-response");
      f.service.authorizeSelectedCitations("a", epoch, [citation]);
      vi.advanceTimersByTime(30 * 60 * 1000);
      await expect(f.service.propose("a", { template: f.template })).rejects.toThrow(
        "select history again or explicitly clear",
      );
      await expect(
        f.service.propose("a", { template: f.template, citations: { maker: [citation] } }),
      ).rejects.toThrow("select history again or explicitly clear");
      const interrupted = f.service.beginCitationSelection("a", "interrupted");
      f.service.clearCitationSelectionIfOwned("a", "interrupted");
      expect(() => f.service.authorizeSelectedCitations("a", interrupted, [citation])).toThrow(
        "selection changed",
      );
      await expect(f.service.propose("a", { template: f.template })).rejects.toThrow(
        "select history again or explicitly clear",
      );
      const replacement = f.service.beginCitationSelection("a", "replacement");
      f.service.authorizeSelectedCitations("a", replacement, [citation]);
      await expect(
        f.service.propose("a", { template: f.template, citations: { maker: [citation] } }),
      ).resolves.toMatchObject({ citations: { maker: [citation] } });
      vi.advanceTimersByTime(30 * 60 * 1000);
      await expect(f.service.propose("a", { template: f.template })).rejects.toThrow(
        "select history again or explicitly clear",
      );
      const cleared = f.service.beginCitationSelection("a");
      f.service.authorizeSelectedCitations("a", cleared, []);
      await expect(f.service.propose("a", { template: f.template })).resolves.toMatchObject({
        citations: {},
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses to confirm a history-backed proposal after its selection lease expires", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const citation = {
        hostId: "h",
        agentId: "source",
        workspaceId: "w",
        title: "Source",
        sequenceStart: 1,
        sequenceEnd: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        excerptSha256: "a".repeat(64),
      };
      const epoch = f.service.beginCitationSelection("a", "selection");
      f.service.authorizeSelectedCitations("a", epoch, [citation]);
      const proposal = await f.service.propose("a", {
        template: f.template,
        citations: { maker: [citation] },
      });
      const finish = f.service.beginInteractiveMessage("a", proposal.phrase, "human");
      f.add("a", { type: "user_message", text: proposal.phrase, clientMessageId: "human" });
      finish!(true);
      vi.advanceTimersByTime(30 * 60 * 1000);
      await expect(f.service.confirm("a", proposal.digest)).rejects.toThrow(
        "select history again or explicitly clear",
      );
      expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not publish a proposal when a selection arrives during validation", async () => {
    const f = fixture();
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.setBeforeValidation(async () => {
      started();
      await gate;
    });
    const pending = f.service.propose("a", { template: f.template });
    await entered;
    const citation = {
      hostId: "h",
      agentId: "source",
      workspaceId: "w",
      title: "Source",
      sequenceStart: 1,
      sequenceEnd: 1,
      timestamp: "2026-01-01T00:00:00.000Z",
      excerptSha256: "a".repeat(64),
    };
    const epoch = f.service.beginCitationSelection("a", "new");
    f.service.authorizeSelectedCitations("a", epoch, [citation]);
    release();
    await expect(pending).rejects.toThrow();
    expect(f.rows("a")).toEqual([]);
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
  });

  it("does not publish after the selected history expires during validation", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      let started!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.setBeforeValidation(async () => {
        started();
        await gate;
      });
      const citation = {
        hostId: "h",
        agentId: "source",
        workspaceId: "w",
        title: "Source",
        sequenceStart: 1,
        sequenceEnd: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        excerptSha256: "a".repeat(64),
      };
      const epoch = f.service.beginCitationSelection("a");
      f.service.authorizeSelectedCitations("a", epoch, [citation]);
      const pending = f.service.propose("a", {
        template: f.template,
        citations: { maker: [citation] },
      });
      await entered;
      vi.advanceTimersByTime(30 * 60 * 1000);
      release();
      await expect(pending).rejects.toThrow("select history again or explicitly clear");
      expect(f.rows("a")).toEqual([]);
      expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires citations at confirmation if history was selected after an uncited proposal", async () => {
    const f = fixture();
    const proposal = await f.service.propose("a", { template: f.template });
    const finish = f.service.beginInteractiveMessage("a", proposal.phrase, "human");
    f.add("a", { type: "user_message", text: proposal.phrase, clientMessageId: "human" });
    finish!(true);
    const citation = {
      hostId: "h",
      agentId: "source",
      workspaceId: "w",
      title: "Source",
      sequenceStart: 1,
      sequenceEnd: 1,
      timestamp: "2026-01-01T00:00:00.000Z",
      excerptSha256: "a".repeat(64),
    };
    const epoch = f.service.beginCitationSelection("a");
    f.service.authorizeSelectedCitations("a", epoch, [citation]);
    await expect(f.service.confirm("a", proposal.digest)).rejects.toThrow(
      "Every proposed role must cite",
    );
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
  });

  it("conditionally clears an abandoned selection without revoking a newer one", async () => {
    const f = fixture();
    const old = f.service.beginCitationSelection("chat", "old");
    const newer = f.service.beginCitationSelection("chat", "new");
    f.service.clearCitationSelectionIfOwned("chat", "old");
    expect(() => f.service.authorizeSelectedCitations("chat", old, [])).toThrow(
      "selection changed",
    );
    expect(() => f.service.authorizeSelectedCitations("chat", newer, [])).not.toThrow();
    f.service.clearCitationSelectionIfOwned("chat", "new");
    expect(() => f.service.authorizeSelectedCitations("chat", newer, [])).toThrow(
      "selection changed",
    );
  });

  it("keeps project ownership and recovers exactly one saved template after an ambiguous failure", async () => {
    const f = fixture();
    const rows: AgentTimelineRow[] = [];
    let owner = { workspaceId: "w", projectId: "project-a" };
    let stored: Record<string, unknown> | null = null;
    let listAvailable = false;
    let saves = 0;
    const service = new SquadProposalService(
      {
        appendTimelineItem: async (_id, item) => {
          rows.push({ seq: rows.length + 1, timestamp: "2026-01-01T00:00:00.000Z", item });
        },
        getTimelineRows: async () => rows,
      },
      async (method, input) => {
        if (method === "factory.template.validate")
          return {
            ok: true,
            message: null,
            validation: { valid: true, runnable: true, issues: [] },
          };
        if (method === "factory.template.list") {
          if (!listAvailable) throw new Error("offline");
          return { ok: true, templates: stored ? [{ template: stored }] : [] };
        }
        saves += 1;
        if (!stored) stored = { ...(input as { template: object }).template, revision: 1 };
        throw new Error(saves === 1 ? "response lost" : "stale revision");
      },
      async () => undefined,
      async () => owner,
    );
    const proposal = await service.propose("chat", { template: f.template });
    expect(proposal.template.projectScope).toEqual({ projectId: "project-a" });
    const finish = service.beginInteractiveMessage("chat", proposal.phrase, "confirmation");
    rows.push({
      seq: rows.length + 1,
      timestamp: "2026-01-01T00:00:00.000Z",
      item: { type: "user_message", text: proposal.phrase, clientMessageId: "confirmation" },
    });
    finish!(true);
    owner = { workspaceId: "other", projectId: "project-b" };
    await expect(service.confirm("chat", proposal.digest)).rejects.toThrow("project changed");
    expect(saves).toBe(0);
    owner = { workspaceId: "w", projectId: "project-a" };
    await expect(service.confirm("chat", proposal.digest)).rejects.toThrow("response lost");
    listAvailable = true;
    const recovered = await service.confirm("chat", proposal.digest);
    expect(recovered).toMatchObject({
      ok: true,
      template: { id: proposal.template.id, revision: 1, projectScope: { projectId: "project-a" } },
    });
    expect(saves).toBe(2);
  });

  it("rejects agent-supplied project scope and refuses a valid but non-runnable template", async () => {
    const f = fixture();
    await expect(
      f.service.propose("a", { template: { ...f.template, projectScope: { projectId: "other" } } }),
    ).rejects.toThrow();
    f.setRunnable(false);
    await expect(f.service.propose("a", { template: f.template })).rejects.toThrow();
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
  });

  it("does not save if validation changes after confirmation", async () => {
    const f = fixture();
    const proposal = await f.service.propose("a", { template: f.template });
    const finish = f.service.beginInteractiveMessage("a", proposal.phrase, "confirmed");
    f.add("a", { type: "user_message", text: proposal.phrase, clientMessageId: "confirmed" });
    finish!(true);
    f.setValid(false);
    await expect(f.service.confirm("a", proposal.digest)).rejects.toThrow("Invalid template");
    expect(f.calls.filter(({ method }) => method === "factory.template.save")).toEqual([]);
  });
});

describe("selected history validation", () => {
  it("accepts only exact bounded, workspace-bound timeline citations", () => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const text = "x".repeat(1500);
    const rows: AgentTimelineRow[] = [{ seq: 2, timestamp, item: { type: "user_message", text } }];
    const citation = {
      hostId: "h",
      agentId: "source",
      workspaceId: "w",
      title: "Source",
      sequenceStart: 2,
      sequenceEnd: 2,
      timestamp,
      excerptSha256: createHash("sha256").update(text.slice(0, 1200)).digest("hex"),
    };
    const input = {
      hostId: "h",
      workspaceId: "w",
      citations: [citation],
      sources: new Map([["source", { workspaceId: "w", title: "Source", rows }]]),
    };
    expect(() => verifySelectedHistory(input)).not.toThrow();
    expect(() =>
      verifySelectedHistory({
        ...input,
        citations: [{ ...citation, excerptSha256: "0".repeat(64) }],
      }),
    ).toThrow("citation is invalid");
    expect(() => verifySelectedHistory({ ...input, workspaceId: "other" })).toThrow(
      "another workspace",
    );
    expect(() =>
      verifySelectedHistory({ ...input, citations: [{ ...citation, hostId: "other" }] }),
    ).toThrow("citation is invalid");
  });
});

describe("squad model readiness", () => {
  it("keeps automatic choices valid with a ready host and requires explicit bindings selectable", async () => {
    const { verifySquadModels } = await import("./squad-model-validation.js");
    const catalog = [
      {
        provider: "claude",
        enabled: true,
        status: "ready" as const,
        models: [
          { provider: "claude", id: "haiku", label: "Haiku" },
          { provider: "claude", id: "hidden", label: "Hidden", isSelectable: false },
        ],
      },
    ];
    const automatic = {
      defaultModelChoice: { mode: "require", binding: "claude/haiku" },
      stations: [{}, { modelChoice: { mode: "require", binding: "claude/haiku" } }],
    };
    expect(() => verifySquadModels(automatic, catalog)).not.toThrow();
    expect(() => verifySquadModels(automatic, [])).toThrow("No ready selectable models");
    const autoTeam = {
      defaultModelChoice: { mode: "auto" },
      stations: [{}, {}],
    };
    expect(() => verifySquadModels(autoTeam, catalog)).not.toThrow();
    expect(() => verifySquadModels(autoTeam, [])).toThrow("No ready selectable models");
    expect(() =>
      verifySquadModels(
        { ...automatic, stations: [{ modelChoice: { mode: "prefer", binding: "claude/hidden" } }] },
        catalog,
      ),
    ).toThrow("not currently available");
    expect(() => verifySquadModels(automatic, [{ ...catalog[0], status: "loading" }])).toThrow(
      "No ready selectable models",
    );
  });
});
