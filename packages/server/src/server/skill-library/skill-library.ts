import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type {
  BuiltinSkillEntry,
  SkillImportPreview,
  SkillImportSource,
  SkillLibraryEntry,
  SkillLibrarySnapshot,
} from "@openkals/protocol/messages";
import { parseSkillFrontMatter } from "./front-matter.js";
import { SKILL_ID_PATTERN, SkillLibraryError, skillIdFromName } from "./limits.js";
import { copySkillFiles, scanSkillFolder } from "./skill-folder.js";
import { fetchSkillSource, importSourceFromInfo } from "./sources.js";

const SourceInfoSchema = z
  .object({
    kind: z.enum(["git", "url", "local"]),
    url: z.string().optional(),
    ref: z.string().optional(),
    subpath: z.string().optional(),
    commit: z.string().optional(),
    path: z.string().optional(),
  })
  .strict();

const ManifestEntrySchema = z
  .object({
    id: z.string().regex(SKILL_ID_PATTERN),
    name: z.string().min(1),
    description: z.string(),
    enabled: z.boolean(),
    source: SourceInfoSchema,
    installedAt: z.string(),
    updatedAt: z.string(),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
  })
  .strict();

/** `$OPENKALS_HOME/skills/library.json`. The Factory plugin reads it; only the daemon writes it. */
const ManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    skills: z.array(ManifestEntrySchema).max(500),
  })
  .strict();
type Manifest = z.infer<typeof ManifestSchema>;
type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

const PREVIEW_TTL_MS = 30 * 60 * 1000;

interface PendingImport {
  preview: SkillImportPreview;
  workDir: string;
  stagedSkill: string;
  source: ManifestEntry["source"];
  createdAt: number;
}

export interface SkillLibraryOptions {
  home: string;
  /** openKals' bundled skills, listed read-only under Built-in. */
  bundledSkillsDir?: string;
  /** Names of bundled skills the Agents page installed for agents. */
  installedBuiltinSkills?: () => Promise<readonly string[]>;
  fetchSource?: typeof fetchSkillSource;
  now?: () => Date;
}

export interface SkillLibrary {
  list(): Promise<SkillLibrarySnapshot>;
  previewImport(source: SkillImportSource): Promise<SkillImportPreview>;
  previewUpdate(id: string): Promise<SkillImportPreview>;
  install(importId: string): Promise<SkillLibrarySnapshot>;
  discardImport(importId: string): Promise<void>;
  setEnabled(input: { id: string; enabled: boolean }): Promise<SkillLibrarySnapshot>;
  remove(id: string): Promise<{ snapshot: SkillLibrarySnapshot; trashedTo: string }>;
}

