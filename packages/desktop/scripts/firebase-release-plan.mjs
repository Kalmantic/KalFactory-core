import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { extractFile } from "@electron/asar";
import { stringify } from "yaml";
import distributionContract from "../../../scripts/distribution.cjs";

const { assertOfficialDistribution } = distributionContract;

const OFFICIAL_DISTRIBUTION = "official";
const OFFICIAL_PRODUCT_NAME = "KalFactory R Edition";
const OFFICIAL_RENDERER_DISTRIBUTION = Object.freeze({
  schemaVersion: 1,
  id: OFFICIAL_DISTRIBUTION,
  productName: OFFICIAL_PRODUCT_NAME,
  officialAccount: true,
  officialUpdater: true,
});

const execFileAsync = promisify(execFile);

export const FIREBASE_RELEASE_PROJECT = "jusfactory-e5112";
export const FIREBASE_RELEASE_BUCKET = "jusfactory-e5112.firebasestorage.app";
export const FIREBASE_RELEASE_ROOT = "desktop-updates";
export const FIREBASE_RELEASE_TEAM_ID = "W9YFTLP24W";
export const FIREBASE_RELEASE_BUNDLE_ID = "app.openfactory.desktop";
export const FIREBASE_RELEASE_ARCHES = ["arm64"];
export const FIREBASE_RELEASE_KINDS = ["zip", "dmg"];

const RELEASE_PLAN_ARGUMENTS = new Set([
  "release-dir",
  "channel",
  "version",
  "release-date",
  "rollout-hours",
  "out",
]);

function requiredArtifactName(version, arch, kind) {
  return `KalFactory-${version}-${arch}.${kind}`;
}

function channelDescriptor(channel) {
  if (channel === "stable") {
    return { storageChannel: "latest", manifestName: "latest-mac.yml" };
  }
  if (channel === "beta") {
    return { storageChannel: "beta", manifestName: "beta-mac.yml" };
  }
  throw new Error(`Unsupported release channel: ${channel}`);
}

function assertReleaseInput({ version, releaseDate, rolloutHours }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  if (new Date(releaseDate).toISOString() !== releaseDate) {
    throw new Error(`Invalid release date: ${releaseDate}`);
  }
  if (!Number.isFinite(rolloutHours) || rolloutHours < 0) {
    throw new Error(`Invalid rollout hours: ${rolloutHours}`);
  }
}

function assertPrepareInput(input) {
  if (input.distribution !== OFFICIAL_DISTRIBUTION) {
    throw new Error('Release preparation requires distribution: "official"');
  }
  if (typeof input.releaseDir !== "string" || input.releaseDir.trim().length === 0) {
    throw new Error("Release directory is required");
  }
  if (
    input.outputDir !== undefined &&
    (typeof input.outputDir !== "string" || input.outputDir.trim().length === 0)
  ) {
    throw new Error("Output directory must be a non-empty path");
  }
  channelDescriptor(input.channel);
  assertReleaseInput(input);
}

export function officialPackageVerificationErrors(verification) {
  const errors = [];
  if (verification?.distribution !== OFFICIAL_DISTRIBUTION) {
    errors.push("Packaged distribution marker is not official");
  }
  if (verification?.productName !== OFFICIAL_PRODUCT_NAME) {
    errors.push("Packaged product name is not KalFactory");
  }
  if (!isDeepStrictEqual(verification?.rendererDistribution, OFFICIAL_RENDERER_DISTRIBUTION)) {
    errors.push("Renderer distribution marker is not the exact official profile");
  }
  const protocolSchemes = Array.isArray(verification?.protocolSchemes)
    ? [...verification.protocolSchemes].sort()
    : [];
  if (JSON.stringify(protocolSchemes) !== JSON.stringify(["openfactory", "openkals"])) {
    errors.push("Packaged protocols are not the exact official protocol set");
  }
  return errors;
}

function validSha512(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(value)) return false;
  return Buffer.from(value, "base64").length === 64;
}

function indexArtifacts(artifacts) {
  const observations = new Map();
  for (const artifact of artifacts) {
    if (
      !FIREBASE_RELEASE_ARCHES.includes(artifact.arch) ||
      !FIREBASE_RELEASE_KINDS.includes(artifact.kind)
    ) {
      throw new Error(`Unsupported release artifact: ${artifact.arch}:${artifact.kind}`);
    }
    const key = `${artifact.arch}:${artifact.kind}`;
    if (observations.has(key)) throw new Error(`Duplicate release artifact: ${key}`);
    observations.set(key, artifact);
  }
  return observations;
}

