import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertNoFatalLogs,
  auditScreenshots,
  encodeRgbPng,
  finalizeEvidence,
} from "./batch0-android-native-evidence.mjs";

test("creates grayscale color-budget evidence and a checksummed unpublished manifest", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "batch0-android-evidence-"));
  const screenshots = path.join(root, "screenshots");
  await mkdir(screenshots, { recursive: true });
  const pixels = Buffer.alloc(20 * 20 * 3, 0xfa);
  for (let y = 4; y < 8; y += 1) {
    for (let x = 4; x < 8; x += 1) {
      const offset = (y * 20 + x) * 3;
      pixels[offset] = 245;
      pixels[offset + 1] = 197;
      pixels[offset + 2] = 24;
    }
  }
  await writeFile(
    path.join(screenshots, "fresh-light.png"),
    encodeRgbPng({ width: 20, height: 20, data: pixels }),
  );
  for (const name of [
    "fresh-dark.png",
    "saved-dark-high-text.png",
    "renderer-restart-dark-high-text.png",
  ]) {
    await writeFile(
      path.join(screenshots, name),
      encodeRgbPng({ width: 20, height: 20, data: Buffer.alloc(20 * 20 * 3, 24) }),
    );
  }
  const auditPath = path.join(root, "color-audit.json");
  const audit = await auditScreenshots({
    screenshotsDirectory: screenshots,
    outputPath: auditPath,
    requireNativeMatrix: true,
  });
  const lightAudit = audit.screenshots.find((entry) => entry.file === "fresh-light.png");
  assert.equal(lightAudit.passed, true);
  assert.ok(lightAudit.lemonPixels > 0);
  assert.ok(lightAudit.averageLuminance > 0);
  assert.equal(audit.themeComparison.passed, true);
  assert.ok((await readFile(path.join(root, "grayscale", "fresh-light.png"))).byteLength > 0);

  await writeFile(
    path.join(root, "assertions.ndjson"),
    '{"id":"fresh-light","status":"passed","detail":"visible"}\n',
  );
  const manifest = await finalizeEvidence({
    evidenceDirectory: root,
    sourceSha: "a".repeat(40),
    status: "passed",
  });
  assert.equal(manifest.published, false);
  assert.equal(manifest.invalidThemeFallback.status, "not_reachable");
  assert.ok(manifest.files.some((entry) => entry.path === "color-audit.json"));
  assert.match(
    await readFile(path.join(root, "manifest.sha256"), "utf8"),
    /^[a-f0-9]{64}  manifest\.json\n$/,
  );
  assert.match(await readFile(path.join(root, "SHA256SUMS"), "utf8"), /  manifest\.json\n/);
});

test("fails the Android fatal-log audit closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "batch0-android-log-"));
  const clean = path.join(root, "clean.log");
  await writeFile(clean, "ReactNativeJS: application started\n");
  assert.equal(
    (await assertNoFatalLogs({ logPath: clean, outputPath: path.join(root, "clean.json") })).passed,
    true,
  );
  const fatal = path.join(root, "fatal.log");
  await writeFile(fatal, "AndroidRuntime: FATAL EXCEPTION: main\n");
  await assert.rejects(
    assertNoFatalLogs({ logPath: fatal, outputPath: path.join(root, "fatal.json") }),
    /Fatal Android log entries detected/,
  );
});
