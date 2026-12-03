import { describe, expect, it } from "vitest";
import { displayedPluginSource, pluginLoadedText, pluginSourceKind } from "./plugin-source";

describe("pluginSourceKind", () => {
  it("marks the bundled path as packaged", () => {
    expect(
      pluginSourceKind({
        path: "/App/plugins/software-factory/",
        bundledPaths: ["/App/plugins/software-factory"],
      }),
    ).toBe("packaged");
  });

  it("marks a sibling checkout as local even when the id is Factory", () => {
    expect(
      pluginSourceKind({
        path: "/Users/k/work/Software-Factory-Plugins-0791-local-e2e",
        bundledPaths: ["/App/plugins/software-factory"],
      }),
    ).toBe("local");
  });

  it("does not call a directory packaged when the bundled path is unknown", () => {
    expect(pluginSourceKind({ path: "/App/plugins/software-factory" })).toBe("local");
  });

  it("keeps a missing or invalid load time empty", () => {
    expect(pluginLoadedText(undefined)).toBeNull();
    expect(pluginLoadedText("not-a-time")).toBeNull();
    expect(pluginLoadedText("2026-09-27T03:00:00.000Z")).toBe("2026-09-27T03:00:00.000Z");
  });

  it("uses the daemon source when the host reports packaged", () => {
    expect(
      displayedPluginSource({
        path: "/App/plugins/software-factory",
        source: "packaged",
      }),
    ).toBe("packaged");
  });
});
