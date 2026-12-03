import { describe, expect, it } from "vitest";
import {
  clearHostProviderDefault,
  explicitHostProviderDefault,
  keepProviderPreferences,
  rememberExplicitProvider,
  resolveLaunchProvider,
  type HostProviderPreferences,
} from "./host-provider-preference";

const catalog = ["claude", "codex"];
const ready = ["claude", "codex"];

function saved(): HostProviderPreferences {
  return rememberExplicitProvider(
    { hosts: {} },
    { hostId: "host-a", context: "agent", providerId: "claude", useAsDefault: true },
  );
}

describe("resolveLaunchProvider", () => {
  it("uses the host default only for the saved launch context", () => {
    const store = saved();
    expect(
      resolveLaunchProvider({
        hostId: "host-a",
        context: "agent",
        store,
        readyProviderIds: ready,
        catalogProviderIds: catalog,
      }).selectedProviderId,
    ).toBe("claude");
    expect(
      resolveLaunchProvider({
        hostId: "host-a",
        context: "factory_planning",
        store,
        readyProviderIds: ready,
        catalogProviderIds: catalog,
      }).selectedProviderId,
    ).toBeNull();
    expect(
      resolveLaunchProvider({
        hostId: "host-b",
        context: "agent",
        store,
        readyProviderIds: ready,
        catalogProviderIds: catalog,
      }).selectedProviderId,
    ).toBeNull();
  });

  it("lets a template requirement win", () => {
    const resolved = resolveLaunchProvider({
      hostId: "host-a",
      context: "factory_planning",
      store: rememberExplicitProvider(saved(), {
        hostId: "host-a",
        context: "factory_planning",
        providerId: "claude",
        useAsDefault: true,
      }),
      readyProviderIds: ready,
      catalogProviderIds: catalog,
      binding: { kind: "require", providerId: "codex" },
    });
    expect(resolved.selectedProviderId).toBe("codex");
    expect(resolved.reason).toBe("binding");
  });

  it("selects Auto when the remembered provider is not ready and keeps it visible", () => {
    const resolved = resolveLaunchProvider({
      hostId: "host-a",
      context: "agent",
      store: saved(),
      readyProviderIds: ["codex"],
      catalogProviderIds: catalog,
    });
    expect(resolved.selectedProviderId).toBeNull();
    expect(resolved.visibleProviderId).toBe("claude");
  });

  it("does not leave a removed provider selected", () => {
    const resolved = resolveLaunchProvider({
      hostId: "host-a",
      context: "agent",
      store: saved(),
      readyProviderIds: [],
      catalogProviderIds: ["codex"],
    });
    expect(resolved.selectedProviderId).toBeNull();
    expect(resolved.visibleProviderId).toBe("claude");
  });

  it("returns the saved provider id for a launch context", () => {
    expect(explicitHostProviderDefault(saved(), "host-a", "agent")).toBe("claude");
    expect(explicitHostProviderDefault(saved(), "host-a", "factory_planning")).toBeNull();
  });

  it("does not learn a default from automatic failover", () => {
    const store = saved();
    expect(keepProviderPreferences(store)).toBe(store);
    expect(
      clearHostProviderDefault(store, { hostId: "host-a", context: "agent" }).hosts["host-a"]
        ?.agent,
    ).toBeUndefined();
  });
});
