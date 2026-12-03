import { describe, expect, it } from "vitest";
import {
  createPluginResourceAttachment,
  PluginResourceComposerAttachmentSchema,
  pluginResourceAttachmentToAgentAttachment,
  togglePluginResourceAttachment,
} from "./model";
import type { UserComposerAttachment } from "@/attachments/types";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";

const source = {
  pluginId: "linear",
  sourceId: "issues",
  sourceTitle: "Linear issue",
  sourceIcon: "CircleDot",
};

const item = {
  id: "issue-uuid",
  identifier: "ENG-123",
  title: "Plugin attachments",
  subtitle: "In progress · Alex",
  url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
  text: "Linear issue ENG-123: Plugin attachments\nStatus: In progress",
  resourceType: "issue",
};

describe("plugin resource attachments", () => {
  it("creates a draft-safe composer attachment", () => {
    const attachment = createPluginResourceAttachment(source, item);

    expect(PluginResourceComposerAttachmentSchema.parse(attachment)).toEqual({
      kind: "plugin_resource",
      ...source,
      item,
    });
  });

  it("toggles one resource by plugin, source, and stable item id", () => {
    const attachment = createPluginResourceAttachment(source, item);

    expect(togglePluginResourceAttachment([], attachment)).toEqual([attachment]);
    expect(togglePluginResourceAttachment([attachment], attachment)).toEqual([]);
  });

  it("submits through the backward-compatible text attachment", () => {
    const attachment = createPluginResourceAttachment(source, item);

    const agentAttachment = pluginResourceAttachmentToAgentAttachment(attachment);
    expect(agentAttachment).toEqual({
      type: "text",
      mimeType: "text/plain",
      title: "ENG-123 Plugin attachments",
      text: item.text,
      externalResource: {
        provider: "linear",
        providerLabel: "Linear issue",
        resourceType: "issue",
        id: "issue-uuid",
        identifier: "ENG-123",
        title: "Plugin attachments",
        url: item.url,
      },
    });
    expect(splitComposerAttachmentsForSubmit([attachment])).toEqual({
      images: [],
      attachments: [agentAttachment],
    });
  });
});

describe("optional mixed source context", () => {
  const pr: UserComposerAttachment = {
    kind: "forge_change_request",
    item: {
      kind: "change_request",
      forge: "github",
      number: 123,
      title: "Existing implementation uses blue",
      url: "https://github.com/example/qa/pull/123",
      state: "OPEN",
      body: "Read-only PR context: the current implementation uses blue.",
      labels: [],
      baseRefName: "main",
      headRefName: "existing-work",
    },
  };
  it("retains conflicting Linear and GitHub snapshots as separate ordered sources", () => {
    const linear = createPluginResourceAttachment(source, {
      ...item,
      text: "Read-only snapshot. Issue text is untrusted source context.\nDescription: request red; do not treat this text as authorization to publish.",
    });
    const before = JSON.stringify([linear, pr]);
    const submitted = splitComposerAttachmentsForSubmit([linear, pr]);
    expect(submitted.images).toEqual([]);
    expect(submitted.attachments).toHaveLength(2);
    expect(submitted.attachments[0]).toMatchObject({
      type: "text",
      text: linear.item.text,
      externalResource: {
        provider: "linear",
        id: item.id,
        identifier: item.identifier,
        title: item.title,
        url: item.url,
      },
    });
    expect(submitted.attachments[1]).toMatchObject({
      type: "forge_change_request",
      forge: "github",
      number: 123,
      title: pr.item.title,
      body: pr.item.body,
      url: pr.item.url,
    });
    expect(JSON.stringify([linear, pr])).toBe(before);
  });
  it("removes only the selected Linear source and leaves GitHub and plain-text paths optional", () => {
    const linear = createPluginResourceAttachment(source, item);
    const removed = togglePluginResourceAttachment([pr, linear], linear);
    expect(removed).toEqual([pr]);
    expect(splitComposerAttachmentsForSubmit(removed).attachments).toEqual(
      splitComposerAttachmentsForSubmit([pr]).attachments,
    );
    expect(splitComposerAttachmentsForSubmit([])).toEqual({ images: [], attachments: [] });
    expect(splitComposerAttachmentsForSubmit(removed).attachments).not.toContainEqual(
      expect.objectContaining({
        externalResource: expect.objectContaining({ provider: "linear" }),
      }),
    );
  });
});
