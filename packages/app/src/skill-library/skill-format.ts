import type { SkillLibraryEntry, SkillSourceInfo } from "@openkals/protocol/messages";

export function formatSkillBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** One line that says where a skill came from: repository, ref, folder, and commit. */
export function describeSkillSource(source: SkillSourceInfo): string {
  if (source.kind === "local") return source.path ?? "";
  if (source.kind === "git") {
    const parts = [source.url ?? ""];
    if (source.ref) parts.push(`@ ${source.ref}`);
    if (source.subpath) parts.push(`/ ${source.subpath}`);
    if (source.commit) parts.push(`(${source.commit.slice(0, 7)})`);
    return parts.join(" ");
  }
  return source.url ?? source.path ?? "";
}

export function matchesSkillSearch(
  skill: Pick<SkillLibraryEntry, "name" | "description"> & { source?: SkillSourceInfo },
  query: string,
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [skill.name, skill.description, skill.source ? describeSkillSource(skill.source) : ""]
    .join(" ")
    .toLocaleLowerCase()
    .includes(needle);
}
