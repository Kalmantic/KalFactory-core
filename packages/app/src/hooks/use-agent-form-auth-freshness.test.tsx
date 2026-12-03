// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ProviderSnapshotEntry } from "@openkals/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { NEW_CHAT_CATALOG_WAIT_MS, useAgentFormState } from "./use-agent-form-state";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  explicitDefault: null as { providerId: string; modelId: string } | null,
  preferences: { provider: null, providerPreferences: {} },
  updatePreferences: vi.fn(),
  hosts: [{ serverId: "host-a" }, { serverId: "host-b" }],
}));

vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => mocks.hosts }));
vi.mock("@/create-agent-preferences/new-chat-model", () => ({
  useNewChatModelDefault: () => ({ choice: mocks.explicitDefault, isLoading: false }),
}));
vi.mock("./use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: mocks.preferences,
    isLoading: false,
    updatePreferences: mocks.updatePreferences,
  }),
  mergeProviderPreferences: ({ preferences }: { preferences: unknown }) => preferences,
}));
vi.mock("@/provider-selection/host-provider-preference-storage", () => ({
  loadHostProviderPreferences: async () => ({ hosts: {} }),
}));
vi.mock("./use-providers-snapshot", async () => {
  const { useCallback } = await import("react");
  const { keepPreviousData, useQuery } = await import("@tanstack/react-query");
  const { providersSnapshotQueryKey: queryKey } = await import("@/data/providers-snapshot");
  return {
    useProvidersSnapshot(serverId: string | null, options: { cwd?: string }) {
      const result = useQuery<{ entries: ProviderSnapshotEntry[] }>({
        queryKey: queryKey(serverId, options.cwd),
        queryFn: async () => ({ entries: [] }),
        enabled: false,
        placeholderData: keepPreviousData,
      });
      const refresh = useCallback(
        (providers?: string[]) => mocks.refresh(serverId, options.cwd, providers),
        [serverId, options.cwd],
      );
      return {
        entries: result.data?.entries,
        isLoading: false,
        isRefreshing: false,
        error: null,
        refresh,
        refetchIfStale: vi.fn(),
      };
    },
  };
});

const fresh = () => new Date().toISOString();
const stale = () => new Date(Date.now() - 61_000).toISOString();
function provider(
  id: string,
  authStatus: ProviderSnapshotEntry["authStatus"],
  fetchedAt: string | undefined,
): ProviderSnapshotEntry {
  return {
    provider: id,
    enabled: true,
    status: "ready",
    ...(authStatus ? { authStatus } : {}),
    ...(fetchedAt ? { fetchedAt } : {}),
    models: [{ provider: id, id: `${id}-model`, label: `${id} model`, isDefault: true }],
  };
}
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function seed(client: QueryClient, host: string, cwd: string, entries: ProviderSnapshotEntry[]) {
  client.setQueryData(providersSnapshotQueryKey(host, cwd), { entries });
}
function setup(client: QueryClient, strictMode = false) {
  const options = { initialServerId: "host-a", initialValues: { workingDir: "/repo-a" } };
  return renderHook(() => useAgentFormState(options), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        {strictMode ? <React.StrictMode>{children}</React.StrictMode> : children}
      </QueryClientProvider>
    ),
  });
}

