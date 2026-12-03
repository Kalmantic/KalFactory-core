import { describe, expect, it } from "vitest";
import {
  RESOURCE_PREVIEW_LIMIT,
  resourcePreviewText,
  visibleResourcePreview,
  type ResourcePreviewOwner,
} from "./preview";
import type { PluginResourceComposerAttachment } from "./model";

const attachment: PluginResourceComposerAttachment = {
  kind: "plugin_resource",
  pluginId: "linear",
  sourceId: "issues",
  sourceTitle: "Linear issue",
  sourceIcon: "CircleDot",
  item: {
    id: "one",
    identifier: "QA-1",
    title: "Review",
    url: "https://linear.app/qa/issue/QA-1",
    resourceType: "issue",
    text: "<script>do not execute</script>\nDescription",
  },
};
const owner: ResourcePreviewOwner = {
  serverId: "host",
  client: {},
  agentId: "draft",
  workspaceId: "workspace",
  cwd: "/owned",
};

describe("selected resource preview", () => {
  it("shows the selected immutable snapshot only under its captured owner", () => {
    const preview = { owner, attachment };
    expect(visibleResourcePreview(preview, owner, [attachment])).toBe(attachment);
    for (const changed of [
      { serverId: "other" },
      { client: {} },
      { client: null },
      { agentId: "other" },
      { workspaceId: "other" },
      { cwd: "/other" },
    ]) {
      expect(visibleResourcePreview(preview, { ...owner, ...changed }, [attachment])).toBeNull();
    }
    expect(visibleResourcePreview(preview, owner, [])).toBeNull();
    expect(
      visibleResourcePreview(preview, owner, [
        { ...attachment, item: { ...attachment.item, text: "changed" } },
      ]),
    ).toBeNull();
  });
  it("bounds presentation without changing the attached source or interpreting markup", () => {
    expect(resourcePreviewText(attachment.item.text)).toEqual({
      text: attachment.item.text,
      truncated: false,
    });
    const original = "x".repeat(RESOURCE_PREVIEW_LIMIT + 1);
    expect(resourcePreviewText(original)).toEqual({
      text: "x".repeat(RESOURCE_PREVIEW_LIMIT),
      truncated: true,
    });
    expect(original).toHaveLength(RESOURCE_PREVIEW_LIMIT + 1);
    expect(resourcePreviewText("")).toEqual({ text: "", truncated: false });
    expect(resourcePreviewText("x".repeat(RESOURCE_PREVIEW_LIMIT)).truncated).toBe(false);
  });
});
