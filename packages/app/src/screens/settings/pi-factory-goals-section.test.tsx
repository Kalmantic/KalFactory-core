// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@openkals/protocol/agent-types";
import { PiFactoryGoalsSection } from "./pi-factory-goals-section";

const fixture = vi.hoisted(() => ({
  entries: [] as ProviderSnapshotEntry[],
  patch: vi.fn(),
  refresh: vi.fn(),
  open: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: fixture.entries,
    isLoading: false,
    refresh: fixture.refresh,
  }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ patchConfig: fixture.patch }),
}));
vi.mock("@/stores/provider-settings-store", () => ({
  useProviderSettingsStore: (selector: (state: { open: typeof fixture.open }) => unknown) =>
    selector({ open: fixture.open }),
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("./settings-section", () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));
vi.mock("react-native", () => ({
  View: "div",
  Text: ({
    children,
    accessibilityRole,
  }: {
    children: React.ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.entries = [{ provider: "pi", status: "unavailable", enabled: false }];
  fixture.patch.mockResolvedValue({ providers: { pi: { enabled: true } } });
  fixture.refresh.mockResolvedValue(undefined);
  fixture.reload.mockResolvedValue(undefined);
});
afterEach(cleanup);

test("offers explicit Pi enablement and explains the required-MCP limitation without installing a goal package", async () => {
  render(
    <PiFactoryGoalsSection
      serverId="selected-host"
      qualifiedModels={0}
      onReload={fixture.reload}
    />,
  );
  expect(fixture.patch).not.toHaveBeenCalled();
  expect(
    screen.getByText(/station attempts use the bundled Factory managed goal extension/),
  ).not.toBeNull();
  expect(screen.getByText(/Other versions receive the objective as task context/)).not.toBeNull();
  expect(screen.getByText(/station requiring MCP tools is blocked before launch/)).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Enable Pi" }));
  expect(
    await screen.findByText("Pi enabled. Factory uses only models with verified vendor identity."),
  ).not.toBeNull();
  expect(fixture.patch).toHaveBeenCalledExactlyOnceWith({ providers: { pi: { enabled: true } } });
  expect(fixture.refresh).toHaveBeenCalledExactlyOnceWith(["pi"]);
  expect(fixture.reload).toHaveBeenCalledTimes(1);
});

test("a failed enable action keeps an actionable error and permits retry", async () => {
  fixture.patch.mockRejectedValue(new Error("Host disconnected"));
  render(
    <PiFactoryGoalsSection
      serverId="selected-host"
      qualifiedModels={0}
      onReload={fixture.reload}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Enable Pi" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Pi could not be enabled. Check the host connection and try again.",
  );
  expect(screen.getByRole("button", { name: "Enable Pi" }).hasAttribute("disabled")).toBe(false);
});

test("unqualified Pi models are not advertised as runnable and setup opens the selected host", () => {
  fixture.entries = [{ provider: "pi", status: "ready", enabled: true }];
  render(
    <PiFactoryGoalsSection
      serverId="selected-host"
      qualifiedModels={0}
      onReload={fixture.reload}
    />,
  );
  expect(screen.getByText(/Pi models are not qualified for Factory/)).not.toBeNull();
  expect(screen.queryByText(/available for .* qualified Pi models/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pi settings" }));
  expect(fixture.open).toHaveBeenCalledExactlyOnceWith({
    serverId: "selected-host",
    provider: "pi",
  });
  expect(fixture.patch).not.toHaveBeenCalled();
});
