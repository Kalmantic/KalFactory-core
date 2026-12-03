import { hasDraftContent } from "@/composer/draft/input-draft-core";
import type { useDraftStore } from "@/stores/draft-store";

type FactoryDraftStore = Pick<
  ReturnType<typeof useDraftStore.getState>,
  "getDraftInput" | "saveDraftInput" | "clearDraftInput"
>;

/** Save the replacement recipient's draft before retiring the no-agent draft. */
export function handoffFactoryDraft(input: {
  store: FactoryDraftStore;
  sourceKey: string;
  targetKey: string;
}): boolean {
  const { store, sourceKey, targetKey } = input;
  if (sourceKey === targetKey) return false;
  const source = store.getDraftInput(sourceKey);
  if (!source || !hasDraftContent(source)) return false;
  const target = store.getDraftInput(targetKey);
  if (target && hasDraftContent(target)) return false;
  store.saveDraftInput({ draftKey: targetKey, draft: source });
  store.clearDraftInput({ draftKey: sourceKey, lifecycle: "abandoned" });
  return true;
}
