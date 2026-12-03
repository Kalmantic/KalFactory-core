import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { parse } from "yaml";
import {
  buildFirebaseReleasePlan,
  FIREBASE_RELEASE_ARCHES,
  FIREBASE_RELEASE_BUNDLE_ID,
  FIREBASE_RELEASE_BUCKET,
  FIREBASE_RELEASE_KINDS,
  FIREBASE_RELEASE_PROJECT,
  FIREBASE_RELEASE_ROOT,
} from "./firebase-release-plan.mjs";
import distributionContract from "../../../scripts/distribution.cjs";

const { assertOfficialDistribution } = distributionContract;

const execFileAsync = promisify(execFile);
const REQUIRED_RELEASE_ARTIFACTS = FIREBASE_RELEASE_ARCHES.length * FIREBASE_RELEASE_KINDS.length;
// COMPAT(mac-x64-channel): live channel still has dual-arch manifests until the first arm64-only publish.
const LEGACY_MAC_CHANNEL_FILES = 4;
const PLAN_MAX_BYTES = 1024 * 1024;
const MANIFEST_MAX_BYTES = 128 * 1024;
const ARTIFACT_CACHE_CONTROL = "no-store";
const MANIFEST_CACHE_CONTROL = "no-store";
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function assertCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function readBounded(filePath, maximumBytes, label) {
  const info = await lstat(filePath);
  assertCondition(info.isFile() && !info.isSymbolicLink(), `${label} must be a regular file`);
  assertCondition(info.size <= maximumBytes, `${label} exceeds ${maximumBytes} bytes`);
  return readFile(filePath);
}

async function hashFile(filePath) {
  const sha512 = createHash("sha512");
  const md5 = createHash("md5");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      sha512.update(chunk);
      md5.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return { sha512: sha512.digest("base64"), md5: md5.digest("base64") };
}

function sha512Hex(base64Value) {
  return Buffer.from(base64Value, "base64").toString("hex");
}

function parseVersion(version) {
  const match = VERSION_PATTERN.exec(version);
  assertCondition(match, `Invalid release version: ${version}`);
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? [],
  };
}

export function compareReleaseVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < a.numbers.length; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0;
    return a.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined || rightPart === undefined) return leftPart === undefined ? -1 : 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) return Number(leftPart) < Number(rightPart) ? -1 : 1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function expectedArtifactMetadata(artifact) {
  return {
    distribution: "official",
    sha512: sha512Hex(artifact.sha512),
    releaseVersion: artifact.verification.bundleVersion,
    architecture: artifact.arch,
    artifactKind: artifact.kind,
  };
}

function expectedManifestMetadata(plan, sha512) {
  return {
    distribution: plan.distribution,
    sha512: sha512Hex(sha512),
    releaseVersion: plan.version,
    channel: plan.storageChannel,
  };
}

function exactObjectKeys(value, keys) {
  return isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
}

function validateChannelManifest(value) {
  assertCondition(
    value && typeof value === "object" && !Array.isArray(value),
    "Remote channel manifest is invalid",
  );
  assertCondition(
    exactObjectKeys(value, ["version", "files", "path", "sha512", "releaseDate", "rolloutHours"]),
    "Remote channel manifest has unexpected fields",
  );
  parseVersion(value.version);
  assertCondition(
    Array.isArray(value.files) &&
      (value.files.length === REQUIRED_RELEASE_ARTIFACTS ||
        value.files.length === LEGACY_MAC_CHANNEL_FILES),
    "Remote files are invalid",
  );
  const kinds = new Set();
  for (const file of value.files) {
    assertCondition(
      file && typeof file === "object" && exactObjectKeys(file, ["url", "sha512", "size"]),
      "Remote file entry is invalid",
    );
    assertCondition(
      typeof file.sha512 === "string" && Buffer.from(file.sha512, "base64").length === 64,
      "Remote file SHA-512 is invalid",
    );
    assertCondition(
      Number.isSafeInteger(file.size) && file.size > 0,
      "Remote file size is invalid",
    );
    const escapedVersion = value.version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(
      `^${FIREBASE_RELEASE_ROOT}/releases/${escapedVersion}/darwin/(arm64|x64)/[^/]+\\.(zip|dmg)$`,
    ).exec(file.url);
    assertCondition(match, "Remote file path is invalid");
    kinds.add(`${match[1]}:${match[2]}`);
  }
  assertCondition(
    kinds.size === value.files.length,
    "Remote manifest must contain one artifact of each kind",
  );
  if (value.files.length === REQUIRED_RELEASE_ARTIFACTS) {
    for (const arch of FIREBASE_RELEASE_ARCHES) {
      for (const kind of FIREBASE_RELEASE_KINDS) {
        assertCondition(
          kinds.has(`${arch}:${kind}`),
          "Remote manifest must contain one artifact of each kind",
        );
      }
    }
  }
  const primary = value.files.find(
    (file) => file.url.includes("/arm64/") && file.url.endsWith(".zip"),
  );
  assertCondition(
    primary && value.path === primary.url && value.sha512 === primary.sha512,
    "Remote primary artifact is invalid",
  );
  assertCondition(
    typeof value.releaseDate === "string" &&
      new Date(value.releaseDate).toISOString() === value.releaseDate,
    "Remote release date is invalid",
  );
  assertCondition(
    Number.isFinite(value.rolloutHours) && value.rolloutHours >= 0,
    "Remote rollout hours are invalid",
  );
  return value;
}

