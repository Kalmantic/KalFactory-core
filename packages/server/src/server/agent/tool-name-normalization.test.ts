import { describe, expect, it } from "vitest";

import {
  getopenKalsToolLeafName,
  isopenKalsToolName,
} from "@openkals/protocol/tool-name-normalization";

describe("isopenKalsToolName", () => {
  it("detects Claude Code format", () => {
    expect(isopenKalsToolName("mcp__openkals__create_agent")).toBe(true);
    expect(isopenKalsToolName("mcp__openkals__list_agents")).toBe(true);
  });

  it("detects openkals_voice variant", () => {
    expect(isopenKalsToolName("mcp__openkals_voice__create_agent")).toBe(true);
    expect(isopenKalsToolName("openkals_voice.create_agent")).toBe(true);
  });

  it("excludes speak tools", () => {
    expect(isopenKalsToolName("mcp__openkals_voice__speak")).toBe(false);
    expect(isopenKalsToolName("mcp__openkals__speak")).toBe(false);
    expect(isopenKalsToolName("openkals.speak")).toBe(false);
  });

  it("detects Codex dot format", () => {
    expect(isopenKalsToolName("openkals.create_agent")).toBe(true);
  });

  it("rejects non-openkals tools", () => {
    expect(isopenKalsToolName("Bash")).toBe(false);
    expect(isopenKalsToolName("Read")).toBe(false);
    expect(isopenKalsToolName("mcp__other_server__some_tool")).toBe(false);
  });
});

describe("getopenKalsToolLeafName", () => {
  it("extracts leaf from Claude Code format", () => {
    expect(getopenKalsToolLeafName("mcp__openkals__create_agent")).toBe("create_agent");
  });

  it("extracts leaf from Codex format", () => {
    expect(getopenKalsToolLeafName("openkals.create_agent")).toBe("create_agent");
    expect(getopenKalsToolLeafName("openkals.list_agents")).toBe("list_agents");
  });

  it("returns null for non-openkals tools", () => {
    expect(getopenKalsToolLeafName("Bash")).toBeNull();
  });
});
