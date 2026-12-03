import { z } from "zod";

export const RUN_PROMPT_KINDS = ["brief", "verification", "handoff"] as const;
export type RunPromptKind = (typeof RUN_PROMPT_KINDS)[number];

const entrySchema = z.object({
  kind: z.enum(RUN_PROMPT_KINDS),
  text: z.string(),
  defaultText: z.string(),
  custom: z.boolean(),
  maxLength: z.number().int().positive(),
});
const viewSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  prompts: z.array(entrySchema),
});
export type RunPromptEntry = z.infer<typeof entrySchema>;
export type RunPromptsView = z.infer<typeof viewSchema>;

export type RunPromptsError = "load" | "save" | "reset" | "stale" | "empty" | "tooLong";

export interface RunPromptsState {
  status: "loading" | "loaded" | "unavailable";
  view: RunPromptsView | null;
  selected: RunPromptKind;
  draft: string;
  /** Bumped when the draft is replaced from outside the editor, to remount it. */
  editorVersion: number;
  showDefault: boolean;
  pending: boolean;
  error: RunPromptsError | null;
  detail: string | null;
  saved: boolean;
}

export interface RunPromptsTransport {
  invoke(method: string, input: unknown): Promise<unknown>;
}

export function selectedRunPrompt(state: RunPromptsState): RunPromptEntry | null {
  return state.view?.prompts.find((entry) => entry.kind === state.selected) ?? null;
}

export function runPromptDirty(state: RunPromptsState): boolean {
  const entry = selectedRunPrompt(state);
  return entry !== null && state.draft !== entry.text;
}

// The host lifetime owns this instance. Close it before accepting another host's replies.
export function openRunPromptsModel(transport: RunPromptsTransport) {
  let closed = false;
  let request = 0;
  let state: RunPromptsState = {
    status: "loading",
    view: null,
    selected: "brief",
    draft: "",
    editorVersion: 0,
    showDefault: false,
    pending: false,
    error: null,
    detail: null,
    saved: false,
  };
  const listeners = new Set<() => void>();
  function publish(patch: Partial<RunPromptsState>) {
    if (closed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  function textFor(view: RunPromptsView, kind: RunPromptKind): string {
    return view.prompts.find((entry) => entry.kind === kind)?.text ?? "";
  }
  function fail(error: unknown, kind: RunPromptsError) {
    const detail =
      error instanceof Error ? error.message.replace(/^Request failed:\s*/, "") || null : null;
    const stale = kind !== "load" && detail?.includes("changed elsewhere");
    publish({ pending: false, error: stale ? "stale" : kind, detail });
  }
  async function load() {
    if (state.pending || closed) return;
    const ticket = ++request;
    publish({ error: null, detail: null });
    try {
      const view = viewSchema.parse(await transport.invoke("factory.run-prompts.get", {}));
      if (closed || ticket !== request) return;
      publish({
        status: "loaded",
        view,
        draft: textFor(view, state.selected),
        editorVersion: state.editorVersion + 1,
        saved: false,
      });
    } catch (error) {
      if (closed || ticket !== request) return;
      publish({ status: state.view ? "loaded" : "unavailable" });
      fail(error, "load");
    }
  }
  async function mutate(kind: "save" | "reset") {
    const view = state.view;
    if (state.pending || !view || closed) return;
    const entry = selectedRunPrompt(state);
    if (!entry) return;
    const text = state.draft.trim();
    if (kind === "save" && !text) {
      publish({ error: "empty", detail: null });
      return;
    }
    if (kind === "save" && text.length > entry.maxLength) {
      publish({ error: "tooLong", detail: null });
      return;
    }
    const ticket = ++request;
    publish({ pending: true, error: null, detail: null, saved: false });
    try {
      const next = viewSchema.parse(
        await transport.invoke(
          kind === "save" ? "factory.run-prompts.save" : "factory.run-prompts.reset",
          kind === "save"
            ? { expectedRevision: view.revision, kind: entry.kind, text }
            : { expectedRevision: view.revision, kind: entry.kind },
        ),
      );
      if (closed || ticket !== request) return;
      publish({
        view: next,
        pending: false,
        draft: textFor(next, state.selected),
        editorVersion: state.editorVersion + 1,
        saved: true,
      });
    } catch (error) {
      if (closed || ticket !== request) return;
      fail(error, kind);
    }
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    select(kind: RunPromptKind) {
      if (state.pending || !state.view || kind === state.selected) return;
      publish({
        selected: kind,
        draft: textFor(state.view, kind),
        editorVersion: state.editorVersion + 1,
        showDefault: false,
        error: null,
        detail: null,
        saved: false,
      });
    },
    edit(draft: string) {
      if (state.pending) return;
      publish({ draft, error: null, detail: null, saved: false });
    },
    toggleDefault() {
      publish({ showDefault: !state.showDefault });
    },
    cancel() {
      if (state.pending || !state.view) return;
      publish({
        draft: textFor(state.view, state.selected),
        editorVersion: state.editorVersion + 1,
        error: null,
        detail: null,
        saved: false,
      });
    },
    save: () => mutate("save"),
    reset: () => mutate("reset"),
    close() {
      closed = true;
      request++;
      listeners.clear();
    },
  };
}
export type RunPromptsModel = ReturnType<typeof openRunPromptsModel>;
