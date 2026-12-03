import { buildWorkingDirectorySuggestions } from "@/utils/working-directory-suggestions";

export interface BuildProjectPickerOptionsInput {
  recommendedPaths: string[];
  serverPaths: string[];
  query: string;
}

export interface ProjectPickerPathOption {
  kind: "path";
  path: string;
}

export interface ProjectPickerSuggestionOption {
  kind: "suggestion";
  path: string;
}

export type ProjectPickerOption = ProjectPickerPathOption | ProjectPickerSuggestionOption;

// Matches the daemon's filesystem semantics, not the client's: POSIX absolute,
// tilde, Windows drive letter (C:\ or C:/), or UNC (\\server\share).
export function isOpenableProjectPath(query: string): boolean {
  const trimmedQuery = query.trim();
  return (
    trimmedQuery.startsWith("/") ||
    trimmedQuery.startsWith("~") ||
    trimmedQuery.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/.test(trimmedQuery)
  );
}

export function normalizeTypedProjectPath(query: string): string {
  let value = query.replace(/^\uFEFF/u, "").trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1).trim();
  }
  const fromFileUrl = pathFromFileUrl(value);
  if (fromFileUrl) value = fromFileUrl;
  if (value.length > 1) value = value.replace(/[/\\]+$/u, "");
  return value;
}

export function resolveTypedProjectPath(query: string): string | null {
  const normalized = normalizeTypedProjectPath(query);
  if (!normalized) return null;
  if (isOpenableProjectPath(normalized)) return normalized;
  if (isSingleFolderName(normalized)) return `~/${normalized}`;
  return null;
}

export function buildProjectPickerOptions(
  input: BuildProjectPickerOptionsInput,
): ProjectPickerOption[] {
  const suggestedPaths = buildWorkingDirectorySuggestions(input);
  const suggestions = suggestedPaths.map<ProjectPickerSuggestionOption>((path) => ({
    kind: "suggestion",
    path,
  }));
  const resolvedQuery = resolveTypedProjectPath(input.query);

  if (!resolvedQuery || suggestedPaths.includes(resolvedQuery)) {
    return suggestions;
  }

  return [{ kind: "path", path: resolvedQuery }, ...suggestions];
}

function pathFromFileUrl(value: string): string | null {
  if (!value.startsWith("file:")) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "file:") return null;
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:[\\/]/u.test(pathname)) pathname = pathname.slice(1);
    return pathname;
  } catch {
    return null;
  }
}

function isSingleFolderName(value: string): boolean {
  if (value === "." || value === "..") return false;
  return !/[\\/:]/u.test(value);
}
