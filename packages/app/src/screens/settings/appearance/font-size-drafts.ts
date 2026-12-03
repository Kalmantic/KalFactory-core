import {
  MAX_CODE_FONT_SIZE,
  MAX_UI_BASE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_BASE_FONT_SIZE,
  parseClampedFontSize,
} from "@/hooks/use-settings/storage";

export interface AppearanceFontSizes {
  uiBaseFontSize: number;
  codeFontSize: number;
}

export type FontSizeField = keyof AppearanceFontSizes;
type FontSizeDrafts = { [K in FontSizeField]: string };

export interface FontSizeSaveAttempt {
  field: FontSizeField;
  value: number;
  revision: number;
  id: number;
}

const fields: readonly FontSizeField[] = ["uiBaseFontSize", "codeFontSize"];
const bounds: Record<FontSizeField, { min: number; max: number }> = {
  uiBaseFontSize: { min: MIN_UI_BASE_FONT_SIZE, max: MAX_UI_BASE_FONT_SIZE },
  codeFontSize: { min: MIN_CODE_FONT_SIZE, max: MAX_CODE_FONT_SIZE },
};

// Each field has its own edit revision. The committed baseline advances only
// after durable storage succeeds; a rejected old attempt cannot erase a later edit.
export function createFontSizeDrafts(initial: AppearanceFontSizes) {
  const committed = { ...initial };
  const drafts: FontSizeDrafts = {
    uiBaseFontSize: String(initial.uiBaseFontSize),
    codeFontSize: String(initial.codeFontSize),
  };
  const revision: Record<FontSizeField, number> = { uiBaseFontSize: 0, codeFontSize: 0 };
  const lastStartedRevision: Record<FontSizeField, number> = {
    uiBaseFontSize: -1,
    codeFontSize: -1,
  };
  const lastSuccessfulId: Record<FontSizeField, number> = {
    uiBaseFontSize: 0,
    codeFontSize: 0,
  };
  const pending: Record<FontSizeField, FontSizeSaveAttempt | null> = {
    uiBaseFontSize: null,
    codeFontSize: null,
  };
  const failed: Record<FontSizeField, FontSizeSaveAttempt | null> = {
    uiBaseFontSize: null,
    codeFontSize: null,
  };
  let nextId = 0;

  const begin = (requested: readonly FontSizeField[]) => {
    const updates: Partial<AppearanceFontSizes> = {};
    const attempts: FontSizeSaveAttempt[] = [];
    for (const field of requested) {
      if (revision[field] === lastStartedRevision[field]) continue;
      const next = parseClampedFontSize(drafts[field], bounds[field]) ?? committed[field];
      drafts[field] = String(next);
      if (next === committed[field] && pending[field] === null) continue;
      const attempt = { field, value: next, revision: revision[field], id: ++nextId };
      pending[field] = attempt;
      failed[field] = null;
      lastStartedRevision[field] = revision[field];
      updates[field] = next;
      attempts.push(attempt);
    }
    return { updates, attempts, drafts: { ...drafts } };
  };

  return {
    getDrafts: (): FontSizeDrafts => ({ ...drafts }),
    getCommitted: (): AppearanceFontSizes => ({ ...committed }),
    edit(field: FontSizeField, value: string): string {
      const sanitized = value.replace(/[^\d]/g, "");
      if (sanitized !== drafts[field]) {
        drafts[field] = sanitized;
        revision[field]++;
        failed[field] = null;
      }
      return sanitized;
    },
    reconcile(next: AppearanceFontSizes): FontSizeDrafts {
      for (const field of fields) {
        if (next[field] !== committed[field]) {
          const retiredFailure = failed[field] !== null;
          if (retiredFailure) {
            failed[field] = null;
            revision[field]++;
          }
          committed[field] = next[field];
          if (
            retiredFailure ||
            (revision[field] === lastStartedRevision[field] && pending[field] === null)
          ) {
            drafts[field] = String(next[field]);
          } else if (revision[field] === 0) {
            drafts[field] = String(next[field]);
          }
        }
      }
      return { ...drafts };
    },
    begin,
    isFailureCurrent(attempt: FontSizeSaveAttempt): boolean {
      return (
        failed[attempt.field]?.id === attempt.id && revision[attempt.field] === attempt.revision
      );
    },
    succeed(attempt: FontSizeSaveAttempt): void {
      const { field } = attempt;
      if (attempt.id > lastSuccessfulId[field]) {
        committed[field] = attempt.value;
        lastSuccessfulId[field] = attempt.id;
      }
      if (pending[field]?.id === attempt.id) pending[field] = null;
    },
    fail(attempt: FontSizeSaveAttempt): {
      field: FontSizeField;
      attempted: number;
      saved: string;
    } | null {
      const { field } = attempt;
      if (pending[field]?.id !== attempt.id || revision[field] !== attempt.revision) return null;
      pending[field] = null;
      failed[field] = attempt;
      const saved = String(committed[field]);
      drafts[field] = saved;
      return { field, attempted: attempt.value, saved };
    },
    retry(attempt: FontSizeSaveAttempt) {
      const { field } = attempt;
      if (failed[field]?.id !== attempt.id || revision[field] !== attempt.revision) {
        return { updates: {}, attempts: [], drafts: { ...drafts } };
      }
      drafts[field] = String(attempt.value);
      revision[field]++;
      failed[field] = null;
      return begin([field]);
    },
    dismiss(attempt: FontSizeSaveAttempt): void {
      if (failed[attempt.field]?.id === attempt.id) failed[attempt.field] = null;
    },
  };
}
