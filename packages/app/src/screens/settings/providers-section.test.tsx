/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@openkals/protocol/agent-types";
import type { MutableDaemonConfig } from "@openkals/protocol/messages";
import type { AcpProviderCatalogItem } from "@/hooks/use-acp-provider-catalog";

const {
  theme,
  snapshotState,
  configState,
  patchConfigMock,
  openProviderSettingsMock,
  pushMock,
  refreshMock,
  runtimeState,
  layoutState,
  hostFeaturesState,
} = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, "1.5": 6, 2: 8, 3: 12, 4: 16, 6: 24 },
    iconSize: { sm: 14, md: 20 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontWeight: { normal: "400", medium: "500" },
    fontFamily: { ui: "Instrument Sans", mono: "IBM Plex Mono" },
    borderRadius: { lg: 8, full: 9999, none: 0 },
    opacity: { 50: 0.5 },
    colors: {
      surface0: "#000",
      surface1: "#111",
      surface2: "#222",
      surface3: "#333",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      border: "#555",
      accent: "#0a84ff",
      statusSuccess: "#00ff00",
      statusWarning: "#ff9500",
      statusDanger: "#ff0000",
      sendbackText: "#c2410c",
      palette: { red: { 300: "#ff6b6b" }, white: "#fff" },
    },
  },
  snapshotState: {
    entries: undefined as ProviderSnapshotEntry[] | undefined,
    isLoading: false,
    isRefreshing: false,
  },
  configState: {
    config: null as MutableDaemonConfig | null,
  },
  patchConfigMock: vi.fn(async () => undefined),
  openProviderSettingsMock: vi.fn(),
  pushMock: vi.fn(),
  refreshMock: vi.fn(async () => {}),
  runtimeState: { connected: true },
  layoutState: { compact: false },
  hostFeaturesState: { providerRemoval: false },
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => layoutState.compact,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  Text: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", null, children),
  Pressable: ({
    children,
    onPress,
    onHoverIn,
    onHoverOut,
    accessibilityRole,
    accessibilityLabel,
    disabled,
    testID,
  }: {
    children?:
      | React.ReactNode
      | ((state: { pressed: boolean; hovered: boolean }) => React.ReactNode);
    onPress?: (event: React.MouseEvent) => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "div",
      {
        role: accessibilityRole,
        "aria-label": accessibilityLabel,
        "aria-disabled": disabled ? "true" : undefined,
        "data-testid": testID,
        onClick: disabled ? undefined : onPress,
        onMouseEnter: onHoverIn,
        onMouseLeave: onHoverOut,
      },
      typeof children === "function" ? children({ pressed: false, hovered: false }) : children,
    ),
  ActivityIndicator: () => React.createElement("span", { "data-testid": "activity-indicator" }),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function" ? (factory as (t: typeof theme) => unknown)(theme) : factory,
  },
  useUnistyles: () => ({ theme, rt: { breakpoint: "md" } }),
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => () => React.createElement("span", { "data-icon": name });
  return {
    ChevronRight: icon("ChevronRight"),
    MoreHorizontal: icon("MoreHorizontal"),
    Trash2: icon("Trash2"),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      (
        ({
          "settings.providers.providerDetails": "{{name}} provider details",
          "settings.providers.actions.renameTitle": "Rename provider",
          "settings.providers.enableProvider": "Enable {{name}}",
          "settings.providers.statuses.disabled": "Disabled",
          "settings.providers.statuses.available": "Available",
          "settings.providers.readiness.ready": "Ready",
          "settings.providers.readiness.checking": "Checking...",
          "settings.providers.readiness.needsAttention": "Needs attention",
          "settings.providers.readiness.authenticationNeeded": "Check sign-in",
          "settings.providers.readiness.unavailable": "Unavailable",
          "settings.providers.statuses.loading": "Loading",
          "settings.providers.statuses.error": "Error",
          "settings.providers.statuses.notInstalled": "Not installed",
          "settings.providers.models.one": "1 model",
          "settings.providers.models.many": "{{count}} models",
          "settings.providers.addErrorTitle": "Unable to add provider",
          "settings.providers.updateErrorTitle": "Unable to update provider",
          "settings.providers.actions.menu": "{{name}} actions",
          "settings.providers.actions.remove": "Remove provider",
          "settings.providers.actions.removing": "Removing...",
          "settings.providers.remove.confirmTitle": "Remove {{name}}?",
          "settings.providers.remove.confirmMessage":
            "This deletes the provider entry from config.json. It cannot be undone.",
          "settings.providers.remove.confirm": "Remove",
          "settings.providers.remove.errorTitle": "Unable to remove provider",
          "common.emptyCause.hostOffline.title": "Host offline",
          "common.emptyCause.hostOffline.detail": "Reconnect to view this host's data",
          "common.emptyCause.hostOffline.action": "Retry",
          "common.connectionStatus.offline": "Offline",
          "common.emptyCause.noProvider.title": "No provider is ready",
          "common.emptyCause.noProvider.detail": "Set up a provider before starting",
          "common.emptyCause.noProvider.action": "Open providers",
          "settings.providers.retrying": "Retrying...",
          "settings.providers.updating": "Updating...",
          "settings.providers.title": "Providers",
          "settings.providers.failure.rejected": "The host did not accept the change.",
          "settings.providers.failure.unchanged": "{{name}} is unchanged.",
          "settings.providers.failure.tryAgain": "Try again.",
          "settings.providers.failure.waitForCurrentChange":
            "Wait for the other provider change to finish, then retry.",
          "common.actions.retry": "Retry",
        })[key] ?? key
      )
        .replaceAll("{{name}}", String(values?.name ?? ""))
        .replaceAll("{{count}}", String(values?.count ?? "")),
  }),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  TooltipContent: () => null,
}));

vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange?: (next: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    React.createElement("div", {
      role: "switch",
      "aria-checked": value ? "true" : "false",
      "aria-disabled": disabled ? "true" : undefined,
      "aria-label": accessibilityLabel,
      "data-testid": testID ?? "provider-switch",
      onClick: (event: React.MouseEvent) => {
        if (disabled) return;
        event.stopPropagation();
        onValueChange?.(!value);
      },
    }),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuTrigger: ({
    children,
    onPressIn,
    accessibilityRole,
    accessibilityLabel,
    testID,
  }: {
    children?:
      | React.ReactNode
      | ((state: { pressed: boolean; hovered: boolean; open: boolean }) => React.ReactNode);
    onPressIn?: (event: { stopPropagation: () => void }) => void;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        role: accessibilityRole,
        "aria-label": accessibilityLabel,
        "data-testid": testID,
        onMouseDown: (event: React.MouseEvent) => onPressIn?.(event),
        onClick: (event: React.MouseEvent) => event.stopPropagation(),
      },
      typeof children === "function"
        ? children({ pressed: false, hovered: false, open: false })
        : children,
    ),
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
    status,
    pendingLabel,
    testID,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    status?: "idle" | "pending" | "success";
    pendingLabel?: string;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": testID,
        disabled: status === "pending" || status === "success",
        onClick: (event: React.MouseEvent) => {
          event.stopPropagation();
          onSelect?.();
        },
      },
      status === "pending" ? pendingLabel : children,
    ),
}));

vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string) => () =>
    React.createElement("span", { "data-icon": `provider-${provider}` }),
}));

vi.mock("@/stores/provider-settings-store", () => ({
  useProviderSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ open: openProviderSettingsMock }),
}));

vi.mock("@/components/provider-catalog-list", () => ({
  ProviderCatalogList: ({
    onInstall,
    installingProviderId,
  }: {
    onInstall: (entry: AcpProviderCatalogItem) => void;
    installingProviderId: string | null;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "install-provider-test",
        disabled: installingProviderId === testAcpEntry.id,
        onClick: () => onInstall(testAcpEntry),
      },
      "Add Test ACP",
    ),
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: snapshotState.entries,
    isLoading: snapshotState.isLoading,
    isFetching: false,
    isRefreshing: snapshotState.isRefreshing,
    error: null,
    supportsSnapshot: true,
    refresh: refreshMock,
    refetchIfStale: vi.fn(),
  }),
}));

vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: ({
    visible,
    initialValue,
    onSubmit,
  }: {
    visible: boolean;
    initialValue: string;
    onSubmit: (value: string) => Promise<void> | void;
  }) =>
    visible
      ? React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "provider-rename-modal",
            "data-initial": initialValue,
            onClick: () => void onSubmit("  My Claude  "),
          },
          "Rename",
        )
      : null,
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: configState.config,
    isLoading: false,
    patchConfig: patchConfigMock,
  }),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => runtimeState.connected,
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => hostFeaturesState.providerRemoval,
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: vi.fn(async () => true),
}));

import { ProvidersSection } from "./providers-section";

const testAcpEntry: AcpProviderCatalogItem = {
  id: "test-acp",
  title: "Test ACP",
  description: "Test provider",
  version: "1.0.0",
  installLink: "https://example.test",
  command: ["test-acp"],
};

const claudeEntry: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  label: "Claude",
  description: "Claude Code",
  defaultModeId: null,
  modes: [],
  models: [
    { provider: "claude", id: "claude-opus-4-7", label: "Claude Opus 4.7" },
    { provider: "claude", id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { provider: "claude", id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
};

const disabledCodexEntry: ProviderSnapshotEntry = {
  provider: "codex",
  status: "unavailable",
  enabled: false,
  label: "Codex",
  description: "OpenAI Codex",
  defaultModeId: null,
  modes: [],
};

function makeConfig(providers: MutableDaemonConfig["providers"] = {}): MutableDaemonConfig {
  return {
    relay: { enabled: false },
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    providers,
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
  };
}

function descendants(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>("*"));
}

function indexOfMatches(nodes: HTMLElement[], selector: string): number {
  return nodes.findIndex((node) => node.matches(selector));
}

function indexOfText(nodes: HTMLElement[], text: string): number {
  return nodes.findIndex((node) => node.textContent?.trim() === text);
}

describe("ProvidersSection", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    snapshotState.entries = undefined;
    snapshotState.isLoading = false;
    snapshotState.isRefreshing = false;
    configState.config = null;
    patchConfigMock.mockReset();
    patchConfigMock.mockResolvedValue(undefined);
    openProviderSettingsMock.mockReset();
    pushMock.mockReset();
    refreshMock.mockReset();
    runtimeState.connected = true;
    layoutState.compact = false;
    hostFeaturesState.providerRemoval = false;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    vi.unstubAllGlobals();
  });

  function render(serverId = "server-1"): void {
    act(() => {
      root?.render(<ProvidersSection serverId={serverId} />);
    });
  }

  function findRow(accessibilityLabel: string): HTMLElement {
    const row = container?.querySelector<HTMLElement>(
      `[role="button"][aria-label="${accessibilityLabel}"]`,
    );
    if (!row) throw new Error(`Expected row with aria-label "${accessibilityLabel}"`);
    return row;
  }

  it("names a missing provider and opens this host's providers", () => {
    snapshotState.entries = [];

    render();

    expect(container?.textContent).toContain("No provider is ready");
    expect(container?.textContent).toContain("Set up a provider before starting");
    const action = container?.querySelector<HTMLElement>('[aria-label="Open providers"]');
    if (!action) throw new Error("Expected Open providers");
    act(() => {
      action.click();
    });
    expect(pushMock).toHaveBeenCalledWith("/settings/hosts/server-1/providers");
  });

  it("names an offline host and retries the provider snapshot", () => {
    runtimeState.connected = false;

    render();

    expect(container?.textContent).toContain("Host offline");
    expect(container?.textContent).toContain("Reconnect to view this host's data");
    const action = container?.querySelector<HTMLElement>('[aria-label="Retry"]');
    if (!action) throw new Error("Expected Retry");
    act(() => {
      action.click();
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("retains previously loaded provider rows during a disconnect and restores actions after reconnect", () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();
    render();
    expect(findRow("Claude provider details · Ready")).toBeDefined();

    runtimeState.connected = false;
    snapshotState.isRefreshing = true;
    render();

    expect(container?.textContent).toContain("Host offline");
    const cachedRow = findRow("Claude provider details · Offline");
    expect(cachedRow.getAttribute("aria-disabled")).toBe("true");
    expect(cachedRow.querySelector('[role="switch"]')?.getAttribute("aria-disabled")).toBe("true");
    expect(container?.textContent).not.toContain("Ready");
    const retrying = container?.querySelector<HTMLElement>('[aria-label="Retrying..."]');
    expect(retrying).not.toBeNull();
    act(() => {
      cachedRow.click();
      retrying?.click();
    });
    expect(openProviderSettingsMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();

    runtimeState.connected = true;
    snapshotState.isRefreshing = false;
    render();
    const liveRow = findRow("Claude provider details · Ready");
    expect(liveRow.getAttribute("aria-disabled")).toBeNull();
  });

  it("labels a provider retry in progress and ignores a second press", () => {
    runtimeState.connected = false;
    snapshotState.isRefreshing = true;

    render();

    const action = container?.querySelector<HTMLElement>('[aria-label="Retrying..."]');
    if (!action) throw new Error("Expected Retrying...");
    expect(action.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      action.click();
    });
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("keeps the provider list readable while a refresh updates", () => {
    snapshotState.entries = [claudeEntry];
    snapshotState.isRefreshing = true;
    configState.config = makeConfig();

    render();

    expect(container?.textContent).toContain("Updating...");
    expect(container?.textContent).toContain("Claude");
  });

  it("identifies authentication needs and opens that provider's setup without guessing for other failures", () => {
    snapshotState.entries = [
      { ...claudeEntry, status: "error", error: "Please sign in to continue" },
      { ...disabledCodexEntry, enabled: true, status: "unavailable", error: "Connection failed" },
    ];
    configState.config = makeConfig();

    render();

    const row = findRow("Claude provider details · Check sign-in");
    expect(findRow("Codex provider details · Unavailable")).toBeDefined();
    act(() => row.click());
    expect(openProviderSettingsMock).toHaveBeenCalledWith({
      serverId: "server-1",
      provider: "claude",
    });
  });

  it("offers sign-in for a loaded catalog with confirmed missing authentication", () => {
    snapshotState.entries = [{ ...claudeEntry, status: "ready", authStatus: "unauthenticated" }];
    configState.config = makeConfig();
    render();
    const row = findRow("Claude provider details · Check sign-in");
    act(() => row.click());
    expect(openProviderSettingsMock).toHaveBeenCalledWith({
      serverId: "server-1",
      provider: "claude",
    });
  });

  it("renders the disabled provider with its server-provided label in snapshot order", () => {
    snapshotState.entries = [claudeEntry, disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });

    render();

    const rows = Array.from(
      container?.querySelectorAll<HTMLElement>(
        '[role="button"][aria-label*="provider details ·"]',
      ) ?? [],
    );
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Claude provider details · Ready",
      "Codex provider details · Disabled",
    ]);

    const codexRow = findRow("Codex provider details · Disabled");
    const codexNodes = descendants(codexRow);
    expect(indexOfText(codexNodes, "Codex")).toBeGreaterThanOrEqual(0);
    expect(indexOfText(codexNodes, "codex")).toBe(-1);
    expect(indexOfText(codexNodes, "Disabled")).toBeGreaterThanOrEqual(0);
  });

  it("composes the row as chevron, icon, label, status, model count, then switch", () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const row = findRow("Claude provider details · Ready");
    const nodes = descendants(row);
    const chevron = indexOfMatches(nodes, '[data-icon="ChevronRight"]');
    const icon = indexOfMatches(nodes, '[data-icon="provider-claude"]');
    const label = indexOfText(nodes, "Claude");
    const status = indexOfText(nodes, "Ready");
    const modelCount = indexOfText(nodes, "3 models");
    const switchEl = indexOfMatches(nodes, '[role="switch"]');

    expect(chevron).toBeGreaterThanOrEqual(0);
    expect(icon).toBeGreaterThan(chevron);
    expect(label).toBeGreaterThan(icon);
    expect(status).toBeGreaterThan(label);
    expect(modelCount).toBeGreaterThan(status);
    expect(switchEl).toBeGreaterThan(modelCount);
  });

  it("opens the diagnostic sheet when the outer row is pressed for a disabled provider", () => {
    snapshotState.entries = [disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });

    render();

    expect(openProviderSettingsMock).not.toHaveBeenCalled();

    const row = findRow("Codex provider details · Disabled");
    act(() => {
      row.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(openProviderSettingsMock).toHaveBeenCalledTimes(1);
    expect(openProviderSettingsMock).toHaveBeenCalledWith({
      serverId: "server-1",
      provider: "codex",
    });
  });

  it("toggles the provider enabled flag through patchConfig when the switch is pressed", async () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const row = findRow("Claude provider details · Ready");
    const switchEl = row.querySelector<HTMLElement>('[role="switch"]');
    expect(switchEl).not.toBeNull();
    expect(switchEl?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      switchEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledTimes(1);
    expect(patchConfigMock).toHaveBeenCalledWith({
      providers: { claude: { enabled: false } },
    });
  });

  it("renames a provider from its name and saves the trimmed label", async () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const nameButton = document.querySelector<HTMLElement>('[aria-label="Rename provider"]');
    expect(nameButton?.textContent).toBe("Claude");
    await act(async () => {
      nameButton?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const modal = document.querySelector<HTMLElement>('[data-testid="provider-rename-modal"]');
    expect(modal?.getAttribute("data-initial")).toBe("Claude");
    await act(async () => {
      modal?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledWith({
      providers: { claude: { label: "My Claude" } },
    });
  });

  it("retries the same provider update from the error and replaces that error on a second failure", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("Host is not connected"));
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const switchEl = findRow("Claude provider details · Ready").querySelector<HTMLElement>(
      '[role="switch"]',
    );
    await act(async () => {
      switchEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(container?.textContent).toContain("Host is not connected");
    expect(container?.textContent).toContain("Claude is unchanged.");
    expect(container?.textContent).toContain("Try again.");

    patchConfigMock.mockRejectedValueOnce(new Error("Still offline"));
    const retry = container?.querySelector<HTMLElement>('[aria-label="Retry"]');
    if (!retry) throw new Error("Expected Retry");
    await act(async () => {
      retry.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledTimes(2);
    expect(patchConfigMock).toHaveBeenNthCalledWith(2, {
      providers: { claude: { enabled: false } },
    });
    expect(container?.textContent).toContain("Still offline");
    expect(container?.textContent).not.toContain("Host is not connected");
  });

  it("keeps a failed provider update visible and prevents duplicate retries while pending", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("Host is not connected"));
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();
    render();

    await act(async () => {
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });

    let completeRetry: (() => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          completeRetry = () => resolve(undefined);
        }),
    );
    const retry = container?.querySelector<HTMLElement>(
      '[data-testid="providers-failure"] [aria-label="Retry"]',
    );
    if (!retry) throw new Error("Expected failed-mutation Retry");
    await act(async () => {
      retry.click();
    });

    expect(container?.textContent).toContain("Host is not connected");
    expect(
      findRow("Claude provider details · Ready")
        .querySelector('[role="switch"]')
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
    const retrying = container?.querySelector<HTMLElement>(
      '[data-testid="providers-failure"] [aria-label="Retrying..."]',
    );
    expect(retrying?.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      retrying?.click();
      retry.click();
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });
    expect(patchConfigMock).toHaveBeenCalledTimes(2);
    expect(openProviderSettingsMock).not.toHaveBeenCalled();

    await act(async () => {
      completeRetry?.();
    });
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
  });

  it("keeps the previous error during retry, then shows the new rejection and restores Retry", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("First rejection"));
    snapshotState.entries = [claudeEntry];
    render();
    await act(async () => {
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });

    let rejectRetry: ((error: Error) => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((_resolve, reject) => {
          rejectRetry = reject;
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    expect(container?.textContent).toContain("First rejection");
    expect(
      container?.querySelector('[data-testid="providers-failure"] [aria-label="Retrying..."]'),
    ).not.toBeNull();

    await act(async () => {
      rejectRetry?.(new Error("Second rejection"));
    });
    expect(container?.textContent).toContain("Second rejection");
    expect(container?.textContent).not.toContain("First rejection");
    expect(
      container?.querySelector('[data-testid="providers-failure"] [aria-label="Retry"]'),
    ).not.toBeNull();
  });

  it("keeps a new provider's Retry waiting while an older provider retry is in flight", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("First rejection"));
    snapshotState.entries = [claudeEntry, disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });
    render();
    await act(async () => {
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });

    let completeRetry: (() => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          completeRetry = () => resolve(undefined);
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    patchConfigMock.mockRejectedValueOnce(new Error("Codex change failed"));
    await act(async () => {
      findRow("Codex provider details · Disabled")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });
    expect(container?.textContent).toContain("Codex change failed");
    expect(container?.textContent).toContain("Codex is unchanged.");
    expect(container?.textContent).toContain(
      "Wait for the other provider change to finish, then retry.",
    );
    const waitingRetry = container?.querySelector<HTMLElement>(
      '[data-testid="providers-failure"] [aria-label="Retry"]',
    );
    expect(waitingRetry?.getAttribute("aria-disabled")).toBe("true");
    expect(
      container?.querySelector('[data-testid="providers-failure"] [aria-label="Retrying..."]'),
    ).toBeNull();
    act(() => waitingRetry?.click());
    expect(patchConfigMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      completeRetry?.();
    });
    expect(container?.textContent).toContain("Codex change failed");
    expect(container?.textContent).not.toContain(
      "Wait for the other provider change to finish, then retry.",
    );
    const readyRetry = container?.querySelector<HTMLElement>(
      '[data-testid="providers-failure"] [aria-label="Retry"]',
    );
    expect(readyRetry?.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => readyRetry?.click());
    expect(patchConfigMock).toHaveBeenCalledTimes(4);
    expect(patchConfigMock).toHaveBeenNthCalledWith(4, {
      providers: { codex: { enabled: true } },
    });
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
  });

  it("retains a retrying provider failure when another provider change succeeds", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("First Claude rejection"));
    snapshotState.entries = [claudeEntry, disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });
    render();
    await act(async () => {
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });

    let rejectClaudeRetry: ((error: Error) => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((_resolve, reject) => {
          rejectClaudeRetry = reject;
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    await act(async () => {
      findRow("Codex provider details · Disabled")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });
    expect(patchConfigMock).toHaveBeenCalledTimes(3);
    expect(patchConfigMock).toHaveBeenNthCalledWith(1, {
      providers: { claude: { enabled: false } },
    });
    expect(patchConfigMock).toHaveBeenNthCalledWith(2, {
      providers: { claude: { enabled: false } },
    });
    expect(patchConfigMock).toHaveBeenNthCalledWith(3, {
      providers: { codex: { enabled: true } },
    });
    expect(container?.textContent).toContain("First Claude rejection");
    expect(container?.textContent).toContain("Claude is unchanged.");
    expect(
      container?.querySelector('[data-testid="providers-failure"] [aria-label="Retrying..."]'),
    ).not.toBeNull();

    await act(async () => rejectClaudeRetry?.(new Error("Second Claude rejection")));
    expect(container?.textContent).toContain("Second Claude rejection");
    expect(container?.textContent).not.toContain("First Claude rejection");
    expect(container?.textContent).toContain("Claude is unchanged.");
    expect(
      container
        ?.querySelector('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("does not show an old server's retry result after switching hosts", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("Old host failed"));
    snapshotState.entries = [claudeEntry];
    render("server-1");
    await act(async () => {
      findRow("Claude provider details · Ready")
        .querySelector<HTMLElement>('[role="switch"]')
        ?.click();
    });

    let rejectRetry: ((error: Error) => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((_resolve, reject) => {
          rejectRetry = reject;
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    render("server-2");
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
    await act(async () => {
      rejectRetry?.(new Error("Late old host rejection"));
    });
    expect(container?.textContent).not.toContain("Late old host rejection");
    render("server-1");
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
  });

  it("retries the same failed add-provider patch and refreshes its provider", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("Add failed"));
    render();
    await act(async () => {
      container?.querySelector<HTMLElement>('[data-testid="install-provider-test"]')?.click();
    });
    expect(container?.textContent).toContain("Add failed");
    let completeRetry: (() => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          completeRetry = () => resolve(undefined);
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    expect(
      container?.querySelector<HTMLButtonElement>('[data-testid="install-provider-test"]')
        ?.disabled,
    ).toBe(true);
    expect(patchConfigMock).toHaveBeenNthCalledWith(2, {
      providers: {
        "test-acp": {
          extends: "acp",
          label: "Test ACP",
          description: "Test provider",
          command: ["test-acp"],
          env: {},
        },
      },
    });
    await act(async () => {
      completeRetry?.();
    });
    expect(refreshMock).toHaveBeenCalledWith(["test-acp"]);
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
  });

  it("retries the same failed provider removal without another confirmation", async () => {
    hostFeaturesState.providerRemoval = true;
    snapshotState.entries = [{ ...claudeEntry, source: "custom" }];
    patchConfigMock.mockRejectedValueOnce(new Error("Remove failed"));
    render();

    await act(async () => {
      container?.querySelector<HTMLElement>('[data-testid="provider-remove-claude"]')?.click();
    });
    expect(container?.textContent).toContain("Remove failed");
    expect(patchConfigMock).toHaveBeenCalledWith({ removeProviders: ["claude"] });
    let completeRetry: (() => void) | undefined;
    patchConfigMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          completeRetry = () => resolve(undefined);
        }),
    );
    await act(async () => {
      container
        ?.querySelector<HTMLElement>('[data-testid="providers-failure"] [aria-label="Retry"]')
        ?.click();
    });
    expect(
      container?.querySelector<HTMLButtonElement>('[data-testid="provider-remove-claude"]')
        ?.disabled,
    ).toBe(true);
    expect(patchConfigMock).toHaveBeenCalledTimes(2);
    expect(patchConfigMock).toHaveBeenNthCalledWith(2, { removeProviders: ["claude"] });
    await act(async () => {
      completeRetry?.();
    });
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
  });

  it("hides a stale provider mutation retry while the host is offline", async () => {
    patchConfigMock.mockRejectedValueOnce(new Error("Update failed"));
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();
    render();

    const switchEl = findRow("Claude provider details · Ready").querySelector<HTMLElement>(
      '[role="switch"]',
    );
    await act(async () => {
      switchEl?.click();
    });
    expect(container?.querySelector('[data-testid="providers-failure"]')).not.toBeNull();
    expect(patchConfigMock).toHaveBeenCalledTimes(1);

    runtimeState.connected = false;
    render();
    expect(container?.querySelector('[data-testid="providers-failure"]')).toBeNull();
    const offlineRetry = container?.querySelector<HTMLElement>(
      '[data-testid="providers-host-offline"] [aria-label="Retry"]',
    );
    expect(offlineRetry).not.toBeNull();
    act(() => {
      offlineRetry?.click();
    });
    expect(patchConfigMock).toHaveBeenCalledTimes(1);

    runtimeState.connected = true;
    render();
    expect(container?.querySelector('[data-testid="providers-failure"]')).not.toBeNull();
  });

  it("keeps concise provider status visible and named in compact rows", () => {
    layoutState.compact = true;
    snapshotState.entries = [claudeEntry, disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });

    render();

    const row = findRow("Codex provider details · Disabled");
    expect(indexOfText(descendants(row), "Disabled")).toBeGreaterThanOrEqual(0);
    expect(container?.textContent).not.toContain("3 models");
  });
});