function compileArtifact({ artifact, arch, kind, expectedName, releaseDir, version }) {
  const resolvedLocalPath = path.resolve(artifact.localPath);
  const errors = [
    ...(artifact.verification?.errors ?? []),
    ...officialPackageVerificationErrors(artifact.verification),
  ];
  if (artifact.fileName !== expectedName) errors.push(`Expected filename ${expectedName}`);
  if (path.dirname(resolvedLocalPath) !== releaseDir) {
    errors.push("Artifact is outside the explicit release directory");
  }
  if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0) {
    errors.push("Artifact size must be a positive safe integer");
  }
  if (!validSha512(artifact.sha512)) errors.push("Artifact SHA-512 is invalid");
  if (artifact.verification?.ok !== true) errors.push("Artifact verification did not pass");

  return {
    errors: [...new Set(errors)],
    compiled: {
      arch,
      kind,
      fileName: artifact.fileName,
      localPath: resolvedLocalPath,
      objectPath: `${FIREBASE_RELEASE_ROOT}/releases/${version}/darwin/${arch}/${expectedName}`,
      contentType: kind === "zip" ? "application/zip" : "application/x-apple-diskimage",
      size: artifact.size,
      sha512: artifact.sha512,
      verification: artifact.verification,
    },
  };
}

/**
 * Pure release-plan compiler. Callers supply observations produced by local
 * artifact inspection; this function never reads, copies, or uploads bytes.
 */
export function buildFirebaseReleasePlan(input) {
  if (input.distribution !== OFFICIAL_DISTRIBUTION) {
    throw new Error('Release plan requires distribution: "official"');
  }
  const releaseDir = path.resolve(input.releaseDir);
  const { storageChannel, manifestName } = channelDescriptor(input.channel);
  assertReleaseInput(input);

  const observations = indexArtifacts(input.artifacts);

  const missing = [];
  const invalid = [];
  const artifacts = [];
  for (const arch of FIREBASE_RELEASE_ARCHES) {
    for (const kind of FIREBASE_RELEASE_KINDS) {
      const key = `${arch}:${kind}`;
      const expectedName = requiredArtifactName(input.version, arch, kind);
      const artifact = observations.get(key);
      if (!artifact) {
        missing.push(expectedName);
        continue;
      }

      const { compiled, errors } = compileArtifact({
        artifact,
        arch,
        kind,
        expectedName,
        releaseDir,
        version: input.version,
      });
      artifacts.push(compiled);
      if (errors.length > 0) invalid.push({ artifact: expectedName, errors });
    }
  }

  const publishable = missing.length === 0 && invalid.length === 0;
  const zipFiles = artifacts.filter((artifact) => artifact.kind === "zip");
  const primary = zipFiles.find((artifact) => artifact.arch === "arm64") ?? zipFiles[0];
  const manifest = publishable
    ? {
        version: input.version,
        files: artifacts.map((artifact) => ({
          url: artifact.objectPath,
          sha512: artifact.sha512,
          size: artifact.size,
        })),
        path: primary.objectPath,
        sha512: primary.sha512,
        releaseDate: input.releaseDate,
        rolloutHours: input.rolloutHours,
      }
    : null;

  return {
    schemaVersion: 2,
    distribution: OFFICIAL_DISTRIBUTION,
    project: FIREBASE_RELEASE_PROJECT,
    bucket: FIREBASE_RELEASE_BUCKET,
    objectRoot: FIREBASE_RELEASE_ROOT,
    channel: input.channel,
    storageChannel,
    version: input.version,
    releaseDate: input.releaseDate,
    rolloutHours: input.rolloutHours,
    releaseDir,
    publishable,
    missing,
    invalid,
    artifacts,
    channelManifest: manifest
      ? {
          objectPath: `${FIREBASE_RELEASE_ROOT}/channels/${storageChannel}/${manifestName}`,
          manifest,
        }
      : null,
    publishOrder: manifest ? ["immutable_artifacts", "channel_manifest"] : [],
  };
}

async function sha512File(filePath) {
  const hash = createHash("sha512");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("base64");
}

