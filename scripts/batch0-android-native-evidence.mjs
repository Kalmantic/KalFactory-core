import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { deflateSync, inflateSync } from "node:zlib";

const LEMON = [245, 197, 24];
const TANGERINE = [255, 90, 31];
const CHANNEL_TOLERANCE = 10;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function regularFiles(root, relative = "") {
  const directory = path.join(root, relative);
  const entries = await readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...(await regularFiles(root, child)));
    else if (entry.isFile()) result.push(child);
  }
  return result;
}

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0 || !process.argv[index + 1]) throw new Error(`Missing --${name}`);
  return process.argv[index + 1];
}

function near(pixel, color) {
  return color.every((channel, index) => Math.abs(pixel[index] - channel) <= CHANNEL_TOLERANCE);
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
  }
  return (value ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  typeBytes.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), data.length + 8);
  return result;
}

export function encodeRgbPng({ width, height, data }) {
  if (data.length !== width * height * 3) throw new Error("RGB PNG data length is invalid");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const destination = y * (1 + width * 3);
    rows[destination] = 0;
    data.copy(rows, destination + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function readPngPayload(bytes) {
  if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    throw new Error("Screenshot is not a PNG");
  }
  let offset = 8;
  let header;
  const compressed = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = data;
    if (type === "IDAT") compressed.push(data);
    offset += length + 12;
    if (type === "IEND") break;
  }
  if (!header || compressed.length === 0) throw new Error("PNG lacks IHDR or IDAT data");
  return { header, compressed };
}

function pngPredictor(filter, left, above, upperLeft) {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return above;
    case 3:
      return Math.floor((left + above) / 2);
    case 4:
      return paeth(left, above, upperLeft);
    default:
      throw new Error(`Unsupported PNG filter: ${filter}`);
  }
}

