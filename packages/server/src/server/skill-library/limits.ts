/** Caps for one imported skill. A skill is instructions plus a few helpers, never a repository. */
export const SKILL_LIMITS = {
  maxFiles: 400,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxDepth: 10,
  maxDownloadBytes: 16 * 1024 * 1024,
  maxFrontMatterBytes: 16 * 1024,
  maxNameLength: 120,
  maxDescriptionLength: 1024,
} as const;

export class SkillLibraryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SkillLibraryError";
  }
}

// oxlint-disable-next-line no-control-regex -- control characters are what this rejects.
export const UNSAFE_NAME_CHARACTERS = /[\u0000-\u001f\u007f\\]/;

export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Folder id for a skill name: `Skill Creator` and `skill-creator` both land in `skill-creator/`. */
export function skillIdFromName(name: string): string {
  const id = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new SkillLibraryError(
      "invalid_name",
      "The skill name needs at least one letter or digit to name its folder.",
    );
  }
  return id;
}
