import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryKey } from "./agent-history-query-key";
import {
  ARCHIVE_AGENT_FAILURE_QUERY_KEY,
  applyArchivedAgentCloseResults,
  archiveFailureAfterError,
  archiveFailureAfterPublicStatus,
  canRetryArchiveAgent,
  dismissArchiveAgentFailureIfIdle,
  isAgentArchiving,
  removeAgentFromListPayload,
  selectPendingArchiveAgentIds,
  setArchiveAgentFailure,
  withArchiveAgentExclusive,
  setAgentArchiving,
} from "./use-archive-agent";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: "server-a",
    id: "agent-1",
    provider: "codex",
    status: "running",
    createdAt: new Date("2026-04-01T03:00:00.000Z"),
    updatedAt: new Date("2026-04-01T03:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-04-01T03:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent 1",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
    activeTurn: overrides.activeTurn ?? null,
  };
}

describe("useArchiveAgent", () => {
  beforeEach(() => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("keeps initial and retried post-call errors unconfirmed unless a refusal is verified", () => {
    const denied = Object.assign(new Error("refused"), {
      name: "DaemonRpcError",
      code: "access_denied",
    });
    const ambiguous = Object.assign(new Error("timed out"), {
      name: "DaemonRpcError",
      code: "handler_error",
    });

    expect(
      archiveFailureAfterError({
        error: denied,
        requestSent: true,
        priorFailure: null,
        publicActiveConfirmed: true,
      }),
    ).toBe("refused_active");
    expect(
      archiveFailureAfterError({
        error: denied,
        requestSent: true,
        priorFailure: null,
        publicActiveConfirmed: false,
      }),
    ).toBe("status_unconfirmed");
    expect(
      archiveFailureAfterError({
        error: ambiguous,
        requestSent: true,
        priorFailure: null,
        publicActiveConfirmed: false,
      }),
    ).toBe("status_unconfirmed");
    expect(
      archiveFailureAfterError({
        error: ambiguous,
        requestSent: true,
        priorFailure: "refused_active",
        publicActiveConfirmed: false,
      }),
    ).toBe("status_unconfirmed");
    expect(
      archiveFailureAfterError({
        error: denied,
        requestSent: true,
        priorFailure: "refused_active",
        publicActiveConfirmed: false,
      }),
    ).toBe("status_unconfirmed");
  });

  it("restores the prior failure only when no archive request was sent", () => {
    const unavailable = new Error("Client unavailable");
    expect(
      archiveFailureAfterError({
        error: unavailable,
        requestSent: false,
        priorFailure: null,
        publicActiveConfirmed: false,
      }),
    ).toBeNull();
    expect(
      archiveFailureAfterError({
        error: unavailable,
        requestSent: false,
        priorFailure: "refused_active",
        publicActiveConfirmed: false,
      }),
    ).toBe("refused_active");
  });

  it("keeps refusal state scoped by host and agent and clears only the chosen key", () => {
    const queryClient = new QueryClient();
    const first = { serverId: "server-a", agentId: "agent-1" };
    const second = { serverId: "server-b", agentId: "agent-1" };
    setArchiveAgentFailure(queryClient, first, "refused_active");
    setArchiveAgentFailure(queryClient, second, "status_unconfirmed");
    expect(queryClient.getQueryData(ARCHIVE_AGENT_FAILURE_QUERY_KEY)).toEqual({
      "server-a:agent-1": "refused_active",
      "server-b:agent-1": "status_unconfirmed",
    });
    setArchiveAgentFailure(queryClient, first, null);
    expect(queryClient.getQueryData(ARCHIVE_AGENT_FAILURE_QUERY_KEY)).toEqual({
      "server-b:agent-1": "status_unconfirmed",
    });
  });

  it("requires public same-agent state before retryability and preserves partial outcomes", () => {
    expect(archiveFailureAfterPublicStatus(null)).toBe("active_unconfirmed");
    expect(archiveFailureAfterPublicStatus("2026-10-01T00:00:00.000Z")).toBe(
      "parent_archived_unconfirmed",
    );
    expect(archiveFailureAfterPublicStatus(undefined)).toBe("status_unconfirmed");
    expect(archiveFailureAfterPublicStatus("invalid-date")).toBe("status_unconfirmed");
  });

  it("allows explicit Retry only for confirmed refusal, not a point-in-time active read", () => {
    const queryClient = new QueryClient();
    const input = { serverId: "server-a", agentId: "agent-1" };
    setArchiveAgentFailure(queryClient, input, "refused_active");
    expect(canRetryArchiveAgent(queryClient, input)).toBe(true);
    setArchiveAgentFailure(queryClient, input, archiveFailureAfterPublicStatus(null));
    expect(canRetryArchiveAgent(queryClient, input)).toBe(false);
    setArchiveAgentFailure(queryClient, input, "parent_archived_unconfirmed");
    expect(canRetryArchiveAgent(queryClient, input)).toBe(false);
    setArchiveAgentFailure(queryClient, input, "status_unconfirmed");
    expect(canRetryArchiveAgent(queryClient, input)).toBe(false);
  });

  it("prevents overlapping same-agent archive mutations and releases the lock", async () => {
    const queryClient = new QueryClient();
    const input = { serverId: "server-a", agentId: "agent-1" };
    let resolveFirst: (() => void) | undefined;
    const first = withArchiveAgentExclusive(
      queryClient,
      input,
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    let secondCalled = false;
    await expect(
      withArchiveAgentExclusive(queryClient, input, async () => {
        secondCalled = true;
      }),
    ).rejects.toThrow("already in progress");
    expect(secondCalled).toBe(false);
    await expect(
      withArchiveAgentExclusive(
        queryClient,
        { serverId: "server-b", agentId: "agent-1" },
        async () => "other",
      ),
    ).resolves.toBe("other");
    resolveFirst?.();
    await first;
    await expect(withArchiveAgentExclusive(queryClient, input, async () => "later")).resolves.toBe(
      "later",
    );
  });

  it("dismisses only a confirmed refusal outside an active operation", async () => {
    const queryClient = new QueryClient();
    const input = { serverId: "server-a", agentId: "agent-1" };
    setArchiveAgentFailure(queryClient, input, "status_unconfirmed");
    expect(dismissArchiveAgentFailureIfIdle(queryClient, input)).toBe(false);
    setArchiveAgentFailure(queryClient, input, "refused_active");
    let release: (() => void) | undefined;
    const active = withArchiveAgentExclusive(
      queryClient,
      input,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    expect(dismissArchiveAgentFailureIfIdle(queryClient, input)).toBe(false);
    expect(queryClient.getQueryData(ARCHIVE_AGENT_FAILURE_QUERY_KEY)).toEqual({
      "server-a:agent-1": "refused_active",
    });
    release?.();
    await active;
    expect(dismissArchiveAgentFailureIfIdle(queryClient, input)).toBe(true);
    expect(queryClient.getQueryData(ARCHIVE_AGENT_FAILURE_QUERY_KEY)).toEqual({});
  });

  it("tracks pending archive state in shared react-query cache", () => {
    const queryClient = new QueryClient();

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(false);

    setAgentArchiving({
      queryClient,
      serverId: "server-a",
      agentId: "agent-1",
      isArchiving: true,
    });

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(true);
    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-2",
      }),
    ).toBe(false);

    setAgentArchiving({
      queryClient,
      serverId: "server-a",
      agentId: "agent-1",
      isArchiving: false,
    });

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(false);
  });

  it("selects pending archive ids for a single server", () => {
    const pendingIds = selectPendingArchiveAgentIds(
      {
        "server-a:agent-1": true,
        "server-a:agent-2": true,
        "server-b:agent-3": true,
      },
      "server-a",
    );

    expect(Array.from(pendingIds)).toEqual(["agent-1", "agent-2"]);
  });

  it("removes an archived agent from cached list payloads", () => {
    const payload = {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
      pageInfo: { hasMore: false },
    };

    const next = removeAgentFromListPayload(payload, "agent-1");

    expect(next.entries).toEqual([{ agent: { id: "agent-2" } }]);
    expect(next.pageInfo).toEqual({ hasMore: false });
  });

  it("applies archived agent close results to session state and cached lists", async () => {
    const queryClient = new QueryClient();
    useSessionStore.getState().initializeSession("server-a", {} as DaemonClient);
    useSessionStore.getState().setAgents("server-a", new Map([["agent-1", makeAgent()]]));
    queryClient.setQueryData(["sidebarAgentsList", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(["allAgents", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(agentHistoryQueryKey("server-a"), {
      pages: [
        {
          agents: [
            { id: "agent-1", archivedAt: null },
            { id: "agent-2", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
    queryClient.setQueryData(allAgentHistoryQueryKey(["server-a", "server-b"]), {
      pages: [
        {
          agents: [
            { id: "agent-1", serverId: "server-a", archivedAt: null },
            { id: "agent-1", serverId: "server-b", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });

    applyArchivedAgentCloseResults({
      queryClient,
      serverId: "server-a",
      results: [{ agentId: "agent-1", archivedAt: "2026-04-01T04:00:00.000Z" }],
    });

    expect(
      useSessionStore
        .getState()
        .sessions["server-a"]?.agents.get("agent-1")
        ?.archivedAt?.toISOString(),
    ).toBe("2026-04-01T04:00:00.000Z");
    expect(queryClient.getQueryData(["sidebarAgentsList", "server-a"])).toEqual({
      entries: [{ agent: { id: "agent-2" } }],
    });
    expect(queryClient.getQueryData(["allAgents", "server-a"])).toEqual({
      entries: [{ agent: { id: "agent-2" } }],
    });
    expect(queryClient.getQueryData(agentHistoryQueryKey("server-a"))).toEqual({
      pages: [
        {
          agents: [
            { id: "agent-1", archivedAt: new Date("2026-04-01T04:00:00.000Z") },
            { id: "agent-2", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
    expect(
      queryClient.getQueryState(allAgentHistoryQueryKey(["server-a", "server-b"]))?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryData(allAgentHistoryQueryKey(["server-a", "server-b"]))).toEqual({
      pages: [
        {
          agents: [
            {
              id: "agent-1",
              serverId: "server-a",
              archivedAt: new Date("2026-04-01T04:00:00.000Z"),
            },
            { id: "agent-1", serverId: "server-b", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
  });

  it("can apply archived agent close results without invalidating cached lists", () => {
    const queryClient = new QueryClient();
    useSessionStore.getState().initializeSession("server-a", {} as DaemonClient);
    useSessionStore.getState().setAgents("server-a", new Map([["agent-1", makeAgent()]]));
    queryClient.setQueryData(["sidebarAgentsList", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(["allAgents", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(agentHistoryQueryKey("server-a"), {
      pages: [
        {
          agents: [{ id: "agent-1", archivedAt: null }],
        },
      ],
      pageParams: [null],
    });
    queryClient.setQueryData(allAgentHistoryQueryKey(["server-a"]), {
      pages: [{ agents: [{ id: "agent-1", serverId: "server-a", archivedAt: null }] }],
      pageParams: [null],
    });

    applyArchivedAgentCloseResults({
      queryClient,
      serverId: "server-a",
      results: [{ agentId: "agent-1", archivedAt: "2026-04-01T04:00:00.000Z" }],
      invalidateQueries: false,
    });

    expect(queryClient.getQueryState(["sidebarAgentsList", "server-a"])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(["allAgents", "server-a"])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(agentHistoryQueryKey("server-a"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(allAgentHistoryQueryKey(["server-a"]))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryData(agentHistoryQueryKey("server-a"))).toEqual({
      pages: [
        {
          agents: [{ id: "agent-1", archivedAt: new Date("2026-04-01T04:00:00.000Z") }],
        },
      ],
      pageParams: [null],
    });
    expect(queryClient.getQueryData(allAgentHistoryQueryKey(["server-a"]))).toEqual({
      pages: [
        {
          agents: [
            {
              id: "agent-1",
              serverId: "server-a",
              archivedAt: new Date("2026-04-01T04:00:00.000Z"),
            },
          ],
        },
      ],
      pageParams: [null],
    });
  });
});