function assertRemoteMatches(remote, expected) {
  assertCondition(
    remote.size === expected.size,
    `Existing object size differs: ${expected.objectPath}`,
  );
  assertCondition(
    remote.md5Hash === expected.md5,
    `Existing object MD5 differs: ${expected.objectPath}`,
  );
  assertCondition(
    remote.contentType === expected.contentType,
    `Existing object content type differs: ${expected.objectPath}`,
  );
  assertCondition(
    remote.cacheControl === expected.cacheControl,
    `Existing object cache policy differs: ${expected.objectPath}`,
  );
  assertCondition(
    isDeepStrictEqual(remote.metadata, expected.metadata),
    `Existing object metadata differs: ${expected.objectPath}`,
  );
}

async function validateLocalPlan(planPath) {
  const resolvedPlanPath = path.resolve(planPath);
  const plan = JSON.parse(
    (await readBounded(resolvedPlanPath, PLAN_MAX_BYTES, "Publish plan")).toString("utf8"),
  );
  assertCondition(plan.schemaVersion === 2, "Publish plan schema version is not supported");
  assertCondition(plan.distribution === "official", "Publish plan distribution is not official");
  assertCondition(plan.project === FIREBASE_RELEASE_PROJECT, "Publish plan project is not allowed");
  assertCondition(plan.bucket === FIREBASE_RELEASE_BUCKET, "Publish plan bucket is not allowed");
  assertCondition(
    plan.objectRoot === FIREBASE_RELEASE_ROOT,
    "Publish plan object root is not allowed",
  );
  assertCondition(plan.publishable === true, "Publish plan is not publishable");
  assertCondition(
    Array.isArray(plan.artifacts) && plan.artifacts.length === REQUIRED_RELEASE_ARTIFACTS,
    "Publish plan artifacts are incomplete",
  );
  assertCondition(plan.channelManifest, "Publish plan has no channel manifest");

  const artifacts = [];
  for (const artifact of plan.artifacts) {
    assertCondition(
      artifact.verification?.ok === true &&
        Array.isArray(artifact.verification.errors) &&
        artifact.verification.errors.length === 0 &&
        artifact.verification.bundleId === FIREBASE_RELEASE_BUNDLE_ID &&
        artifact.verification.bundleVersion === plan.version &&
        artifact.verification.expectedArch === artifact.arch &&
        typeof artifact.verification.bundleExecutable === "string" &&
        artifact.verification.bundleExecutable.length > 0,
      `Artifact verification receipt is invalid: ${artifact.fileName}`,
    );
    const localPath = path.resolve(artifact.localPath);
    const info = await lstat(localPath);
    assertCondition(
      info.isFile() && !info.isSymbolicLink(),
      `Artifact is not a regular file: ${artifact.fileName}`,
    );
    const hashes = await hashFile(localPath);
    assertCondition(info.size === artifact.size, `Artifact size changed: ${artifact.fileName}`);
    assertCondition(
      hashes.sha512 === artifact.sha512,
      `Artifact SHA-512 changed: ${artifact.fileName}`,
    );
    artifacts.push({
      ...artifact,
      localPath,
      size: info.size,
      sha512: hashes.sha512,
      md5: hashes.md5,
    });
  }

  const rebuilt = buildFirebaseReleasePlan({
    distribution: plan.distribution,
    releaseDir: plan.releaseDir,
    channel: plan.channel,
    version: plan.version,
    releaseDate: plan.releaseDate,
    rolloutHours: plan.rolloutHours,
    artifacts,
  });
  assertCondition(
    isDeepStrictEqual(plan, JSON.parse(JSON.stringify(rebuilt))),
    "Publish plan does not match its rebuilt release plan",
  );

  const manifestPath = path.join(
    path.dirname(resolvedPlanPath),
    "pending-channel",
    plan.channelManifest.objectPath,
  );
  const manifestBytes = await readBounded(manifestPath, MANIFEST_MAX_BYTES, "Channel manifest");
  const manifest = validateChannelManifest(parse(manifestBytes.toString("utf8")));
  assertCondition(
    isDeepStrictEqual(manifest, rebuilt.channelManifest.manifest),
    "Channel manifest does not exactly match the rebuilt plan",
  );
  const manifestHashes = {
    sha512: createHash("sha512").update(manifestBytes).digest("base64"),
    md5: createHash("md5").update(manifestBytes).digest("base64"),
  };
  return { plan, artifacts, manifestPath, manifestBytes, manifestHashes };
}

