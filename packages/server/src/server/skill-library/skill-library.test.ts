import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseSkillFrontMatter } from "./front-matter.js";
import { SKILL_LIMITS, skillIdFromName } from "./limits.js";
import { createSkillLibrary } from "./skill-library.js";
import { scanSkillFolder } from "./skill-folder.js";
import { downloadUrlFor, parseGitTarget } from "./sources.js";
import { extractZip } from "./zip.js";

let scratch: string;
let home: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), "skill-library-"));
  home = path.join(scratch, "home");
  await mkdir(home);
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const SKILL =
  "---\nname: Review Agent\ndescription: Find actionable bugs in code changes\n---\n\n# Review\n";

async function skillFolder(name = "source", files: Record<string, string> = {}): Promise<string> {
  const folder = path.join(scratch, name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "SKILL.md"), SKILL);
  for (const [file, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
    await writeFile(path.join(folder, file), body);
  }
  return folder;
}

interface ZipEntry {
  name: string;
  body?: string;
  mode?: number;
  deflate?: boolean;
}

/** Builds a minimal zip in memory so tests can craft hostile entry names. */
function zip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.body ?? "", "utf8");
    const data = entry.deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe("SKILL.md front matter", () => {
  test("reads name and description", () => {
    expect(parseSkillFrontMatter(SKILL)).toEqual({
      name: "Review Agent",
      description: "Find actionable bugs in code changes",
    });
    expect(skillIdFromName("Review Agent")).toBe("review-agent");
  });

  test("refuses missing front matter, missing fields, and YAML aliases", () => {
    expect(() => parseSkillFrontMatter("# No front matter")).toThrow(/front matter/);
    expect(() => parseSkillFrontMatter("---\nname: x\n---\n")).toThrow(/name and description/);
    expect(() => parseSkillFrontMatter("---\na: &x y\nname: *x\ndescription: d\n---\n")).toThrow(
      /not valid YAML/,
    );
  });
});

