import { describe, expect, it, vi } from "vitest";
import {
  filteredRoleProfiles,
  openRolePromptsModel,
  STATION_ROLES,
  suggestRoleIcon,
  type RolePromptsConfig,
} from "./role-prompts-model";

function config(revision = 1): RolePromptsConfig {
  return {
    schemaVersion: 1,
    revision,
    profiles: STATION_ROLES.map((role) => ({
      id: role,
      name: role,
      role,
      icon: "Bot",
      group: role === "pm" ? "Control" : "Build",
      tags: role === "design" ? ["UX"] : ["Engineering"],
      inspiration: "",
      prompt: `Guidance for ${role}`,
      builtin: true,
    })),
    activeByRole: STATION_ROLES.map((role) => ({ role, profileId: role })),
  };
}
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

describe("role prompt settings model", () => {
  it("suggests a deterministic safe icon from role, name and tags without any RPC", async () => {
    expect(suggestRoleIcon({ role: "design", name: "Designer", tags: "UX" })).toBe("PenTool");
    expect(suggestRoleIcon({ role: "checking", name: "Accessibility review", tags: "UX" })).toBe(
      "Accessibility",
    );
    expect(suggestRoleIcon({ role: "implementation", name: "SQL migration", tags: "Data" })).toBe(
      "Database",
    );
    const invoke = vi.fn().mockResolvedValue(config());
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.add();
    model.edit("name", "A11y review");
    model.suggestIcon();
    expect(model.getState().draft?.icon).toBe("Accessibility");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("loads host defaults and keeps builtin station type and name immutable", async () => {
    const invoke = vi.fn().mockResolvedValue(config());
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.select("design");
    model.edit("role", "checking");
    model.edit("name", "Changed");
    expect(model.getState().draft).toMatchObject({
      id: "design",
      name: "design",
      role: "design",
      activate: true,
    });
    expect(invoke).toHaveBeenCalledWith("factory.role-prompts.get", {});
  });
  it("publishes a saved configuration only after durable save succeeds", async () => {
    const saved = config(2);
    saved.profiles[0].prompt = "Concise review first";
    const write = deferred<RolePromptsConfig>();
    const invoke = vi.fn().mockResolvedValueOnce(config()).mockReturnValueOnce(write.promise);
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.edit("prompt", "Concise review first");
    const result = model.save();
    expect(model.getState().pending).toBe(true);
    expect(model.getState().config?.revision).toBe(1);
    model.edit("prompt", "Ignored while saving");
    await model.save();
    expect(invoke).toHaveBeenCalledTimes(2);
    write.resolve(saved);
    await result;
    expect(model.getState()).toMatchObject({
      pending: false,
      saved: true,
      config: { revision: 2 },
      draft: { prompt: "Concise review first" },
    });
    expect(invoke.mock.calls[1][1]).toMatchObject({
      expectedRevision: 1,
      profile: { id: "pm", prompt: "Concise review first" },
      activate: true,
    });
  });
  it("retains failed draft, then explicit reload refreshes revision without erasing it", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(config())
      .mockRejectedValueOnce(
        new Error("Role prompts changed elsewhere. Reload the settings and try again."),
      )
      .mockResolvedValueOnce(config(3))
      .mockResolvedValueOnce(config(4));
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.edit("prompt", "User draft");
    await model.save();
    expect(model.getState()).toMatchObject({
      error: "stale",
      pending: false,
      draft: { prompt: "User draft" },
      config: { revision: 1 },
    });
    await model.load();
    expect(model.getState()).toMatchObject({
      config: { revision: 3 },
      draft: { prompt: "User draft" },
    });
    await model.save();
    expect(invoke.mock.calls[3][1]).toMatchObject({
      expectedRevision: 3,
      profile: { prompt: "User draft" },
    });
  });
  it("leaves saved data intact on generic failures and Cancel discards only editor changes", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(config())
      .mockRejectedValueOnce(new Error("Disk full"));
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.edit("prompt", "Unsaved");
    await model.save();
    expect(model.getState()).toMatchObject({
      error: "save",
      detail: "Disk full",
      draft: { prompt: "Unsaved" },
    });
    expect(model.getState().config?.profiles[0].prompt).toBe("Guidance for pm");
    model.cancel();
    expect(model.getState()).toMatchObject({ error: null, draft: { prompt: "Guidance for pm" } });
  });
  it("requires explicit custom-role activation and supported type, icon, group and bounded fields", async () => {
    const invoke = vi.fn().mockResolvedValue(config());
    const model = openRolePromptsModel({ invoke });
    await model.load();
    model.add();
    expect(model.getState().draft).toMatchObject({
      id: null,
      activate: false,
      role: "implementation",
    });
    await model.save();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(model.getState().error).toBe("validation");
    model.edit("name", "PM");
    model.edit("prompt", "Small checks");
    await model.save();
    expect(model.getState().error).toBe("validation");
    model.edit("name", "Accessibility review");
    model.edit("role", "checking");
    model.edit("icon", "Accessibility");
    model.edit("group", "Verify");
    model.edit("tags", "UX, Quality");
    await model.save();
    expect(invoke.mock.calls[1][1]).toMatchObject({
      profile: {
        id: null,
        name: "Accessibility review",
        role: "checking",
        icon: "Accessibility",
        group: "Verify",
        tags: ["UX", "Quality"],
      },
      activate: false,
    });
  });
  it("filters by the intersection of group and tags without mutating profiles", async () => {
    const model = openRolePromptsModel({ invoke: vi.fn().mockResolvedValue(config()) });
    await model.load();
    model.filter("Build", "UX");
    expect(filteredRoleProfiles(model.getState()).map((p) => p.id)).toEqual(["design"]);
    model.filter("Control", "UX");
    expect(filteredRoleProfiles(model.getState())).toEqual([]);
    expect(model.getState().config?.profiles).toHaveLength(13);
    model.filter("", "");
    expect(filteredRoleProfiles(model.getState())).toHaveLength(13);
  });
  it("rejects malformed incoming defaults and ignores a retired host's late response", async () => {
    const pending = deferred<unknown>();
    const model = openRolePromptsModel({ invoke: () => pending.promise });
    const load = model.load();
    model.close();
    pending.resolve(config());
    await load;
    expect(model.getState().config).toBeNull();
    const invalid = openRolePromptsModel({ invoke: async () => ({ schemaVersion: 2 }) });
    await invalid.load();
    expect(invalid.getState()).toMatchObject({
      status: "unavailable",
      error: "load",
      config: null,
    });
  });
  it("ignores retired host's save, reset only accepts builtin roles and carries revision", async () => {
    const pending = deferred<unknown>();
    const invoke = vi.fn().mockResolvedValueOnce(config()).mockReturnValueOnce(pending.promise);
    const model = openRolePromptsModel({ invoke });
    await model.load();
    const save = model.save();
    model.close();
    pending.resolve(config(2));
    await save;
    expect(model.getState().config?.revision).toBe(1);
    const resetInvoke = vi.fn().mockResolvedValue(config());
    const resetModel = openRolePromptsModel({ invoke: resetInvoke });
    await resetModel.load();
    await resetModel.reset();
    expect(resetInvoke).toHaveBeenLastCalledWith("factory.role-prompts.reset", {
      expectedRevision: 1,
      profileId: "pm",
    });
    resetModel.add();
    await resetModel.reset();
    expect(resetInvoke).toHaveBeenCalledTimes(2);
  });
});