async function run(command, args) {
  const result = await execFileAsync(command, args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
}

export function assertExpectedMachArchitecture(expectedArch, lipoOutput) {
  if (!FIREBASE_RELEASE_ARCHES.includes(expectedArch)) {
    throw new Error(`Unsupported executable architecture: ${expectedArch}`);
  }
  const archs = lipoOutput.trim().split(/\s+/).filter(Boolean);
  const expectedMachArch = expectedArch === "x64" ? "x86_64" : expectedArch;
  if (archs.length !== 1 || archs[0] !== expectedMachArch) {
    throw new Error(`expected ${expectedMachArch}, found ${archs.join(", ") || "none"}`);
  }
}

async function inspectDeveloperIdSignature(targetPath, { requireRuntime }) {
  await run("codesign", ["--verify", "--strict", "--verbose=2", targetPath]);
  const details = await run("codesign", ["-d", "--verbose=4", targetPath]);
  if (!details.includes(`TeamIdentifier=${FIREBASE_RELEASE_TEAM_ID}`)) {
    throw new Error(`expected team ${FIREBASE_RELEASE_TEAM_ID}`);
  }
  if (!details.includes("Authority=Developer ID Application:")) {
    throw new Error("Developer ID Application authority is missing");
  }
  if (requireRuntime && !/flags=.*\bruntime\b/.test(details)) {
    throw new Error("hardened runtime is missing");
  }
  return details;
}

async function inspectAppBundle(appPath, expectedVersion, expectedArch) {
  const outputs = [];
  const errors = [];
  const attempt = async (label, operation) => {
    try {
      outputs.push(await operation());
    } catch (error) {
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let bundleId = null;
  let bundleVersion = null;
  let bundleExecutable = null;
  let distribution = null;
  let productName = null;
  let rendererDistribution = null;
  let protocolSchemes = null;
  const infoPlistPath = path.join(appPath, "Contents", "Info.plist");
  await attempt("bundle identifier", async () => {
    bundleId = (
      await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", infoPlistPath])
    ).trim();
    if (bundleId !== FIREBASE_RELEASE_BUNDLE_ID) throw new Error(`found ${bundleId}`);
    return bundleId;
  });
  await attempt("bundle version", async () => {
    bundleVersion = (
      await run("/usr/libexec/PlistBuddy", [
        "-c",
        "Print :CFBundleShortVersionString",
        infoPlistPath,
      ])
    ).trim();
    if (bundleVersion !== expectedVersion) throw new Error(`found ${bundleVersion}`);
    return bundleVersion;
  });
  await attempt("executable architecture", async () => {
    bundleExecutable = (
      await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", infoPlistPath])
    ).trim();
    if (!bundleExecutable || path.basename(bundleExecutable) !== bundleExecutable) {
      throw new Error("CFBundleExecutable is invalid");
    }
    const archOutput = await run("lipo", [
      "-archs",
      path.join(appPath, "Contents", "MacOS", bundleExecutable),
    ]);
    assertExpectedMachArchitecture(expectedArch, archOutput);
    return archOutput.trim();
  });
  await attempt("distribution identity", async () => {
    const packageJson = JSON.parse(
      extractFile(path.join(appPath, "Contents", "Resources", "app.asar"), "package.json").toString(
        "utf8",
      ),
    );
    distribution = packageJson.openkalsDistribution ?? null;
    productName = (
      await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleName", infoPlistPath])
    ).trim();
    rendererDistribution = JSON.parse(
      await readFile(
        path.join(appPath, "Contents", "Resources", "app-dist", "distribution.json"),
        "utf8",
      ),
    );
    protocolSchemes = JSON.parse(
      await run("plutil", ["-extract", "CFBundleURLTypes", "json", "-o", "-", infoPlistPath]),
    )
      .flatMap((entry) => entry.CFBundleURLSchemes ?? [])
      .sort();
    const identityErrors = officialPackageVerificationErrors({
      distribution,
      productName,
      rendererDistribution,
      protocolSchemes,
    });
    if (identityErrors.length > 0) throw new Error(identityErrors.join("; "));
    return JSON.stringify({ distribution, productName, rendererDistribution, protocolSchemes });
  });
  await attempt("code signature", () =>
    run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]),
  );
  await attempt("Developer ID identity", async () => {
    return inspectDeveloperIdSignature(appPath, { requireRuntime: true });
  });
  await attempt("Gatekeeper assessment", () =>
    run("spctl", ["--assess", "--type", "execute", "--verbose=4", appPath]),
  );
  await attempt("notarization staple", () => run("xcrun", ["stapler", "validate", appPath]));

  return {
    ok: errors.length === 0,
    errors,
    bundleId,
    bundleVersion,
    bundleExecutable,
    distribution,
    productName,
    rendererDistribution,
    protocolSchemes,
    expectedArch,
    checks: outputs.length,
  };
}

async function inspectZip(filePath, version, arch) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "openfactory-release-zip-"));
  try {
    await run("ditto", ["-x", "-k", filePath, temp]);
    const appPath = path.join(temp, "KalFactory R Edition.app");
    await access(appPath);
    return await inspectAppBundle(appPath, version, arch);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function inspectDmg(filePath, version, arch) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "openfactory-release-dmg-"));
  const mountPoint = path.join(temp, "mount");
  let mounted = false;
  const errors = [];
  let result;
  try {
    await run("hdiutil", ["verify", filePath]);
    await run("spctl", [
      "--assess",
      "--type",
      "open",
      "--context",
      "context:primary-signature",
      "--verbose=4",
      filePath,
    ]);
    await inspectDeveloperIdSignature(filePath, { requireRuntime: false });
    await run("xcrun", ["stapler", "validate", filePath]);
    await mkdir(mountPoint);
    await run("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mountPoint, filePath]);
    mounted = true;
    const app = await inspectAppBundle(
      path.join(mountPoint, "KalFactory R Edition.app"),
      version,
      arch,
    );
    errors.push(...app.errors);
    result = { ...app, ok: errors.length === 0, errors };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    result = { ok: false, errors, bundleId: null, bundleVersion: null, checks: 0 };
  }

  if (mounted) {
    try {
      await run("hdiutil", ["detach", mountPoint]);
    } catch (error) {
      throw new Error(
        `Failed to detach validated DMG at ${mountPoint}; retained ${temp} for manual recovery`,
        { cause: error },
      );
    }
  }
  await rm(temp, { recursive: true, force: true });
  return result;
}