function artifactAction(artifact) {
  return {
    kind: "artifact",
    localPath: artifact.localPath,
    objectPath: artifact.objectPath,
    ifGenerationMatch: "0",
    size: artifact.size,
    md5: artifact.md5,
    contentType: artifact.contentType,
    cacheControl: ARTIFACT_CACHE_CONTROL,
    metadata: expectedArtifactMetadata(artifact),
  };
}

function manifestAction(local) {
  return {
    kind: "channel_manifest",
    localPath: local.manifestPath,
    objectPath: local.plan.channelManifest.objectPath,
    ifGenerationMatch: null,
    size: local.manifestBytes.length,
    md5: local.manifestHashes.md5,
    contentType: "application/yaml",
    cacheControl: MANIFEST_CACHE_CONTROL,
    metadata: expectedManifestMetadata(local.plan, local.manifestHashes.sha512),
  };
}

export async function runFirebaseReleasePublish({
  distribution,
  planPath,
  publish = false,
  transport,
}) {
  assertCondition(
    distribution === "official",
    'Release publication requires distribution: "official"',
  );
  const local = await validateLocalPlan(planPath);
  const artifactActions = local.artifacts.map(artifactAction);
  const channelAction = manifestAction(local);
  if (!publish) {
    return {
      published: false,
      dryRun: true,
      project: local.plan.project,
      bucket: local.plan.bucket,
      channel: local.plan.channel,
      version: local.plan.version,
      actions: [...artifactActions, channelAction].map(
        ({ localPath: _localPath, ...action }) => action,
      ),
    };
  }
  assertCondition(transport, "A publisher transport is required with --publish");

  const missingArtifacts = [];
  for (const action of artifactActions) {
    const remote = await transport.describeObject(action.objectPath);
    if (!remote) missingArtifacts.push(action);
    else assertRemoteMatches(remote, action);
  }

  const remoteChannel = await transport.describeObject(channelAction.objectPath);
  let channelGeneration = "0";
  let channelAlreadyCurrent = false;
  if (remoteChannel) {
    assertCondition(
      Number.isSafeInteger(remoteChannel.size) && remoteChannel.size <= MANIFEST_MAX_BYTES,
      "Remote channel manifest is too large",
    );
    assertCondition(
      typeof remoteChannel.generation === "string",
      "Remote channel generation is invalid",
    );
    const currentBytes = await transport.readObject({
      objectPath: channelAction.objectPath,
      generation: remoteChannel.generation,
      maximumBytes: MANIFEST_MAX_BYTES,
    });
    const current = validateChannelManifest(parse(Buffer.from(currentBytes).toString("utf8")));
    const comparison = compareReleaseVersions(local.plan.version, current.version);
    assertCondition(
      comparison >= 0,
      `Refusing release downgrade from ${current.version} to ${local.plan.version}`,
    );
    if (comparison === 0) {
      assertRemoteMatches(remoteChannel, channelAction);
      assertCondition(
        isDeepStrictEqual(current, local.plan.channelManifest.manifest),
        `Version ${local.plan.version} already has different channel bytes`,
      );
      assertCondition(
        Buffer.from(currentBytes).equals(local.manifestBytes),
        `Version ${local.plan.version} already has different raw channel bytes`,
      );
      channelAlreadyCurrent = true;
    }
    channelGeneration = remoteChannel.generation;
  }

  const uploaded = [];
  for (const action of missingArtifacts) {
    const remote = await transport.uploadObject(action);
    assertRemoteMatches(remote, action);
    uploaded.push(action.objectPath);
  }

  let channelResult = remoteChannel;
  if (!channelAlreadyCurrent) {
    channelAction.ifGenerationMatch = channelGeneration;
    channelResult = await transport.uploadObject(channelAction);
    assertRemoteMatches(channelResult, channelAction);
    uploaded.push(channelAction.objectPath);
  }

  return {
    published: true,
    dryRun: false,
    project: local.plan.project,
    bucket: local.plan.bucket,
    channel: local.plan.channel,
    version: local.plan.version,
    uploaded,
    channelGeneration: channelResult?.generation ?? channelGeneration,
    alreadyPublished: uploaded.length === 0,
  };
}

