import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { SKILL_LIMITS, SkillLibraryError, UNSAFE_NAME_CHARACTERS } from "./limits.js";

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK = 0o120000;

export function isZipArchive(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === LOCAL_FILE_HEADER;
}

function invalid(message: string): SkillLibraryError {
  return new SkillLibraryError("invalid_zip", message);
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (bytes.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw invalid("The zip archive has no central directory.");
}

/** Rejects absolute names, `..` segments, backslashes and control characters. */
export function safeZipEntryPath(name: string): string | null {
  if (
    !name ||
    UNSAFE_NAME_CHARACTERS.test(name) ||
    name.startsWith("/") ||
    /^[A-Za-z]:/.test(name)
  ) {
    throw new SkillLibraryError(
      "invalid_path",
      `The zip entry ${JSON.stringify(name)} is not allowed.`,
    );
  }
  const segments = name.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    throw new SkillLibraryError(
      "path_traversal",
      `The zip entry ${JSON.stringify(name)} leaves the skill folder.`,
    );
  }
  if (segments[0] === "__MACOSX" || segments.at(-1) === ".DS_Store") return null;
  return segments.join("/");
}

interface CentralEntry {
  name: string;
  flags: number;
  method: number;
  compressedSize: number;
  size: number;
  externalAttributes: number;
  localOffset: number;
  /** Offset of the next central directory entry. */
  next: number;
}

function readCentralEntry(bytes: Buffer, cursor: number): CentralEntry {
  if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== CENTRAL_DIRECTORY_ENTRY) {
    throw invalid("The zip central directory is damaged.");
  }
  const nameLength = bytes.readUInt16LE(cursor + 28);
  return {
    flags: bytes.readUInt16LE(cursor + 8),
    method: bytes.readUInt16LE(cursor + 10),
    compressedSize: bytes.readUInt32LE(cursor + 20),
    size: bytes.readUInt32LE(cursor + 24),
    externalAttributes: bytes.readUInt32LE(cursor + 38),
    localOffset: bytes.readUInt32LE(cursor + 42),
    name: bytes.toString("utf8", cursor + 46, cursor + 46 + nameLength),
    next:
      cursor + 46 + nameLength + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32),
  };
}

function assertSupported(entry: CentralEntry, relative: string): void {
  if ((entry.flags & 0x1) !== 0) throw invalid("Encrypted zip archives are not supported.");
  if ([entry.compressedSize, entry.size, entry.localOffset].includes(0xffffffff)) {
    throw invalid("Zip64 archives are not supported.");
  }
  if (((entry.externalAttributes >>> 16) & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK) {
    throw new SkillLibraryError(
      "symlink_escape",
      `${relative} is a symlink. Zip skills cannot hold symlinks.`,
    );
  }
}

function readEntryContent(bytes: Buffer, entry: CentralEntry, relative: string): Buffer {
  const offset = entry.localOffset;
  if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== LOCAL_FILE_HEADER) {
    throw invalid("A zip entry header is damaged.");
  }
  const dataStart = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) throw invalid("A zip entry is truncated.");
  let content: Buffer;
  if (entry.method === 0) {
    content = Buffer.from(compressed);
  } else if (entry.method === 8) {
    try {
      content = inflateRawSync(compressed, { maxOutputLength: SKILL_LIMITS.maxFileBytes });
    } catch {
      throw invalid(`${relative} could not be unpacked.`);
    }
  } else {
    throw invalid(`${relative} uses an unsupported compression method.`);
  }
  if (content.length !== entry.size) throw invalid(`${relative} does not match its declared size.`);
  return content;
}

/**
 * Extracts a zip into `destination` without any external tool. Only stored and deflated
 * entries are read; encrypted, zip64 and symlink entries are refused, and the skill caps apply
 * to both the declared and the inflated sizes.
 */
export async function extractZip(bytes: Buffer, destination: string): Promise<void> {
  const end = findEndOfCentralDirectory(bytes);
  const entryCount = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  if (entryCount > SKILL_LIMITS.maxFiles * 2) {
    throw new SkillLibraryError("too_many_files", "The zip archive has too many entries.");
  }
  let totalBytes = 0;
  let fileCount = 0;
  for (let index = 0; index < entryCount; index += 1) {
    const entry = readCentralEntry(bytes, cursor);
    cursor = entry.next;
    const relative = safeZipEntryPath(entry.name);
    if (relative === null) continue;
    assertSupported(entry, relative);
    const target = path.join(destination, ...relative.split("/"));
    if (entry.name.endsWith("/")) {
      await mkdir(target, { recursive: true });
      continue;
    }
    if (relative.split("/").length > SKILL_LIMITS.maxDepth + 1) {
      throw new SkillLibraryError("too_deep", "The zip archive is nested too deeply.");
    }
    fileCount += 1;
    totalBytes += entry.size;
    if (fileCount > SKILL_LIMITS.maxFiles) {
      throw new SkillLibraryError(
        "too_many_files",
        `A skill can hold up to ${SKILL_LIMITS.maxFiles} files.`,
      );
    }
    if (entry.size > SKILL_LIMITS.maxFileBytes) {
      throw new SkillLibraryError("file_too_large", `${relative} is too large.`);
    }
    if (totalBytes > SKILL_LIMITS.maxTotalBytes) {
      throw new SkillLibraryError("too_large", "The unpacked skill is too large.");
    }
    const content = readEntryContent(bytes, entry, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, { flag: "wx", mode: 0o644 });
  }
}
