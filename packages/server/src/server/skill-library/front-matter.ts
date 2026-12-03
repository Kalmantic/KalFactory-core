import { parse } from "yaml";
import { SKILL_LIMITS, SkillLibraryError } from "./limits.js";

export interface SkillFrontMatter {
  name: string;
  description: string;
}

/** Reads `name` and `description` from SKILL.md front matter. Aliases are refused. */
export function parseSkillFrontMatter(text: string): SkillFrontMatter {
  const body = text.replace(/^﻿/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  if (!match) {
    throw new SkillLibraryError(
      "missing_front_matter",
      "SKILL.md must start with front matter that sets name and description.",
    );
  }
  const raw = match[1] ?? "";
  if (Buffer.byteLength(raw, "utf8") > SKILL_LIMITS.maxFrontMatterBytes) {
    throw new SkillLibraryError("invalid_front_matter", "SKILL.md front matter is too large.");
  }
  let data: unknown;
  try {
    data = parse(raw, { maxAliasCount: 0 });
  } catch {
    throw new SkillLibraryError("invalid_front_matter", "SKILL.md front matter is not valid YAML.");
  }
  const record = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const description =
    typeof record.description === "string" ? record.description.replace(/\s+/g, " ").trim() : "";
  if (!name || !description) {
    throw new SkillLibraryError(
      "invalid_front_matter",
      "SKILL.md front matter must set both name and description.",
    );
  }
  if (name.length > SKILL_LIMITS.maxNameLength) {
    throw new SkillLibraryError("invalid_front_matter", "The skill name is too long.");
  }
  if (description.length > SKILL_LIMITS.maxDescriptionLength) {
    throw new SkillLibraryError("invalid_front_matter", "The skill description is too long.");
  }
  return { name, description };
}
