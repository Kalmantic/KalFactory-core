import { describe, expect, it } from "vitest";
import { ownsPluginAttachmentPicker, type PluginAttachmentOwner } from "./ownership";

describe("plugin attachment picker ownership", () => {
  const owner: PluginAttachmentOwner = {
    serverId: "host-a",
    client: {},
    pluginId: "linear",
    queryClient: {},
    sourceKey: "linear/issues",
  };

  it("keeps the same live host connection and installation admitted across renders", () => {
    expect(ownsPluginAttachmentPicker(owner, { ...owner })).toBe(true);
  });

  it("synchronously rejects host switches, reconnects, reloads and changed sources", () => {
    for (const changed of [
      { ...owner, serverId: "host-b" },
      { ...owner, client: {} },
      { ...owner, queryClient: {} },
      { ...owner, pluginId: "other" },
      { ...owner, sourceKey: "linear/projects" },
    ])
      expect(ownsPluginAttachmentPicker(owner, changed)).toBe(false);
  });

  it("revokes a missing, disconnected or closed picker before search or late selection", () => {
    expect(ownsPluginAttachmentPicker(owner, null)).toBe(false);
    expect(ownsPluginAttachmentPicker(null, owner)).toBe(false);
    expect(ownsPluginAttachmentPicker(owner, { ...owner, client: null })).toBe(false);
    expect(ownsPluginAttachmentPicker({ ...owner, client: null }, owner)).toBe(false);
  });
});