describe("new-chat authentication freshness", () => {
  let client: QueryClient;
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.refresh.mockReset();
    mocks.updatePreferences.mockReset().mockImplementation(async () => mocks.preferences);
    mocks.explicitDefault = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    client.clear();
  });

  it("uses a fresh configured default without refreshing an unrelated stale provider", async () => {
    mocks.explicitDefault = { providerId: "claude", modelId: "claude-model" };
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", fresh()),
      provider("codex", "unknown", stale()),
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("claude"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("uses a fresh configured default while another provider is loading", async () => {
    mocks.explicitDefault = { providerId: "claude", modelId: "claude-model" };
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", fresh()),
      { ...provider("codex", "unknown", stale()), status: "loading" },
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("claude"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("does not wait forever for a provider whose catalog never finishes", async () => {
    vi.useFakeTimers();
    // No configured default; one provider is ready, another never leaves loading.
    seed(client, "host-a", "/repo-a", [
      provider("pi", "authenticated", fresh()),
      { ...provider("mock-slow", "unknown", fresh()), status: "loading" },
    ]);
    const { result } = setup(client);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(result.current.selectedProvider).toBeFalsy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NEW_CHAT_CATALOG_WAIT_MS);
    });
    expect(result.current.selectedProvider).toBe("pi");
    expect(result.current.isModelLoading).toBe(false);
  });

  it("with nothing ready it stops saying Loading, and still picks a provider that becomes ready", async () => {
    vi.useFakeTimers();
    seed(client, "host-a", "/repo-a", [
      { ...provider("pi", "authenticated", fresh()), status: "loading" },
    ]);
    const { result } = setup(client);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NEW_CHAT_CATALOG_WAIT_MS + 100);
    });
    expect(result.current.selectedProvider).toBeFalsy();
    expect(result.current.isModelLoading).toBe(false);
    await act(async () => {
      seed(client, "host-a", "/repo-a", [provider("pi", "authenticated", fresh())]);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.selectedProvider).toBe("pi");
  });

  it("refreshes stale known and unknown typed auth once before selecting the resulting catalog", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", stale()),
      provider("codex", "unknown", "invalid"),
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    expect(mocks.refresh).toHaveBeenCalledWith("host-a", "/repo-a", ["claude", "codex"]);
    expect(result.current.selectedProvider).toBeNull();
    await act(async () => {
      seed(client, "host-a", "/repo-a", [
        provider("claude", "unauthenticated", fresh()),
        provider("codex", "authenticated", fresh()),
      ]);
      pending.resolve();
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("downgrades stale auth to unknown after refresh failure", async () => {
    mocks.refresh.mockRejectedValue(new Error("offline"));
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", stale()),
      provider("codex", "authenticated", fresh()),
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("stops waiting after the bounded timeout and treats stale authentication as unknown", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", stale()),
      provider("codex", "authenticated", fresh()),
    ]);
    const { result } = setup(client);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.refresh).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_001);
    });
    expect(result.current.selectedProvider).toBe("codex");
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("continues when another provider finishes loading after a failed refresh", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    const loadingPi = { ...provider("pi", "authenticated", fresh()), status: "loading" as const };
    seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale()), loadingPi]);
    const { result } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    await act(async () => {
      seed(client, "host-a", "/repo-a", [
        { ...provider("claude", "authenticated", stale()), status: "loading" },
        loadingPi,
      ]);
      pending.reject(new Error("offline"));
    });
    expect(result.current.selectedProvider).toBeNull();
    await act(async () => {
      seed(client, "host-a", "/repo-a", [
        { ...provider("claude", "authenticated", stale()), status: "loading" },
        provider("pi", "authenticated", fresh()),
      ]);
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("pi"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("does not trust another provider's stale auth when it finishes loading during refresh", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", stale()),
      { ...provider("codex", "authenticated", stale()), status: "loading" },
      provider("pi", "authenticated", fresh()),
    ]);
    const { result } = setup(client);
    await waitFor(() =>
      expect(mocks.refresh).toHaveBeenCalledWith("host-a", "/repo-a", ["claude"]),
    );
    await act(async () => {
      seed(client, "host-a", "/repo-a", [
        provider("claude", "unauthenticated", fresh()),
        provider("codex", "authenticated", stale()),
        provider("pi", "authenticated", fresh()),
      ]);
      pending.resolve();
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("pi"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("retries OpenCode's cached no-connected-providers error once on new chat", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [
      {
        ...provider("opencode", undefined, undefined),
        status: "error",
        error:
          "OpenCode has no connected providers. Please authenticate with at least one provider.",
      },
    ]);
    const { result } = setup(client);
    await waitFor(() =>
      expect(mocks.refresh).toHaveBeenCalledWith("host-a", "/repo-a", ["opencode"]),
    );
    expect(result.current.selectedProvider).toBeNull();
    await act(async () => {
      seed(client, "host-a", "/repo-a", [provider("opencode", "authenticated", fresh())]);
      pending.resolve();
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("opencode"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("does not refresh unrelated provider errors on new chat", async () => {
    seed(client, "host-a", "/repo-a", [
      {
        ...provider("opencode", undefined, undefined),
        status: "error",
        error: "Connection timed out.",
      },
      provider("codex", "authenticated", fresh()),
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("does not loop when an authentication-error refresh fails", async () => {
    mocks.refresh.mockRejectedValue(new Error("offline"));
    seed(client, "host-a", "/repo-a", [
      { ...provider("opencode", undefined, undefined), status: "error", error: "Please sign in." },
      provider("codex", "authenticated", fresh()),
    ]);
    const { result, rerender } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    rerender();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("skips absent auth fields from older hosts", async () => {
    seed(client, "host-a", "/repo-a", [provider("claude", undefined, undefined)]);
    const { result } = setup(client);
    await waitFor(() => expect(result.current.selectedProvider).toBe("claude"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("starts at most one refresh when React replays effects in Strict Mode", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale())]);
    const { result } = setup(client, true);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(mocks.refresh).toHaveBeenCalledOnce();
    await act(async () => {
      seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", fresh())]);
      pending.resolve();
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("claude"));
  });

  it("preserves an explicit user choice made while a refresh is pending", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [
      provider("claude", "authenticated", stale()),
      provider("codex", "authenticated", fresh()),
    ]);
    const { result } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    act(() => result.current.setProviderAndModelFromUser("codex", "codex-model"));
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    await act(async () => {
      pending.resolve();
    });
    expect(result.current.selectedProvider).toBe("codex");
  });

  it.each(["host", "cwd"])(
    "does not apply a pending refresh after the %s changes",
    async (scope) => {
      const pending = deferred();
      mocks.refresh.mockReturnValue(pending.promise);
      seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale())]);
      seed(
        client,
        scope === "host" ? "host-b" : "host-a",
        scope === "cwd" ? "/repo-b" : "/repo-a",
        [provider("codex", "authenticated", fresh())],
      );
      const { result } = setup(client);
      await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
      act(() =>
        scope === "host"
          ? result.current.setSelectedServerIdFromUser("host-b")
          : result.current.setWorkingDirFromUser("/repo-b"),
      );
      await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
      await act(async () => {
        pending.resolve();
      });
      expect(result.current.selectedProvider).toBe("codex");
    },
  );

  it("does not resolve from the previous host's placeholder data", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale())]);
    const { result } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    act(() => result.current.setSelectedServerIdFromUser("host-b"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.selectedProvider).toBeNull();
    await act(async () => {
      seed(client, "host-b", "/repo-a", [provider("codex", "authenticated", fresh())]);
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("codex"));
    await act(async () => {
      pending.resolve();
    });
    expect(result.current.selectedProvider).toBe("codex");
  });

  it("reuses an in-flight refresh when switching away from and back to a host", async () => {
    const first = deferred();
    const second = deferred();
    mocks.refresh.mockImplementation((host: string) =>
      host === "host-a" ? first.promise : second.promise,
    );
    seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale())]);
    seed(client, "host-b", "/repo-a", [provider("codex", "authenticated", stale())]);
    const { result } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    act(() => result.current.setSelectedServerIdFromUser("host-b"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(2));
    act(() => result.current.setSelectedServerIdFromUser("host-a"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    await act(async () => {
      seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", fresh())]);
      first.resolve();
    });
    await waitFor(() => expect(result.current.selectedProvider).toBe("claude"));
    await act(async () => {
      second.resolve();
    });
    expect(result.current.selectedProvider).toBe("claude");
  });

  it("does not apply the result of a refresh after unmount", async () => {
    const pending = deferred();
    mocks.refresh.mockReturnValue(pending.promise);
    seed(client, "host-a", "/repo-a", [provider("claude", "authenticated", stale())]);
    const { unmount } = setup(client);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    unmount();
    await act(async () => {
      pending.resolve();
    });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});
