import { describe, expect, it } from "vitest";
import {
  agentConversationBelongsToWorkspace,
  createEmbeddedAgentTimelineSourceId,
  publishEmbeddedAgentTimelineVisibility,
  resolveEmbeddedAgentInputState,
} from "./embedded-agent-conversation.shared";

describe("agentConversationBelongsToWorkspace", () => {
  it("accepts only the workspace that owns the selected agent", () => {
    expect(
      agentConversationBelongsToWorkspace({
        agentWorkspaceId: "wks_1",
        panelWorkspaceId: "wks_1",
      }),
    ).toBe(true);
    expect(
      agentConversationBelongsToWorkspace({
        agentWorkspaceId: "wks_2",
        panelWorkspaceId: "wks_1",
      }),
    ).toBe(false);
  });
});

describe("embedded agent timeline visibility", () => {
  it("registers only an active verified planner and clears every lifecycle source", () => {
    const calls: Array<{ sourceId: string; agentIds: string[] }> = [];
    const bridge = {
      replaceVisibleAgentIds(sourceId: string, agentIds: string[]) {
        calls.push({ sourceId, agentIds });
      },
    };
    const firstSource = createEmbeddedAgentTimelineSourceId({
      serverId: "srv_1",
      workspaceId: "wks_1",
      tabId: "tab_planning",
      agentId: "planner_a",
      instanceId: "instance_a",
    });
    const secondSource = createEmbeddedAgentTimelineSourceId({
      serverId: "srv_2",
      workspaceId: "wks_2",
      tabId: "tab_planning",
      agentId: "planner_b",
      instanceId: "instance_b",
    });

    const cleanMounted = publishEmbeddedAgentTimelineVisibility({
      bridge,
      sourceId: firstSource,
      agentId: "planner_a",
      active: true,
      verified: true,
    });
    cleanMounted();
    const cleanHidden = publishEmbeddedAgentTimelineVisibility({
      bridge,
      sourceId: firstSource,
      agentId: "planner_a",
      active: false,
      verified: true,
    });
    cleanHidden();
    const cleanSwitched = publishEmbeddedAgentTimelineVisibility({
      bridge,
      sourceId: secondSource,
      agentId: "planner_b",
      active: true,
      verified: true,
    });
    cleanSwitched();

    expect(calls).toEqual([
      { sourceId: firstSource, agentIds: ["planner_a"] },
      { sourceId: firstSource, agentIds: [] },
      { sourceId: firstSource, agentIds: [] },
      { sourceId: firstSource, agentIds: [] },
      { sourceId: secondSource, agentIds: ["planner_b"] },
      { sourceId: secondSource, agentIds: [] },
    ]);
  });

  it("does not expose an unverified agent to the timeline bridge", () => {
    const calls: Array<{ sourceId: string; agentIds: string[] }> = [];
    const cleanup = publishEmbeddedAgentTimelineVisibility({
      bridge: {
        replaceVisibleAgentIds(sourceId, agentIds) {
          calls.push({ sourceId, agentIds });
        },
      },
      sourceId: "embedded-agent-conversation:srv:wks:tab:foreign",
      agentId: "foreign",
      active: true,
      verified: false,
    });

    cleanup();
    expect(calls).toEqual([
      { sourceId: "embedded-agent-conversation:srv:wks:tab:foreign", agentIds: [] },
      { sourceId: "embedded-agent-conversation:srv:wks:tab:foreign", agentIds: [] },
    ]);
  });

  it("reports local queued and in-flight sending state only for its verified agent", () => {
    expect(
      resolveEmbeddedAgentInputState({
        queuedMessageCount: 0,
        isSending: true,
        verified: true,
      }),
    ).toEqual({ queuedMessageCount: 0, isSending: true });
    expect(
      resolveEmbeddedAgentInputState({
        queuedMessageCount: 1,
        isSending: true,
        verified: false,
      }),
    ).toEqual({ queuedMessageCount: 0, isSending: false });
  });
});