function decodePng(bytes) {
  const { header, compressed } = readPngPayload(bytes);
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const bitDepth = header[8];
  const colorType = header[9];
  const interlace = header[12];
  if (bitDepth !== 8 || ![2, 6].includes(colorType) || interlace !== 0) {
    throw new Error(
      `Unsupported screenshot PNG format: depth=${bitDepth}, colorType=${colorType}, interlace=${interlace}`,
    );
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const filtered = inflateSync(Buffer.concat(compressed));
  if (filtered.length !== height * (stride + 1)) throw new Error("PNG scanline length is invalid");
  const pixels = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    const filter = filtered[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const raw = filtered[y * (stride + 1) + 1 + x];
      const destination = y * stride + x;
      const left = x >= channels ? pixels[destination - channels] : 0;
      const above = y > 0 ? pixels[destination - stride] : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[destination - stride - channels] : 0;
      const predictor = pngPredictor(filter, left, above, upperLeft);
      pixels[destination] = (raw + predictor) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

function grayscalePng(decoded) {
  const rgb = Buffer.alloc(decoded.width * decoded.height * 3);
  for (
    let source = 0, destination = 0;
    source < decoded.pixels.length;
    source += decoded.channels, destination += 3
  ) {
    const gray = Math.round(
      decoded.pixels[source] * 0.299 +
        decoded.pixels[source + 1] * 0.587 +
        decoded.pixels[source + 2] * 0.114,
    );
    rgb[destination] = gray;
    rgb[destination + 1] = gray;
    rgb[destination + 2] = gray;
  }
  return encodeRgbPng({ width: decoded.width, height: decoded.height, data: rgb });
}

async function auditScreenshot(source, grayscaleDestination) {
  const decoded = decodePng(await readFile(source));
  let lemonPixels = 0;
  let tangerinePixels = 0;
  let luminance = 0;
  for (let offset = 0; offset < decoded.pixels.length; offset += decoded.channels) {
    const pixel = [decoded.pixels[offset], decoded.pixels[offset + 1], decoded.pixels[offset + 2]];
    if (near(pixel, LEMON)) lemonPixels += 1;
    if (near(pixel, TANGERINE)) tangerinePixels += 1;
    luminance += pixel[0] * 0.2126 + pixel[1] * 0.7152 + pixel[2] * 0.0722;
  }
  const pixels = decoded.width * decoded.height;
  await mkdir(path.dirname(grayscaleDestination), { recursive: true });
  await writeFile(grayscaleDestination, grayscalePng(decoded));
  return {
    file: path.basename(source),
    width: decoded.width,
    height: decoded.height,
    lemonPixels,
    tangerinePixels,
    averageLuminance: luminance / pixels,
    accentPixelRatio: (lemonPixels + tangerinePixels) / pixels,
    tangerinePixelRatio: tangerinePixels / pixels,
    limits: { accentPixelRatio: 0.25, tangerinePixelRatio: 0.05 },
    passed: (lemonPixels + tangerinePixels) / pixels <= 0.25 && tangerinePixels / pixels <= 0.05,
  };
}

export async function auditScreenshots({
  screenshotsDirectory,
  outputPath,
  requireNativeMatrix = false,
}) {
  const names = (await readdir(screenshotsDirectory))
    .filter((name) => name.endsWith(".png"))
    .sort();
  if (names.length === 0) throw new Error("No Android screenshots were retained");
  const grayscaleDirectory = path.join(path.dirname(screenshotsDirectory), "grayscale");
  const screenshots = [];
  for (const name of names) {
    screenshots.push(
      await auditScreenshot(
        path.join(screenshotsDirectory, name),
        path.join(grayscaleDirectory, name),
      ),
    );
  }
  const byFile = new Map(screenshots.map((entry) => [entry.file, entry]));
  const themeComparison = requireNativeMatrix
    ? (() => {
        const required = [
          "fresh-light.png",
          "fresh-dark.png",
          "saved-dark-high-text.png",
          "renderer-restart-dark-high-text.png",
        ];
        const missing = required.filter((name) => !byFile.has(name));
        const light = byFile.get("fresh-light.png")?.averageLuminance ?? 0;
        const systemDark = byFile.get("fresh-dark.png")?.averageLuminance ?? 255;
        const savedDark = byFile.get("saved-dark-high-text.png")?.averageLuminance ?? 255;
        const restartedDark =
          byFile.get("renderer-restart-dark-high-text.png")?.averageLuminance ?? 255;
        return {
          required,
          missing,
          minimumLightDarkDelta: 30,
          maximumRestartDelta: 30,
          lightDarkDelta: light - systemDark,
          lightSavedDarkDelta: light - savedDark,
          savedRestartDelta: Math.abs(savedDark - restartedDark),
          passed:
            missing.length === 0 &&
            light - systemDark >= 30 &&
            light - savedDark >= 30 &&
            Math.abs(savedDark - restartedDark) <= 30,
        };
      })()
    : null;
  const result = {
    schemaVersion: 1,
    palette: { lemon: "#F5C518", tangerine: "#FF5A1F" },
    themeComparison,
    screenshots,
  };
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`);
  if (screenshots.some((entry) => !entry.passed) || themeComparison?.passed === false) {
    throw new Error("Android screenshot theme or accent-color audit failed");
  }
  return result;
}

export async function assertNoFatalLogs({ logPath, outputPath }) {
  const text = await readFile(logPath, "utf8");
  const fatalPatterns = [
    /FATAL EXCEPTION/i,
    /AndroidRuntime[^\n]*FATAL/i,
    /ReactNativeJS[^\n]*(?:TypeError|ReferenceError|Invariant Violation|Unhandled)/i,
    /(?:SIGSEGV|Fatal signal 11)/i,
  ];
  const matches = fatalPatterns.flatMap((pattern) => text.match(pattern) ?? []);
  const result = {
    schemaVersion: 1,
    log: path.basename(logPath),
    matches,
    passed: matches.length === 0,
  };
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`);
  if (!result.passed) throw new Error(`Fatal Android log entries detected: ${matches.join(", ")}`);
  return result;
}

export async function finalizeEvidence({ evidenceDirectory, sourceSha, status }) {
  if (!/^[0-9a-f]{40}$/.test(sourceSha)) throw new Error("sourceSha must be a full lowercase SHA");
  const assertionsPath = path.join(evidenceDirectory, "assertions.ndjson");
  const assertionsText = await readFile(assertionsPath, "utf8").catch(() => "");
  const assertions = assertionsText
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const excluded = new Set(["manifest.json", "manifest.sha256", "SHA256SUMS"]);
  const files = [];
  for (const relative of await regularFiles(evidenceDirectory)) {
    if (excluded.has(relative)) continue;
    const absolute = path.join(evidenceDirectory, relative);
    const bytes = await readFile(absolute);
    files.push({ path: relative, bytes: bytes.byteLength, sha256: sha256(bytes) });
  }
  const manifest = {
    schemaVersion: 1,
    sourceSha,
    published: false,
    status,
    capturedAt: new Date().toISOString(),
    android: { apiLevel: 35, arch: "x86_64", profile: "Pixel 7", packageId: "sh.openkals" },
    daemon: { host: "127.0.0.1", port: 6768, home: "disposable-state/openkals-home" },
    agentDeviceVersion: "0.21.16",
    invalidThemeFallback: {
      status: "not_reachable",
      reason:
        "The public native Appearance UI exposes only valid stored theme identifiers; no internal storage mutation is used by this evidence workflow.",
    },
    assertions,
    files,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(path.join(evidenceDirectory, "manifest.json"), manifestBytes);
  await writeFile(
    path.join(evidenceDirectory, "manifest.sha256"),
    `${sha256(manifestBytes)}  manifest.json\n`,
  );
  const sums = [
    ...files,
    { path: "manifest.json", bytes: manifestBytes.byteLength, sha256: sha256(manifestBytes) },
  ]
    .map((entry) => `${entry.sha256}  ${entry.path}`)
    .join("\n");
  await writeFile(path.join(evidenceDirectory, "SHA256SUMS"), `${sums}\n`);
  return manifest;
}

async function main() {
  const command = process.argv[2];
  if (command === "audit-colors") {
    await auditScreenshots({
      screenshotsDirectory: option("screenshots"),
      outputPath: option("out"),
      requireNativeMatrix: true,
    });
    return;
  }
  if (command === "assert-no-fatals") {
    await assertNoFatalLogs({ logPath: option("log"), outputPath: option("out") });
    return;
  }
  if (command === "record") {
    const outputPath = option("out");
    const entry = { id: option("id"), status: option("status"), detail: option("detail") };
    const previous = await readFile(outputPath, "utf8").catch(() => "");
    await writeFile(outputPath, `${previous}${JSON.stringify(entry)}\n`);
    return;
  }
  if (command === "finalize") {
    await finalizeEvidence({
      evidenceDirectory: option("evidence-dir"),
      sourceSha: option("source-sha"),
      status: option("status"),
    });
    return;
  }
  throw new Error(`Unknown command: ${String(command)}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
