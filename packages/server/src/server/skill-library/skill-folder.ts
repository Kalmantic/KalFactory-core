import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { SKILL_LIMITS, SkillLibraryError, UNSAFE_NAME_CHARACTERS } from "./limits.js";

export interface ScannedSkillFile {
  /** POSIX path inside the skill folder. */
  path: string;
  /** Where the bytes are read from; a symlink inside the folder resolves to its target. */
  absolutePath: string;
  bytes: number;
}

export interface ScannedSkillFolder {
  files: ScannedSkillFile[];
  totalBytes: number;
}

const IGNORED_NAMES = new Set([".git", ".DS_Store", "__MACOSX"]);

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function assertSafeName(name: string): void {
  if (UNSAFE_NAME_CHARACTERS.test(name) || name === "." || name === "..") {
    throw new SkillLibraryError("invalid_path", `A file name in the skill is not allowed: ${name}`);
  }
}

/**
 * Lists a skill folder without reading or running anything in it. Refuses symlinks that leave
 * the folder, symlinked directories, special files, and anything past the caps, and requires a
 * SKILL.md at the top.
 */
export async function scanSkillFolder(root: string): Promise<ScannedSkillFolder> {
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    throw new SkillLibraryError("missing_folder", "The skill folder does not exist.");
  }
  if (!(await stat(rootReal)).isDirectory()) {
    throw new SkillLibraryError("missing_folder", "The skill source is not a folder.");
  }
  const files: ScannedSkillFile[] = [];
  let totalBytes = 0;

  const add = (relative: string, absolutePath: string, bytes: number) => {
    if (bytes > SKILL_LIMITS.maxFileBytes) {
      throw new SkillLibraryError(
        "file_too_large",
        `${relative} is larger than ${SKILL_LIMITS.maxFileBytes / 1024 / 1024} MB.`,
      );
    }
    totalBytes += bytes;
    files.push({ path: relative, absolutePath, bytes });
    if (files.length > SKILL_LIMITS.maxFiles) {
      throw new SkillLibraryError(
        "too_many_files",
        `A skill can hold up to ${SKILL_LIMITS.maxFiles} files.`,
      );
    }
    if (totalBytes > SKILL_LIMITS.maxTotalBytes) {
      throw new SkillLibraryError(
        "too_large",
        `A skill can hold up to ${SKILL_LIMITS.maxTotalBytes / 1024 / 1024} MB.`,
      );
    }
  };

  const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
    if (depth > SKILL_LIMITS.maxDepth) {
      throw new SkillLibraryError("too_deep", "The skill folder is nested too deeply.");
    }
    const entries = await readdir(directory);
    entries.sort();
    for (const name of entries) {
      if (IGNORED_NAMES.has(name)) continue;
      assertSafeName(name);
      const relative = prefix ? `${prefix}/${name}` : name;
      const absolute = path.join(directory, name);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) {
        let target: string;
        try {
          target = await realpath(absolute);
        } catch {
          throw new SkillLibraryError("broken_symlink", `${relative} is a broken symlink.`);
        }
        if (!isInside(rootReal, target)) {
          throw new SkillLibraryError(
            "symlink_escape",
            `${relative} is a symlink that points outside the skill folder.`,
          );
        }
        const targetInfo = await stat(target);
        if (!targetInfo.isFile()) {
          throw new SkillLibraryError(
            "symlink_directory",
            `${relative} is a symlink to a folder. Copy the folder in instead.`,
          );
        }
        add(relative, target, targetInfo.size);
      } else if (info.isDirectory()) {
        await walk(absolute, relative, depth + 1);
      } else if (info.isFile()) {
        add(relative, absolute, info.size);
      } else {
        throw new SkillLibraryError("special_file", `${relative} is not a regular file.`);
      }
    }
  };

  await walk(rootReal, "", 0);
  if (!files.some((file) => file.path === "SKILL.md")) {
    throw new SkillLibraryError("missing_skill_md", "No SKILL.md at the top of the skill folder.");
  }
  return { files, totalBytes };
}

/**
 * Copies scanned files into `destination`. Symlinks become plain files and every file loses its
 * execute bit, so nothing imported can be launched directly from the library.
 */
export async function copySkillFiles(
  folder: ScannedSkillFolder,
  destination: string,
): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const file of folder.files) {
    const target = path.join(destination, ...file.path.split("/"));
    if (!isInside(destination, target)) {
      throw new SkillLibraryError("invalid_path", `${file.path} leaves the skill folder.`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(file.absolutePath, target, constants.COPYFILE_EXCL);
    await chmod(target, 0o644);
  }
}