const PUBLISHER_SERVICE_ACCOUNT =
  "openfactory-release-publisher@jusfactory-e5112.iam.gserviceaccount.com";
const STORAGE_API_ORIGIN = "https://storage.googleapis.com";
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;

function assertObjectPath(objectPath) {
  const components = typeof objectPath === "string" ? objectPath.split("/") : [];
  assertCondition(
    typeof objectPath === "string" &&
      components.length > 1 &&
      components[0] === FIREBASE_RELEASE_ROOT &&
      components.every(
        (component) => component.length > 0 && component !== "." && component !== "..",
      ) &&
      !objectPath.includes("\\") &&
      ![...objectPath].some(
        (character) => character.codePointAt(0) < 32 || character === "?" || character === "#",
      ),
    "Object path is invalid",
  );
}

function objectUrl(objectPath, { media = false, query = {} } = {}) {
  assertObjectPath(objectPath);
  const url = new URL(
    `${media ? "/download/storage/v1" : "/storage/v1"}/b/${encodeURIComponent(FIREBASE_RELEASE_BUCKET)}/o/${encodeURIComponent(objectPath)}`,
    STORAGE_API_ORIGIN,
  );
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}

function assertStringMap(value, label) {
  assertCondition(
    value && typeof value === "object" && !Array.isArray(value),
    `${label} is invalid`,
  );
  for (const [key, entry] of Object.entries(value)) {
    assertCondition(typeof key === "string" && typeof entry === "string", `${label} is invalid`);
  }
  return value;
}

function parseRemoteMetadata(value, objectPath) {
  assertCondition(
    value && typeof value === "object" && !Array.isArray(value),
    "Remote object is invalid",
  );
  assertCondition(value.name === objectPath, `Remote object name is invalid: ${objectPath}`);
  assertCondition(
    typeof value.generation === "string" && /^[1-9]\d*$/.test(value.generation),
    `Remote object generation is invalid: ${objectPath}`,
  );
  const size = Number(value.size);
  assertCondition(
    Number.isSafeInteger(size) && size >= 0,
    `Remote object size is invalid: ${objectPath}`,
  );
  return {
    generation: value.generation,
    size,
    md5Hash: typeof value.md5Hash === "string" ? value.md5Hash : null,
    contentType: typeof value.contentType === "string" ? value.contentType : null,
    cacheControl: typeof value.cacheControl === "string" ? value.cacheControl : null,
    metadata: assertStringMap(value.metadata ?? {}, "Remote object metadata"),
  };
}

async function runGcloud(args, timeoutMs) {
  return execFileAsync("gcloud", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: timeoutMs,
  });
}

function sanitizedError(operation, status) {
  const error = new Error(`${operation} failed${status === undefined ? "" : ` (${status})`}`);
  if (status !== undefined) error.httpStatus = status;
  return error;
}

async function discardResponse(response) {
  try {
    await response.body?.cancel();
  } catch {
    // The request has already failed or completed; there is nothing left to consume.
  }
}

