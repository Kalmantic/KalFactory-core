import { describe, expect, it } from "vitest";
import { appearanceBoundaryOwnsRoute } from "./appearance-route-boundary";

describe("appearance route boundary ownership", () => {
  it("leaves the root host parent mounted while keying root visual leaves", () => {
    expect(appearanceBoundaryOwnsRoute("root", "h/[serverId]")).toBe(false);
    for (const routeName of [
      "index",
      "welcome",
      "settings/index",
      "settings/[section]",
      "new",
      "open-project",
      "sessions",
      "schedules",
      "pair-scan",
      "settings/hosts/[serverId]/index",
      "settings/hosts/[serverId]/[hostSection]",
      "settings/hosts/[serverId]/projects/index",
      "settings/hosts/[serverId]/projects/[projectId]",
    ]) {
      expect(appearanceBoundaryOwnsRoute("root", routeName), routeName).toBe(true);
    }
  });

  it("leaves plugin surfaces mounted while keying ordinary host visual leaves", () => {
    for (const routeName of [
      "plugin/[pluginId]/[surfaceId]",
      "plugin/[pluginId]/[contributionKind]/[contributionId]",
    ]) {
      expect(appearanceBoundaryOwnsRoute("host", routeName), routeName).toBe(false);
    }
    for (const routeName of [
      "index",
      "workspace/[workspaceId]/index",
      "agent/[agentId]",
      "sessions",
      "open-project",
      "settings",
    ]) {
      expect(appearanceBoundaryOwnsRoute("host", routeName), routeName).toBe(true);
    }
  });

  it("keeps the native Appearance editor mounted while its numeric setting commits", () => {
    expect(
      appearanceBoundaryOwnsRoute(
        "root",
        "settings/[section]",
        { section: "appearance" },
        "native",
      ),
    ).toBe(false);
  });

  it.each([
    undefined,
    {},
    { section: undefined },
    { section: null },
    { section: 42 },
    { section: false },
    { section: ["appearance"] },
  ])("keeps a native settings section mounted while its slug is unavailable: %j", (params) => {
    expect(appearanceBoundaryOwnsRoute("root", "settings/[section]", params, "native")).toBe(false);
  });

  it.each(["general", "agents", "factory", "terminals", "workspaces", "names", ""])(
    "keeps the existing keyed boundary for native settings section %j",
    (section) => {
      expect(appearanceBoundaryOwnsRoute("root", "settings/[section]", { section }, "native")).toBe(
        true,
      );
    },
  );

  it("keeps the web Appearance editor mounted when an appearance setting commits", () => {
    expect(
      appearanceBoundaryOwnsRoute("root", "settings/[section]", { section: "appearance" }, "web"),
    ).toBe(false);
  });

  it.each([{ section: "general" }, { section: undefined }, {}, undefined])(
    "keeps the keyed settings section boundary on web outside Appearance: %j",
    (params) => {
      expect(appearanceBoundaryOwnsRoute("root", "settings/[section]", params, "web")).toBe(true);
    },
  );

  it("does not expand the native exception to other root or host routes", () => {
    for (const routeName of [
      "settings/index",
      "settings/hosts/[serverId]/index",
      "index",
      "open-project",
    ]) {
      expect(
        appearanceBoundaryOwnsRoute("root", routeName, { section: "appearance" }, "native"),
        routeName,
      ).toBe(true);
    }
    expect(
      appearanceBoundaryOwnsRoute("root", "h/[serverId]", { section: "appearance" }, "native"),
    ).toBe(false);
    for (const routeName of [
      "plugin/[pluginId]/[surfaceId]",
      "plugin/[pluginId]/[contributionKind]/[contributionId]",
    ]) {
      expect(
        appearanceBoundaryOwnsRoute("host", routeName, { section: "appearance" }, "native"),
        routeName,
      ).toBe(false);
    }
    expect(
      appearanceBoundaryOwnsRoute("host", "settings", { section: "appearance" }, "native"),
    ).toBe(true);
  });
});
