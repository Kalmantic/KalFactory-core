import { describe, expect, it } from "vitest";
import {
  type CollapsedProjectsState,
  mergePersistedCollapsedProjects,
  projectCollapse,
  serializeCollapsedProjects,
  setProjectCollapsed,
  togglePinnedCollapsed,
  toggleProjectCollapsed,
  toggleWorkspaceGroupCollapsed,
} from "@/stores/sidebar-collapsed-sections-store/state";

function emptyState(): CollapsedProjectsState {
  return {
    expandedProjectKeys: new Set(),
    collapsedProjectKeys: projectCollapse(new Set()),
    collapsedWorkspaceGroupKeys: new Set(),
    collapsedPinned: false,
  };
}

describe("sidebar collapsed projects transitions", () => {
  it("starts every project collapsed and remembers the ones you open", () => {
    let state = emptyState();
    expect(state.collapsedProjectKeys.has("project-a")).toBe(true);

    state = setProjectCollapsed(state, "project-a", false);
    state = toggleProjectCollapsed(state, "project-b");
    state = toggleProjectCollapsed(state, "project-a");
    state = toggleWorkspaceGroupCollapsed(state, "running");

    expect(Array.from(state.expandedProjectKeys)).toEqual(["project-b"]);
    expect(state.collapsedProjectKeys.has("project-a")).toBe(true);
    expect(state.collapsedProjectKeys.has("project-b")).toBe(false);
    expect(Array.from(state.collapsedWorkspaceGroupKeys)).toEqual(["running"]);
  });

  it("ignores the old collapsed list: a project you never opened stays collapsed", () => {
    const restored = mergePersistedCollapsedProjects(
      { collapsedProjectKeys: ["project-a"] },
      emptyState(),
    );
    expect(restored.collapsedProjectKeys.has("project-a")).toBe(true);
    expect(restored.collapsedProjectKeys.has("project-b")).toBe(true);
  });

  it("serializes opened project keys for preference storage", () => {
    const state: CollapsedProjectsState = {
      expandedProjectKeys: new Set(["project-a", "project-b"]),
      collapsedProjectKeys: projectCollapse(new Set(["project-a", "project-b"])),
      collapsedWorkspaceGroupKeys: new Set(["running"]),
      collapsedPinned: true,
    };

    expect(serializeCollapsedProjects(state)).toEqual({
      expandedProjectKeys: ["project-a", "project-b"],
      collapsedWorkspaceGroupKeys: ["running"],
      collapsedPinned: true,
    });
  });

  it("toggles and restores the pinned section collapse flag", () => {
    const toggled = togglePinnedCollapsed(emptyState());
    expect(toggled.collapsedPinned).toBe(true);

    const restored = mergePersistedCollapsedProjects({ collapsedPinned: true }, emptyState());
    expect(restored.collapsedPinned).toBe(true);
  });

  it("rejects the complete value when a persisted project key is invalid", () => {
    const restored = mergePersistedCollapsedProjects(
      { expandedProjectKeys: ["project-a", "project-b", 42] },
      emptyState(),
    );

    expect(Array.from(restored.expandedProjectKeys)).toEqual([]);
    expect(Array.from(restored.collapsedWorkspaceGroupKeys)).toEqual([]);
  });

  it("keeps the existing state object when persisted preferences do not change collapsed keys", () => {
    const currentState = emptyState();

    expect(mergePersistedCollapsedProjects(undefined, currentState)).toBe(currentState);
    expect(mergePersistedCollapsedProjects({}, currentState)).toBe(currentState);
    expect(mergePersistedCollapsedProjects({ expandedProjectKeys: [] }, currentState)).toBe(
      currentState,
    );
  });
});
