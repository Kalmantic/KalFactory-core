import type {
  SkillImportPreview,
  SkillImportSource,
  SkillLibrarySnapshot,
} from "@openkals/protocol/messages";

export type SkillImportKind = SkillImportSource["kind"];

export interface SkillImportFields {
  url: string;
  ref: string;
  subpath: string;
  path: string;
}

export type SkillImportStep = "source" | "fetching" | "preview" | "installing" | "installed";

export interface SkillImportState {
  step: SkillImportStep;
  kind: SkillImportKind;
  fields: SkillImportFields;
  preview: SkillImportPreview | null;
  /** Set once the user asks for a preview with an empty source; no request is made. */
  missingSource: boolean;
  error: string | null;
  canPreview: boolean;
}

export interface SkillImportTransport {
  previewImport(source: SkillImportSource): Promise<SkillImportPreview>;
  install(importId: string): Promise<SkillLibrarySnapshot>;
  discard(importId: string): Promise<void>;
}

/** Daemon errors reach the app as `Request failed: <message>`; show the message alone. */
export function skillErrorMessage(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  return error.message.replace(/^Request failed:\s*/, "").trim() || null;
}

function sourceFor(kind: SkillImportKind, fields: SkillImportFields): SkillImportSource | null {
  if (kind === "git") {
    const url = fields.url.trim();
    if (!url) return null;
    return {
      kind,
      url,
      ...(fields.ref.trim() ? { ref: fields.ref.trim() } : {}),
      ...(fields.subpath.trim() ? { subpath: fields.subpath.trim() } : {}),
    };
  }
  if (kind === "url") {
    const url = fields.url.trim();
    return url ? { kind, url } : null;
  }
  const folder = fields.path.trim();
  return folder ? { kind, path: folder } : null;
}

export interface OpenSkillImportFormInput {
  transport: SkillImportTransport;
  kind: SkillImportKind;
  /** An update starts on its preview; the source is the installed skill's. */
  preview?: SkillImportPreview | null;
  onInstalled?: (snapshot: SkillLibrarySnapshot, preview: SkillImportPreview) => void;
}

/** One Add-skill sheet: source → preview → install. Closing discards an uninstalled preview. */
export function openSkillImportForm(input: OpenSkillImportFormInput) {
  let closed = false;
  let ticket = 0;
  let state: SkillImportState = derive({
    step: input.preview ? "preview" : "source",
    kind: input.kind,
    fields: { url: "", ref: "", subpath: "", path: "" },
    preview: input.preview ?? null,
    missingSource: false,
    error: null,
    canPreview: false,
  });
  const listeners = new Set<() => void>();

  function derive(next: SkillImportState): SkillImportState {
    return { ...next, canPreview: sourceFor(next.kind, next.fields) !== null };
  }

  function publish(patch: Partial<SkillImportState>) {
    if (closed) return;
    state = derive({ ...state, ...patch });
    for (const listener of listeners) listener();
  }

  function discardPreview() {
    const preview = state.preview;
    if (preview && state.step !== "installed") {
      void input.transport.discard(preview.importId).catch(() => undefined);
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
    setKind(kind: SkillImportKind) {
      if (state.step !== "source") return;
      publish({ kind, error: null, missingSource: false });
    },
    setField(field: keyof SkillImportFields, value: string) {
      if (state.step !== "source") return;
      publish({ fields: { ...state.fields, [field]: value }, error: null, missingSource: false });
    },
    async requestPreview() {
      if (state.step !== "source") return;
      const source = sourceFor(state.kind, state.fields);
      if (!source) {
        publish({ missingSource: true });
        return;
      }
      const current = ++ticket;
      publish({ step: "fetching", error: null });
      try {
        const preview = await input.transport.previewImport(source);
        if (closed || current !== ticket) {
          void input.transport.discard(preview.importId).catch(() => undefined);
          return;
        }
        publish({ step: "preview", preview });
      } catch (error) {
        if (closed || current !== ticket) return;
        publish({ step: "source", error: skillErrorMessage(error) ?? "" });
      }
    },
    back() {
      if (state.step !== "preview") return;
      discardPreview();
      ticket++;
      publish({ step: "source", preview: null, error: null });
    },
    async install() {
      const preview = state.preview;
      if (state.step !== "preview" || !preview) return;
      const current = ++ticket;
      publish({ step: "installing", error: null });
      try {
        const snapshot = await input.transport.install(preview.importId);
        if (closed || current !== ticket) return;
        publish({ step: "installed" });
        input.onInstalled?.(snapshot, preview);
      } catch (error) {
        if (closed || current !== ticket) return;
        publish({ step: "preview", error: skillErrorMessage(error) ?? "" });
      }
    },
    close() {
      if (closed) return;
      if (state.step === "preview") discardPreview();
      closed = true;
      ticket++;
      listeners.clear();
    },
  };
}

export type SkillImportForm = ReturnType<typeof openSkillImportForm>;
