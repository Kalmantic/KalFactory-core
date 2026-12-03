import { z } from "zod";

export const STATION_ROLES = [
  "pm",
  "discovery",
  "research",
  "design",
  "approach",
  "approachReview",
  "architecture",
  "architectureReview",
  "implementation",
  "integration",
  "checking",
  "documentation",
  "handoff",
] as const;
export const ROLE_ICONS = [
  "ClipboardCheck",
  "PenTool",
  "Route",
  "Search",
  "Blocks",
  "Code",
  "GitMerge",
  "ShieldCheck",
  "PackageCheck",
  "Accessibility",
  "Database",
  "Bot",
] as const;
export const ROLE_GROUPS = ["Control", "Shape", "Build", "Verify", "Other"] as const;
export type StationRole = (typeof STATION_ROLES)[number];
const profileSchema = z.object({
  id: z.union([z.enum(STATION_ROLES), z.string().regex(/^custom_[a-f0-9]{24}$/)]),
  name: z.string().min(1).max(80),
  role: z.enum(STATION_ROLES),
  icon: z.enum(ROLE_ICONS),
  group: z.enum(ROLE_GROUPS),
  tags: z.array(z.string().min(1).max(30)).max(6),
  inspiration: z.string().max(120),
  prompt: z.string().min(1).max(600),
  builtin: z.boolean(),
});
const configSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  profiles: z.array(profileSchema).min(13).max(40),
  activeByRole: z
    .array(z.object({ role: z.enum(STATION_ROLES), profileId: z.string() }))
    .length(13),
});
export type RoleProfile = z.infer<typeof profileSchema>;
export type RolePromptsConfig = z.infer<typeof configSchema>;
export type RoleDraft = Omit<RoleProfile, "id" | "builtin" | "tags"> & {
  id: string | null;
  tags: string;
  activate: boolean;
};
export type RolePromptsError = "load" | "save" | "reset" | "stale" | "validation";
export interface RolePromptsState {
  status: "loading" | "loaded" | "unavailable";
  config: RolePromptsConfig | null;
  draft: RoleDraft | null;
  editorVersion: number;
  groupFilter: string;
  tagFilter: string;
  pending: boolean;
  error: RolePromptsError | null;
  detail: string | null;
  saved: boolean;
}
export interface RolePromptsTransport {
  invoke(method: string, input: unknown): Promise<unknown>;
}
const copyConfig = (value: unknown): RolePromptsConfig => configSchema.parse(value);
export function filteredRoleProfiles(state: RolePromptsState): RoleProfile[] {
  return (state.config?.profiles ?? []).filter(
    (profile) =>
      (!state.groupFilter || profile.group === state.groupFilter) &&
      (!state.tagFilter || profile.tags.includes(state.tagFilter)),
  );
}
function draftFor(config: RolePromptsConfig, profile: RoleProfile): RoleDraft {
  return {
    ...profile,
    tags: profile.tags.join(", "),
    activate: config.activeByRole.some(
      (entry) => entry.role === profile.role && entry.profileId === profile.id,
    ),
  };
}

function parseTags(value: string): string[] {
  const tags = new Map<string, string>();
  for (const raw of value.split(",")) {
    const tag = raw.trim();
    if (tag && !tags.has(tag.toLocaleLowerCase())) tags.set(tag.toLocaleLowerCase(), tag);
  }
  return [...tags.values()];
}

const STATION_ICONS: Record<StationRole, RoleDraft["icon"]> = {
  pm: "ClipboardCheck",
  discovery: "Search",
  research: "Search",
  design: "PenTool",
  approach: "Route",
  approachReview: "ShieldCheck",
  architecture: "Blocks",
  architectureReview: "ShieldCheck",
  implementation: "Code",
  integration: "GitMerge",
  checking: "ShieldCheck",
  documentation: "ClipboardCheck",
  handoff: "PackageCheck",
};
/** Local allowlisted suggestion; no image service, provider, or user text leaves the host UI. */
export function suggestRoleIcon(
  draft: Pick<RoleDraft, "role" | "name" | "tags">,
): RoleDraft["icon"] {
  const text = `${draft.name} ${draft.tags}`.toLocaleLowerCase();
  if (/accessibility|a11y|無障害|无障碍|접근성|アクセシビリティ/.test(text)) return "Accessibility";
  if (/database|\bdata\b|sql|データ|데이터|数据|بيانات/.test(text)) return "Database";
  return STATION_ICONS[draft.role];
}

