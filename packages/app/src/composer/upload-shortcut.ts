/** Handle a shortcut already matched to a composer root. */
export function handleComposerUploadShortcut(input: {
  isActiveComposer: boolean;
  isEditorFocused: boolean;
  canPickFile: boolean;
  pickFile: () => void;
}): boolean {
  if (!input.isActiveComposer) return false;
  if (input.isEditorFocused && input.canPickFile) input.pickFile();
  return true;
}