export function skillLibraryRoot(home: string): string {
  return path.join(home, "skills");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export function createSkillLibrary(options: SkillLibraryOptions): SkillLibrary {
  const root = skillLibraryRoot(options.home);
  const manifestFile = path.join(root, "library.json");
  const stagingRoot = path.join(root, ".staging");
  const trashRoot = path.join(root, ".trash");
  const fetchSource = options.fetchSource ?? fetchSkillSource;
  const now = options.now ?? (() => new Date());
  const pending = new Map<string, PendingImport>();
  let mutationTail: Promise<void> = Promise.resolve();

  function withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationTail.then(operation, operation);
    mutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function loadManifest(): Promise<Manifest> {
    let body: string;
    try {
      const info = await lstat(manifestFile);
      if (!info.isFile()) {
        throw new SkillLibraryError(
          "invalid_library",
          "skills/library.json must be a regular file.",
        );
      }
      body = await readFile(manifestFile, "utf8");
    } catch (error) {
      if (isMissing(error)) return { schemaVersion: 1, revision: 0, skills: [] };
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      throw new SkillLibraryError(
        "invalid_library",
        "skills/library.json is not valid JSON. The file has not been changed.",
      );
    }
    const parsed = ManifestSchema.safeParse(value);
    if (!parsed.success) {
      throw new SkillLibraryError(
        "invalid_library",
        "skills/library.json is damaged. The file has not been changed.",
      );
    }
    return parsed.data;
  }

  async function saveManifest(manifest: Manifest): Promise<void> {
    const valid = ManifestSchema.parse(manifest);
    await mkdir(root, { recursive: true });
    const temporary = `${manifestFile}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(valid, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporary, manifestFile);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function listBuiltin(): Promise<BuiltinSkillEntry[]> {
    if (!options.bundledSkillsDir) return [];
    let names: string[];
    try {
      names = (await readdir(options.bundledSkillsDir)).sort();
    } catch {
      return [];
    }
    const installed = new Set((await options.installedBuiltinSkills?.().catch(() => [])) ?? []);
    const entries: BuiltinSkillEntry[] = [];
    for (const name of names) {
      try {
        const text = await readFile(path.join(options.bundledSkillsDir, name, "SKILL.md"), "utf8");
        const front = parseSkillFrontMatter(text);
        entries.push({
          name: front.name,
          description: front.description,
          installedForAgents: installed.has(name),
        });
      } catch {
        // A bundled folder without a readable SKILL.md is not a skill.
      }
    }
    return entries;
  }

  function toEntry(entry: ManifestEntry): SkillLibraryEntry {
    return { ...entry, path: path.join(root, entry.id) };
  }

  async function snapshot(manifest?: Manifest): Promise<SkillLibrarySnapshot> {
    const current = manifest ?? (await loadManifest());
    return {
      root,
      revision: current.revision,
      skills: current.skills.map(toEntry),
      builtin: await listBuiltin(),
    };
  }

  async function discard(importId: string): Promise<void> {
    const item = pending.get(importId);
    pending.delete(importId);
    if (item) await rm(item.workDir, { recursive: true, force: true });
  }

  async function purgeExpired(): Promise<void> {
    const cutoff = Date.now() - PREVIEW_TTL_MS;
    for (const [importId, item] of pending) {
      if (item.createdAt < cutoff) await discard(importId);
    }
    // Staging left by an earlier daemon run is never installable; clear it.
    let leftovers: string[] = [];
    try {
      leftovers = await readdir(stagingRoot);
    } catch {
      return;
    }
    for (const name of leftovers) {
      if (pending.has(name)) continue;
      const folder = path.join(stagingRoot, name);
      const info = await stat(folder).catch(() => null);
      if (info && info.mtimeMs < cutoff) await rm(folder, { recursive: true, force: true });
    }
  }

  async function stage(source: SkillImportSource, forId?: string): Promise<SkillImportPreview> {
    await purgeExpired();
    const importId = randomBytes(12).toString("hex");
    const workDir = path.join(stagingRoot, importId);
    await mkdir(path.join(workDir, "source"), { recursive: true });
    try {
      const fetched = await fetchSource(source, path.join(workDir, "source"));
      const scanned = await scanSkillFolder(fetched.root);
      const stagedSkill = path.join(workDir, "skill");
      await copySkillFiles(scanned, stagedSkill);
      await rm(path.join(workDir, "source"), { recursive: true, force: true });
      // Everything below reads the staged copy, which this daemon owns.
      const staged = await scanSkillFolder(stagedSkill);
      const front = parseSkillFrontMatter(
        await readFile(path.join(stagedSkill, "SKILL.md"), "utf8"),
      );
      const id = skillIdFromName(front.name);
      if (forId && id !== forId) {
        throw new SkillLibraryError(
          "name_changed",
          `The source now names the skill ${front.name}. Remove it and import it again.`,
        );
      }
      const manifest = await loadManifest();
      const sourceInfo = SourceInfoSchema.parse(fetched.info);
      const preview: SkillImportPreview = {
        importId,
        id,
        name: front.name,
        description: front.description,
        source: sourceInfo,
        files: staged.files.map((file) => ({ path: file.path, bytes: file.bytes })),
        fileCount: staged.files.length,
        totalBytes: staged.totalBytes,
        replaces: manifest.skills.some((entry) => entry.id === id),
      };
      pending.set(importId, {
        preview,
        workDir,
        stagedSkill,
        source: sourceInfo,
        createdAt: Date.now(),
      });
      return preview;
    } catch (error) {
      await rm(workDir, { recursive: true, force: true });
      throw error;
    }
  }

  function trashPathFor(id: string): string {
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    return path.join(trashRoot, `${id}-${stamp}-${randomBytes(3).toString("hex")}`);
  }

  async function moveToTrash(folder: string, id: string): Promise<string> {
    await mkdir(trashRoot, { recursive: true });
    const destination = trashPathFor(id);
    await rename(folder, destination);
    return destination;
  }

  function findEntry(manifest: Manifest, id: string): ManifestEntry {
    const entry = manifest.skills.find((skill) => skill.id === id);
    if (!entry) throw new SkillLibraryError("unknown_skill", "That skill is not installed.");
    return entry;
  }

  return {
    list: () => snapshot(),
    previewImport: (source) => stage(source),
    async previewUpdate(id) {
      const entry = findEntry(await loadManifest(), id);
      return stage(importSourceFromInfo(entry.source), id);
    },
    install(importId) {
      return withMutation(async () => {
        const item = pending.get(importId);
        if (!item) {
          throw new SkillLibraryError(
            "import_expired",
            "This import preview has expired. Start the import again.",
          );
        }
        const manifest = await loadManifest();
        const { preview } = item;
        const existing = manifest.skills.find((entry) => entry.id === preview.id);
        const destination = path.join(root, preview.id);
        if (await exists(destination)) await moveToTrash(destination, preview.id);
        await mkdir(root, { recursive: true });
        await rename(item.stagedSkill, destination);
        const stamp = now().toISOString();
        const entry: ManifestEntry = {
          id: preview.id,
          name: preview.name,
          description: preview.description,
          enabled: existing?.enabled ?? true,
          source: item.source,
          installedAt: existing?.installedAt ?? stamp,
          updatedAt: stamp,
          fileCount: preview.fileCount,
          totalBytes: preview.totalBytes,
        };
        const skills = existing
          ? manifest.skills.map((skill) => (skill.id === entry.id ? entry : skill))
          : [...manifest.skills, entry];
        const next: Manifest = { ...manifest, revision: manifest.revision + 1, skills };
        await saveManifest(next);
        await discard(importId);
        return snapshot(next);
      });
    },
    discardImport: (importId) => discard(importId),
    setEnabled({ id, enabled }) {
      return withMutation(async () => {
        const manifest = await loadManifest();
        const skills = manifest.skills.slice();
        const index = skills.indexOf(findEntry(manifest, id));
        skills[index] = { ...skills[index]!, enabled };
        const next: Manifest = { ...manifest, revision: manifest.revision + 1, skills };
        await saveManifest(next);
        return snapshot(next);
      });
    },
    remove(id) {
      return withMutation(async () => {
        const manifest = await loadManifest();
        findEntry(manifest, id);
        const folder = path.join(root, id);
        const trashedTo = (await exists(folder)) ? await moveToTrash(folder, id) : "";
        const next: Manifest = {
          ...manifest,
          revision: manifest.revision + 1,
          skills: manifest.skills.filter((skill) => skill.id !== id),
        };
        await saveManifest(next);
        return { snapshot: await snapshot(next), trashedTo };
      });
    },
  };
}

const libraries = new Map<string, SkillLibrary>();

/** One library per home, so previews and writes survive a client reconnecting to a new session. */
export function getSkillLibrary(options: SkillLibraryOptions): SkillLibrary {
  const key = path.resolve(options.home);
  let library = libraries.get(key);
  if (!library) {
    library = createSkillLibrary(options);
    libraries.set(key, library);
  }
  return library;
}