// The host lifetime owns this instance. Retire it before accepting another host's replies.
export function openRolePromptsModel(transport: RolePromptsTransport) {
  let closed = false;
  let request = 0;
  let state: RolePromptsState = {
    status: "loading",
    config: null,
    draft: null,
    editorVersion: 0,
    groupFilter: "",
    tagFilter: "",
    pending: false,
    error: null,
    detail: null,
    saved: false,
  };
  const listeners = new Set<() => void>();
  function publish(patch: Partial<RolePromptsState>) {
    if (closed) return;
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  }
  function fail(error: unknown, kind: RolePromptsError) {
    const detail = error instanceof Error ? error.message : null;
    const stale = kind !== "load" && detail?.includes("Role prompts changed elsewhere");
    publish({ pending: false, error: stale ? "stale" : kind, detail });
  }
  function select(id: string) {
    if (state.pending || !state.config) return;
    const profile = state.config.profiles.find((entry) => entry.id === id);
    if (profile)
      publish({
        draft: draftFor(state.config, profile),
        editorVersion: state.editorVersion + 1,
        error: null,
        detail: null,
        saved: false,
      });
  }
  async function load() {
    if (state.pending || closed) return;
    const ticket = ++request;
    publish({ status: state.config ? "loaded" : "loading", error: null, detail: null });
    try {
      const config = copyConfig(await transport.invoke("factory.role-prompts.get", {}));
      if (closed || ticket !== request) return;
      // Explicit reload never silently overwrites a draft.
      publish({ status: "loaded", config });
      if (!state.draft && config.profiles[0]) select(config.profiles[0].id);
    } catch (error) {
      if (closed || ticket !== request) return;
      publish({ status: state.config ? "loaded" : "unavailable" });
      fail(error, "load");
    }
  }
  function add() {
    if (state.pending || !state.config) return;
    publish({
      draft: {
        id: null,
        name: "",
        role: "implementation",
        icon: "Bot",
        group: "Build",
        tags: "",
        inspiration: "",
        prompt: "",
        activate: false,
      },
      editorVersion: state.editorVersion + 1,
      error: null,
      detail: null,
      saved: false,
    });
  }
  function edit<K extends keyof RoleDraft>(field: K, value: RoleDraft[K]) {
    if (state.pending || !state.draft) return;
    const builtin = state.config?.profiles.find(
      (profile) => profile.id === state.draft?.id,
    )?.builtin;
    if (builtin && (field === "name" || field === "role")) return;
    publish({ draft: { ...state.draft, [field]: value }, error: null, detail: null, saved: false });
  }
  function cancel() {
    if (state.pending || !state.config) return;
    const id = state.draft?.id ?? state.config.profiles[0]?.id;
    if (id) select(id);
  }
  async function mutate(reset: boolean) {
    if (state.pending || !state.config || !state.draft || closed) return;
    const draft = state.draft;
    const tags = parseTags(draft.tags);
    const profile = {
      ...draft,
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),
      inspiration: draft.inspiration.trim(),
      tags,
    };
    const valid = profileSchema.omit({ id: true, builtin: true }).safeParse(profile);
    const duplicate = state.config.profiles.some(
      (entry) =>
        entry.id !== draft.id &&
        entry.name.toLocaleLowerCase() === profile.name.toLocaleLowerCase(),
    );
    if (!reset && (!valid.success || duplicate)) {
      publish({ error: "validation", detail: null });
      return;
    }
    if (reset && !state.config.profiles.find((entry) => entry.id === draft.id)?.builtin) return;
    const ticket = ++request;
    publish({ pending: true, error: null, detail: null, saved: false });
    try {
      const config = copyConfig(
        await transport.invoke(
          reset ? "factory.role-prompts.reset" : "factory.role-prompts.save",
          reset
            ? { expectedRevision: state.config.revision, profileId: draft.id }
            : {
                expectedRevision: state.config.revision,
                profile: { id: draft.id, ...valid.data },
                activate: draft.activate,
              },
        ),
      );
      if (closed || ticket !== request) return;
      const selected = config.profiles.find((entry) =>
        draft.id ? entry.id === draft.id : entry.name === profile.name,
      );
      publish({
        config,
        pending: false,
        status: "loaded",
        draft: selected ? draftFor(config, selected) : null,
        editorVersion: state.editorVersion + 1,
        saved: true,
      });
    } catch (error) {
      if (closed || ticket !== request) return;
      fail(error, reset ? "reset" : "save");
    }
  }
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    select,
    add,
    edit,
    suggestIcon: () => {
      if (state.draft) edit("icon", suggestRoleIcon(state.draft));
    },
    cancel,
    save: () => mutate(false),
    reset: () => mutate(true),
    filter: (groupFilter: string, tagFilter: string) => {
      if (!state.pending) publish({ groupFilter, tagFilter });
    },
    close: () => {
      closed = true;
      request++;
      listeners.clear();
    },
  };
}
export type RolePromptsModel = ReturnType<typeof openRolePromptsModel>;