export async function inspectFirebaseReleaseArtifacts({ releaseDir, version }) {
  const resolvedReleaseDir = path.resolve(releaseDir);
  const artifacts = [];
  for (const arch of FIREBASE_RELEASE_ARCHES) {
    for (const kind of FIREBASE_RELEASE_KINDS) {
      const fileName = requiredArtifactName(version, arch, kind);
      const localPath = path.join(resolvedReleaseDir, fileName);
      let info;
      try {
        info = await lstat(localPath);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          continue;
        }
        throw error;
      }
      if (!info.isFile() || info.isSymbolicLink()) {
        artifacts.push({
          arch,
          kind,
          fileName,
          localPath,
          size: info.size,
          sha512: "",
          verification: { ok: false, errors: ["Artifact must be a regular non-symlink file"] },
        });
        continue;
      }

      let verification;
      try {
        verification =
          kind === "zip"
            ? await inspectZip(localPath, version, arch)
            : await inspectDmg(localPath, version, arch);
      } catch (error) {
        verification = {
          ok: false,
          errors: [error instanceof Error ? error.message : String(error)],
          bundleId: null,
          bundleVersion: null,
          checks: 0,
        };
      }
      artifacts.push({
        arch,
        kind,
        fileName,
        localPath,
        size: (await stat(localPath)).size,
        sha512: await sha512File(localPath),
        verification,
      });
    }
  }
  return artifacts;
}

export function parseFirebaseReleasePlanArgs(argv, environment = process.env) {
  assertOfficialDistribution(environment, "Official update plan");
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith("--") || value === undefined) {
      throw new Error(
        "Usage: firebase-release-plan.mjs --release-dir <dir> --channel <stable|beta> [--version <version>] [--release-date <ISO>] [--rollout-hours <hours>] [--out <dir>]",
      );
    }
    const key = name.slice(2);
    if (!RELEASE_PLAN_ARGUMENTS.has(key)) throw new Error(`Unknown argument: ${name}`);
    if (values.has(key)) throw new Error(`Duplicate argument: ${name}`);
    if (value.startsWith("--")) throw new Error(`Missing value for argument: ${name}`);
    values.set(key, value);
  }
  return values;
}

export async function prepareFirebaseReleasePlan(input) {
  assertPrepareInput(input);
  const artifacts = await inspectFirebaseReleaseArtifacts(input);
  const plan = buildFirebaseReleasePlan({ ...input, artifacts });
  const outputDir = path.resolve(
    input.outputDir ??
      path.join(input.releaseDir, `firebase-release-plan-${input.version}-${input.channel}`),
  );
  await mkdir(outputDir);
  await writeFile(path.join(outputDir, "publish-plan.json"), `${JSON.stringify(plan, null, 2)}\n`, {
    flag: "wx",
  });
  if (plan.channelManifest) {
    const manifestPath = path.join(outputDir, "pending-channel", plan.channelManifest.objectPath);
    await mkdir(path.dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, stringify(plan.channelManifest.manifest, { lineWidth: 0 }), {
      flag: "wx",
    });
  }
  return { plan, outputDir };
}

async function main() {
  const args = parseFirebaseReleasePlanArgs(process.argv.slice(2));
  const releaseDir = args.get("release-dir");
  const channel = args.get("channel");
  if (!releaseDir || !channel) throw new Error("--release-dir and --channel are required");
  const desktopPackage = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const result = await prepareFirebaseReleasePlan({
    distribution: OFFICIAL_DISTRIBUTION,
    releaseDir,
    outputDir: args.get("out"),
    channel,
    version: args.get("version") ?? desktopPackage.version,
    releaseDate: args.get("release-date") ?? new Date().toISOString(),
    rolloutHours: Number(args.get("rollout-hours") ?? (channel === "stable" ? 36 : 0)),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        outputDir: result.outputDir,
        publishable: result.plan.publishable,
        missing: result.plan.missing,
        invalid: result.plan.invalid,
      },
      null,
      2,
    )}\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