describe("import validation", () => {
  test("requires SKILL.md at the top of the folder", async () => {
    const folder = path.join(scratch, "empty");
    await mkdir(path.join(folder, "nested"), { recursive: true });
    await writeFile(path.join(folder, "nested", "SKILL.md"), SKILL);
    await expect(scanSkillFolder(folder)).rejects.toMatchObject({ code: "missing_skill_md" });
  });

  test("refuses a symlink that escapes the folder and copies one that stays inside", async () => {
    const outside = path.join(scratch, "secret.txt");
    await writeFile(outside, "secret");
    const escaping = await skillFolder("escaping");
    await symlink(outside, path.join(escaping, "notes.md"));
    await expect(scanSkillFolder(escaping)).rejects.toMatchObject({ code: "symlink_escape" });

    const relative = await skillFolder("relative");
    await symlink("../secret.txt", path.join(relative, "up.md"));
    await expect(scanSkillFolder(relative)).rejects.toMatchObject({ code: "symlink_escape" });

    const inside = await skillFolder("inside", { "docs/a.md": "A" });
    await symlink("docs/a.md", path.join(inside, "alias.md"));
    const scanned = await scanSkillFolder(inside);
    expect(scanned.files.map((file) => file.path)).toEqual(["SKILL.md", "alias.md", "docs/a.md"]);
  });

  test("refuses a symlinked directory", async () => {
    const folder = await skillFolder("dirlink", { "docs/a.md": "A" });
    await symlink("docs", path.join(folder, "more"));
    await expect(scanSkillFolder(folder)).rejects.toMatchObject({ code: "symlink_directory" });
  });

  test("caps file size and total size", async () => {
    const big = await skillFolder("big", {
      "big.bin": "x".repeat(SKILL_LIMITS.maxFileBytes + 1),
    });
    await expect(scanSkillFolder(big)).rejects.toMatchObject({ code: "file_too_large" });
    const files: Record<string, string> = {};
    const chunk = "y".repeat(SKILL_LIMITS.maxFileBytes);
    for (let index = 0; index <= SKILL_LIMITS.maxTotalBytes / SKILL_LIMITS.maxFileBytes; index += 1)
      files[`part-${index}.bin`] = chunk;
    const total = await skillFolder("total", files);
    await expect(scanSkillFolder(total)).rejects.toMatchObject({ code: "too_large" });
  });

  test("zip entries that traverse, are absolute, or are symlinks are refused", async () => {
    const out = path.join(scratch, "unzipped");
    await expect(
      extractZip(
        zip([
          { name: "SKILL.md", body: SKILL },
          { name: "../evil.sh", body: "x" },
        ]),
        out,
      ),
    ).rejects.toMatchObject({ code: "path_traversal" });
    await expect(extractZip(zip([{ name: "/etc/evil", body: "x" }]), out)).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(
      extractZip(zip([{ name: "link", body: "/etc/passwd", mode: 0o120777 }]), out),
    ).rejects.toMatchObject({ code: "symlink_escape" });
    await expect(readFile(path.join(scratch, "evil.sh"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  test("a well-formed zip unpacks stored and deflated entries", async () => {
    const out = path.join(scratch, "unzipped");
    await extractZip(
      zip([
        { name: "skill/", body: "" },
        { name: "skill/SKILL.md", body: SKILL, deflate: true },
        { name: "skill/ref.md", body: "Ref" },
        { name: "__MACOSX/skill/._SKILL.md", body: "junk" },
      ]),
      out,
    );
    expect(await readFile(path.join(out, "skill", "ref.md"), "utf8")).toBe("Ref");
    expect(await readdir(out)).toEqual(["skill"]);
  });

  test("git and download URLs accept https only and refuse local transports", () => {
    expect(
      parseGitTarget({
        kind: "git",
        url: "https://github.com/anthropics/skills/tree/main/skills/pdf",
      }),
    ).toEqual({ url: "https://github.com/anthropics/skills", ref: "main", subpath: "skills/pdf" });
    expect(() => parseGitTarget({ kind: "git", url: "ext::sh -c touch% /tmp/x" })).toThrow();
    expect(() => parseGitTarget({ kind: "git", url: "file:///etc" })).toThrow(/https/);
    expect(() =>
      parseGitTarget({ kind: "git", url: "https://github.com/a/b", subpath: "../../etc" }),
    ).toThrow(/inside the repository/);
    expect(() => parseGitTarget({ kind: "git", url: "https://u:p@github.com/a/b" })).toThrow(
      /credentials/,
    );
    expect(() =>
      parseGitTarget({ kind: "git", url: "https://github.com/a/b", ref: "--upload-pack=x" }),
    ).toThrow();
    expect(downloadUrlFor("https://github.com/a/b/blob/main/x/SKILL.md").href).toBe(
      "https://raw.githubusercontent.com/a/b/main/x/SKILL.md",
    );
    expect(() => downloadUrlFor("http://example.com/SKILL.md")).toThrow(/https/);
  });
});

describe("skills library store", () => {
  test("previews, installs with the source recorded, toggles, and lists", async () => {
    const folder = await skillFolder("source", { "scripts/run.sh": "#!/bin/sh\necho hi\n" });
    const library = createSkillLibrary({ home });
    const preview = await library.previewImport({ kind: "local", path: folder });
    expect(preview).toMatchObject({
      id: "review-agent",
      name: "Review Agent",
      description: "Find actionable bugs in code changes",
      source: { kind: "local", path: folder },
      fileCount: 2,
      replaces: false,
    });
    expect(preview.files.map((file) => file.path)).toEqual(["SKILL.md", "scripts/run.sh"]);
    await expect(readdir(path.join(home, "skills"))).resolves.not.toContain("review-agent");

    const installed = await library.install(preview.importId);
    expect(installed.revision).toBe(1);
    expect(installed.skills[0]).toMatchObject({
      id: "review-agent",
      enabled: true,
      path: path.join(home, "skills", "review-agent"),
      source: { kind: "local", path: folder },
    });
    const script = await stat(path.join(home, "skills", "review-agent", "scripts", "run.sh"));
    expect(script.mode & 0o111).toBe(0);
    const manifest = JSON.parse(await readFile(path.join(home, "skills", "library.json"), "utf8"));
    expect(manifest).toMatchObject({ schemaVersion: 1, revision: 1 });
    expect(await readdir(path.join(home, "skills", ".staging"))).toEqual([]);

    const disabled = await library.setEnabled({ id: "review-agent", enabled: false });
    expect(disabled.skills[0]?.enabled).toBe(false);
    expect((await createSkillLibrary({ home }).list()).skills[0]?.enabled).toBe(false);
    await expect(library.install(preview.importId)).rejects.toMatchObject({
      code: "import_expired",
    });
  });

  test("a failed preview leaves no staging behind", async () => {
    const library = createSkillLibrary({ home });
    await expect(
      library.previewImport({ kind: "local", path: path.join(scratch, "missing") }),
    ).rejects.toMatchObject({ code: "missing_folder" });
    await expect(readdir(path.join(home, "skills", ".staging"))).resolves.toEqual([]);
  });

  test("update replaces the folder, keeps enabled, and trashes the old copy", async () => {
    const folder = await skillFolder("source");
    const library = createSkillLibrary({ home });
    await library.install((await library.previewImport({ kind: "local", path: folder })).importId);
    await library.setEnabled({ id: "review-agent", enabled: false });
    await writeFile(path.join(folder, "new.md"), "New");
    const update = await library.previewUpdate("review-agent");
    expect(update.replaces).toBe(true);
    const updated = await library.install(update.importId);
    expect(updated.skills).toHaveLength(1);
    expect(updated.skills[0]).toMatchObject({ enabled: false, fileCount: 2 });
    expect(await readdir(path.join(home, "skills", ".trash"))).toHaveLength(1);
  });

  test("remove moves the folder to the skills trash instead of deleting it", async () => {
    const folder = await skillFolder("source");
    const library = createSkillLibrary({ home });
    await library.install((await library.previewImport({ kind: "local", path: folder })).importId);
    const { snapshot, trashedTo } = await library.remove("review-agent");
    expect(snapshot.skills).toEqual([]);
    expect(trashedTo.startsWith(path.join(home, "skills", ".trash", "review-agent-"))).toBe(true);
    expect(await readFile(path.join(trashedTo, "SKILL.md"), "utf8")).toBe(SKILL);
    await expect(stat(path.join(home, "skills", "review-agent"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  test("lists bundled skills read-only under built-in", async () => {
    const bundled = path.join(scratch, "bundled");
    await mkdir(path.join(bundled, "openkals-help"), { recursive: true });
    await writeFile(
      path.join(bundled, "openkals-help", "SKILL.md"),
      "---\nname: openkals-help\ndescription: Answer questions\n---\n",
    );
    const library = createSkillLibrary({
      home,
      bundledSkillsDir: bundled,
      installedBuiltinSkills: async () => ["openkals-help"],
    });
    expect((await library.list()).builtin).toEqual([
      { name: "openkals-help", description: "Answer questions", installedForAgents: true },
    ]);
  });

  test("a damaged library file is reported, not overwritten", async () => {
    await mkdir(path.join(home, "skills"), { recursive: true });
    await writeFile(path.join(home, "skills", "library.json"), "{oops");
    const library = createSkillLibrary({ home });
    await expect(library.list()).rejects.toMatchObject({ code: "invalid_library" });
    expect(await readFile(path.join(home, "skills", "library.json"), "utf8")).toBe("{oops");
  });
});