async function boundedJson(response, maximumBytes, label, signal) {
  const bytes = await boundedResponseBytes(response, maximumBytes, label, signal);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`${label} is invalid JSON`);
  }
}

async function boundedResponseBytes(response, maximumBytes, label, signal) {
  assertCondition(
    Number.isSafeInteger(maximumBytes) && maximumBytes > 0 && maximumBytes <= MANIFEST_MAX_BYTES,
    `${label} byte limit is invalid`,
  );
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const valid = /^\d+$/.test(contentLength) && Number(contentLength) <= maximumBytes;
    if (!valid) {
      await discardResponse(response);
      throw new Error(`${label} exceeds ${maximumBytes} bytes`);
    }
  }
  if (!response.body) throw new Error(`${label} has no body`);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  const abort = () => void reader.cancel();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) throw new Error(`${label} exceeds ${maximumBytes} bytes`);
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    if (length > maximumBytes || signal?.aborted) await reader.cancel();
  }
  return Buffer.concat(chunks, length);
}

async function withTimeout(request, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(sanitizedError("Storage request timed out"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([request(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function assertUploadLocation(location) {
  let url;
  try {
    url = new URL(location);
  } catch {
    throw new Error("Storage upload location is invalid");
  }
  assertCondition(
    url.origin === STORAGE_API_ORIGIN &&
      !url.hash &&
      !url.username &&
      !url.password &&
      url.pathname === `/upload/storage/v1/b/${encodeURIComponent(FIREBASE_RELEASE_BUCKET)}/o` &&
      typeof url.searchParams.get("upload_id") === "string" &&
      url.searchParams.get("upload_id").length > 0,
    "Storage upload location is invalid",
  );
  return url;
}

async function openArtifactStream(action) {
  const before = await lstat(action.localPath);
  assertCondition(
    before.isFile() && !before.isSymbolicLink(),
    `Artifact is not a regular file: ${action.objectPath}`,
  );
  const handle = await open(action.localPath, "r");
  try {
    const after = await handle.stat();
    assertCondition(
      after.isFile() &&
        after.dev === before.dev &&
        after.ino === before.ino &&
        after.size === action.size,
      `Artifact changed before upload: ${action.objectPath}`,
    );
    return { handle, stream: handle.createReadStream({ autoClose: false }) };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function createGcsPublisherTransport({
  runCommand = runGcloud,
  request = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
  uploadTimeoutMs = UPLOAD_TIMEOUT_MS,
} = {}) {
  const accessToken = async () => {
    let result;
    try {
      result = await withTimeout(
        () =>
          runCommand(
            [
              "auth",
              "print-access-token",
              `--impersonate-service-account=${PUBLISHER_SERVICE_ACCOUNT}`,
              `--project=${FIREBASE_RELEASE_PROJECT}`,
              "--quiet",
            ],
            timeoutMs,
          ),
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "Storage request timed out") throw error;
      throw sanitizedError("Publisher authentication");
    }
    assertCondition(result && typeof result.stdout === "string", "Publisher authentication failed");
    const token = result.stdout.trim();
    assertCondition(token.length > 0 && !/\s/.test(token), "Publisher authentication failed");
    return token;
  };

  const authorizedRequest = async (url, options, consume, deadlineMs = timeoutMs) => {
    const token = await accessToken();
    return withTimeout(async (signal) => {
      let response;
      try {
        response = await request(url, {
          ...options,
          signal,
          redirect: "error",
          headers: { ...options.headers, authorization: `Bearer ${token}` },
        });
      } catch {
        throw sanitizedError("Storage request");
      }
      return consume(response, signal);
    }, deadlineMs);
  };

  const describeObject = async (objectPath) => {
    return authorizedRequest(
      objectUrl(objectPath, {
        query: { fields: "name,generation,size,md5Hash,contentType,cacheControl,metadata" },
      }),
      { method: "GET", headers: {} },
      async (response, signal) => {
        if (response.status === 404) {
          await discardResponse(response);
          return null;
        }
        if (response.status !== 200) {
          await discardResponse(response);
          throw sanitizedError("Storage object lookup", response.status);
        }
        return parseRemoteMetadata(
          await boundedJson(response, MANIFEST_MAX_BYTES, "Storage object metadata", signal),
          objectPath,
        );
      },
    );
  };

  return {
    describeObject,
    async readObject({ objectPath, generation, maximumBytes }) {
      assertCondition(
        Number.isSafeInteger(maximumBytes) &&
          maximumBytes > 0 &&
          maximumBytes <= MANIFEST_MAX_BYTES,
        "Remote channel manifest byte limit is invalid",
      );
      assertCondition(
        typeof generation === "string" && /^[1-9]\d*$/.test(generation),
        "Remote channel generation is invalid",
      );
      return authorizedRequest(
        objectUrl(objectPath, {
          media: true,
          query: { alt: "media", generation, ifGenerationMatch: generation },
        }),
        { method: "GET", headers: {} },
        async (response, signal) => {
          if (response.status !== 200) {
            await discardResponse(response);
            throw sanitizedError("Storage object read", response.status);
          }
          if (response.headers.get("x-goog-generation") !== generation) {
            await discardResponse(response);
            throw new Error("Storage object generation changed during read");
          }
          return boundedResponseBytes(response, maximumBytes, "Remote channel manifest", signal);
        },
      );
    },
    async uploadObject(action) {
      assertObjectPath(action.objectPath);
      assertCondition(
        action.ifGenerationMatch === "0" || /^[1-9]\d*$/.test(action.ifGenerationMatch),
        "Upload generation precondition is invalid",
      );
      const initiate = new URL(
        `/upload/storage/v1/b/${encodeURIComponent(FIREBASE_RELEASE_BUCKET)}/o`,
        STORAGE_API_ORIGIN,
      );
      initiate.searchParams.set("name", action.objectPath);
      initiate.searchParams.set("uploadType", "resumable");
      initiate.searchParams.set("ifGenerationMatch", action.ifGenerationMatch);
      const start = await authorizedRequest(
        initiate,
        {
          method: "POST",
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-upload-content-type": action.contentType,
            "x-upload-content-length": String(action.size),
          },
          body: JSON.stringify({
            name: action.objectPath,
            contentType: action.contentType,
            cacheControl: action.cacheControl,
            md5Hash: action.md5,
            metadata: action.metadata,
          }),
        },
        async (response) => {
          if (response.status !== 200 && response.status !== 201) {
            await discardResponse(response);
            throw sanitizedError("Storage upload initiation", response.status);
          }
          const location = response.headers.get("location");
          await discardResponse(response);
          assertCondition(location, "Storage upload location is missing");
          return location;
        },
      );
      const uploadUrl = assertUploadLocation(start);
      const { handle, stream } = await openArtifactStream(action);
      try {
        return await authorizedRequest(
          uploadUrl,
          {
            method: "PUT",
            headers: {
              "content-length": String(action.size),
              "content-type": action.contentType,
              "content-md5": action.md5,
            },
            body: stream,
            duplex: "half",
          },
          async (response, signal) => {
            if (response.status !== 200 && response.status !== 201) {
              await discardResponse(response);
              throw sanitizedError("Storage upload finalization", response.status);
            }
            const remote = parseRemoteMetadata(
              await boundedJson(response, MANIFEST_MAX_BYTES, "Storage upload response", signal),
              action.objectPath,
            );
            assertRemoteMatches(remote, action);
            return remote;
          },
          uploadTimeoutMs,
        );
      } finally {
        stream.destroy();
        await handle.close();
      }
    },
  };
}

export function parseFirebaseReleasePublishArgs(argv, environment = process.env) {
  assertOfficialDistribution(environment, "Official update publication");
  let planPath = null;
  let publish = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--publish") {
      assertCondition(!publish, "Duplicate argument: --publish");
      publish = true;
      continue;
    }
    if (argument === "--plan") {
      assertCondition(planPath === null, "Duplicate argument: --plan");
      const value = argv[index + 1];
      assertCondition(value && !value.startsWith("--"), "Missing value for argument: --plan");
      planPath = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  assertCondition(
    planPath,
    "Usage: firebase-release-publish.mjs --plan <publish-plan.json> [--publish]",
  );
  return { planPath, publish };
}

async function main() {
  const args = parseFirebaseReleasePublishArgs(process.argv.slice(2));
  const result = await runFirebaseReleasePublish({
    distribution: "official",
    ...args,
    transport: args.publish ? createGcsPublisherTransport() : undefined,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
