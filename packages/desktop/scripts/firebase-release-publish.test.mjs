import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { stringify } from "yaml";
import {
  compareReleaseVersions,
  createGcsPublisherTransport,
  parseFirebaseReleasePublishArgs,
  runFirebaseReleasePublish,
} from "./firebase-release-publish.mjs";
import {
  buildFirebaseReleasePlan,
  FIREBASE_RELEASE_ARCHES,
  FIREBASE_RELEASE_KINDS,
} from "./firebase-release-plan.mjs";

const fixtureRoots = [];

afterEach(async () => {
  await Promise.all(
    fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function digest(algorithm, bytes) {
  return createHash(algorithm).update(bytes).digest("base64");
}

async function createFixture(version = "0.79.0") {
  const root = await mkdtemp(path.join(os.tmpdir(), "openfactory-publisher-test-"));
  fixtureRoots.push(root);
  const releaseDir = path.join(root, "release");
  const planDir = path.join(root, "plan");
  await mkdir(releaseDir);
  await mkdir(planDir);

  const artifactPaths = [];
  const artifacts = [];
  for (const arch of FIREBASE_RELEASE_ARCHES) {
    for (const kind of FIREBASE_RELEASE_KINDS) {
      const fileName = `KalFactory-${version}-${arch}.${kind}`;
      const localPath = path.join(releaseDir, fileName);
      const bytes = Buffer.from(`${version}:${arch}:${kind}:signed-notarized-fixture`);
      await writeFile(localPath, bytes);
      artifactPaths.push(localPath);
      artifacts.push({
        arch,
        kind,
        fileName,
        localPath,
        size: bytes.length,
        sha512: digest("sha512", bytes),
        verification: {
          ok: true,
          errors: [],
          bundleId: "app.openfactory.desktop",
          bundleVersion: version,
          bundleExecutable: "KalFactory",
          expectedArch: arch,
          distribution: "official",
          productName: "KalFactory R Edition",
          rendererDistribution: {
            schemaVersion: 1,
            id: "official",
            productName: "KalFactory R Edition",
            officialAccount: true,
            officialUpdater: true,
          },
          protocolSchemes: ["openfactory", "openkals"],
          checks: 8,
        },
      });
    }
  }

  const plan = buildFirebaseReleasePlan({
    distribution: "official",
    releaseDir,
    channel: "stable",
    version,
    releaseDate: "2026-09-06T12:00:00.000Z",
    rolloutHours: 36,
    artifacts,
  });
  const planPath = path.join(planDir, "publish-plan.json");
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  const manifestPath = path.join(planDir, "pending-channel", plan.channelManifest.objectPath);
  await mkdir(path.dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, stringify(plan.channelManifest.manifest, { lineWidth: 0 }));
  return { plan, planPath, artifactPaths };
}

function priorManifest(current, version) {
  return {
    ...current,
    version,
    files: current.files.map((file) => ({
      ...file,
      url: file.url.replace(current.version, version),
    })),
    path: current.path.replace(current.version, version),
  };
}

function remoteFromAction(action, generation = "101") {
  return {
    generation,
    size: action.size,
    md5Hash: action.md5,
    contentType: action.contentType,
    cacheControl: action.cacheControl,
    metadata: action.metadata,
  };
}

function createTransport({ objects = new Map(), channelBytes = null } = {}) {
  const calls = [];
  return {
    calls,
    async describeObject(objectPath) {
      calls.push(["describe", objectPath]);
      return objects.get(objectPath) ?? null;
    },
    async readObject(input) {
      calls.push(["read", input.objectPath, input.generation]);
      assert.ok(channelBytes);
      return channelBytes;
    },
    async uploadObject(action) {
      calls.push(["upload", action.objectPath, action.ifGenerationMatch]);
      const remote = remoteFromAction(action, String(200 + calls.length));
      objects.set(action.objectPath, remote);
      return remote;
    },
  };
}

describe("Firebase desktop release publisher", () => {
  it("rejects absent or self-hosted distribution before reading a plan or using transport", async () => {
    const transport = createTransport();
    for (const distribution of [undefined, "self-hosted"]) {
      await assert.rejects(
        runFirebaseReleasePublish({
          distribution,
          planPath: "/does/not/exist.json",
          publish: true,
          transport,
        }),
        /requires distribution: "official"/,
      );
    }
    assert.deepEqual(transport.calls, []);
  });

  it("validates and rehashes a publishable plan without network calls by default", async () => {
    const fixture = await createFixture();
    const result = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.published, false);
    assert.equal(result.actions.length, 3);
    assert.deepEqual(
      result.actions.map((action) => action.kind),
      ["artifact", "artifact", "channel_manifest"],
    );
    assert.ok(result.actions.every((action) => !("localPath" in action)));
  });

  it("checks all objects, uploads immutable artifacts first, then advances the channel with CAS", async () => {
    const fixture = await createFixture();
    const channelPath = fixture.plan.channelManifest.objectPath;
    const oldBytes = Buffer.from(
      stringify(priorManifest(fixture.plan.channelManifest.manifest, "0.78.0")),
    );
    const objects = new Map([
      [
        channelPath,
        {
          generation: "77",
          size: oldBytes.length,
          md5Hash: digest("md5", oldBytes),
          contentType: "application/yaml",
          cacheControl: "no-cache,max-age=0",
          metadata: {},
        },
      ],
    ]);
    const transport = createTransport({ objects, channelBytes: oldBytes });

    const result = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
      publish: true,
      transport,
    });

    const uploads = transport.calls.filter(([kind]) => kind === "upload");
    assert.deepEqual(
      uploads.map(([, objectPath]) => objectPath),
      [...fixture.plan.artifacts.map((artifact) => artifact.objectPath), channelPath],
    );
    assert.ok(uploads.slice(0, 2).every(([, , generation]) => generation === "0"));
    assert.equal(uploads[2][2], "77");
    assert.equal(result.published, true);
    assert.equal(result.alreadyPublished, false);
  });

  it("treats exact immutable objects and an exact same-version channel as idempotent", async () => {
    const fixture = await createFixture();
    const dryRun = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
    });
    const objects = new Map(
      dryRun.actions
        .filter((action) => action.kind === "artifact")
        .map((action, index) => [action.objectPath, remoteFromAction(action, String(index + 1))]),
    );
    const channelBytes = await readFile(
      path.join(
        path.dirname(fixture.planPath),
        "pending-channel",
        fixture.plan.channelManifest.objectPath,
      ),
    );
    const channelAction = dryRun.actions.find((action) => action.kind === "channel_manifest");
    objects.set(fixture.plan.channelManifest.objectPath, remoteFromAction(channelAction, "88"));
    const transport = createTransport({ objects, channelBytes });

    const result = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
      publish: true,
      transport,
    });

    assert.equal(result.alreadyPublished, true);
    assert.deepEqual(result.uploaded, []);
    assert.equal(
      transport.calls.some(([kind]) => kind === "upload"),
      false,
    );
  });

  it("rejects an existing immutable-object mismatch before uploading anything", async () => {
    const fixture = await createFixture();
    const dryRun = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
    });
    const first = dryRun.actions[0];
    const objects = new Map([
      [first.objectPath, { ...remoteFromAction(first), size: first.size + 1 }],
    ]);
    const transport = createTransport({ objects });

    await assert.rejects(
      runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
        publish: true,
        transport,
      }),
      /Existing object size differs/,
    );
    assert.equal(
      transport.calls.some(([kind]) => kind === "upload"),
      false,
    );
  });

  it("rejects downgrades and same-version channel changes before artifact upload", async () => {
    const fixture = await createFixture();
    const dryRun = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
    });
    const channelAction = dryRun.actions.find((action) => action.kind === "channel_manifest");
    for (const [version, expected] of [
      ["0.80.0", /Refusing release downgrade/],
      [fixture.plan.version, /already has different raw channel bytes/],
    ]) {
      const manifest = priorManifest(fixture.plan.channelManifest.manifest, version);
      const bytes = Buffer.from(
        version === fixture.plan.version
          ? `# semantically equal but not the published bytes\n${stringify(manifest)}`
          : stringify(manifest),
      );
      const transport = createTransport({
        objects: new Map([
          [
            fixture.plan.channelManifest.objectPath,
            version === fixture.plan.version
              ? remoteFromAction(channelAction, "90")
              : { generation: "90", size: bytes.length, metadata: {} },
          ],
        ]),
        channelBytes: bytes,
      });
      await assert.rejects(
        runFirebaseReleasePublish({
          distribution: "official",
          planPath: fixture.planPath,
          publish: true,
          transport,
        }),
        expected,
      );
      assert.equal(
        transport.calls.some(([kind]) => kind === "upload"),
        false,
      );
    }
  });

  it("rejects same-version channel metadata with a public download token", async () => {
    const fixture = await createFixture();
    const dryRun = await runFirebaseReleasePublish({
      distribution: "official",
      planPath: fixture.planPath,
    });
    const channelAction = dryRun.actions.find((action) => action.kind === "channel_manifest");
    const channelBytes = await readFile(
      path.join(
        path.dirname(fixture.planPath),
        "pending-channel",
        fixture.plan.channelManifest.objectPath,
      ),
    );
    const remote = remoteFromAction(channelAction, "91");
    remote.metadata = { ...remote.metadata, firebaseStorageDownloadTokens: "must-not-exist" };
    const transport = createTransport({
      objects: new Map([[fixture.plan.channelManifest.objectPath, remote]]),
      channelBytes,
    });

    await assert.rejects(
      runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
        publish: true,
        transport,
      }),
      /Existing object metadata differs/,
    );
    assert.equal(
      transport.calls.some(([kind]) => kind === "upload"),
      false,
    );
  });

  it("detects local mutation before constructing a transport operation", async () => {
    const fixture = await createFixture();
    await writeFile(fixture.artifactPaths[0], "mutated");
    const transport = createTransport();

    await assert.rejects(
      runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
        publish: true,
        transport,
      }),
      /Artifact size changed|Artifact SHA-512 changed/,
    );
    assert.deepEqual(transport.calls, []);
  });

  it("orders stable and prerelease versions and parses an explicit publish flag", () => {
    assert.equal(compareReleaseVersions("1.0.0-beta.2", "1.0.0-beta.10"), -1);
    assert.equal(compareReleaseVersions("1.0.0", "1.0.0-beta.10"), 1);
    const official = { OPENKALS_DISTRIBUTION: "official" };
    assert.deepEqual(parseFirebaseReleasePublishArgs(["--plan", "/tmp/plan.json"], official), {
      planPath: "/tmp/plan.json",
      publish: false,
    });
    assert.deepEqual(
      parseFirebaseReleasePublishArgs(["--publish", "--plan", "/tmp/plan.json"], official),
      {
        planPath: "/tmp/plan.json",
        publish: true,
      },
    );
    assert.throws(
      () => parseFirebaseReleasePublishArgs(["--plan", "a", "--plan", "b"], official),
      /Duplicate argument/,
    );
    assert.throws(
      () => parseFirebaseReleasePublishArgs(["--plan", "/tmp/plan.json"]),
      /OPENKALS_DISTRIBUTION=official/,
    );
    assert.throws(
      () =>
        parseFirebaseReleasePublishArgs(["--plan", "/tmp/plan.json"], {
          OPENKALS_DISTRIBUTION: "self-hosted",
        }),
      /OPENKALS_DISTRIBUTION=official/,
    );
  });

  it("uses only scoped impersonated authentication and exact JSON API object reads", async () => {
    const calls = [];
    const transport = createGcsPublisherTransport({
      async runCommand(args) {
        calls.push(args);
        assert.deepEqual(args, [
          "auth",
          "print-access-token",
          "--impersonate-service-account=openfactory-release-publisher@jusfactory-e5112.iam.gserviceaccount.com",
          "--project=jusfactory-e5112",
          "--quiet",
        ]);
        return { stdout: "", stderr: "" };
      },
      async request() {
        return new Response("generation-bound-manifest", {
          status: 200,
          headers: { "x-goog-generation": "123", "content-length": "25" },
        });
      },
    });
    await assert.rejects(
      transport.readObject({
        objectPath: "desktop-updates/channels/latest/latest-mac.yml",
        generation: "123",
        maximumBytes: 128 * 1024,
      }),
      /Publisher authentication failed/,
    );
    assert.equal(calls.length, 1);
  });

  it("uses encoded exact-object metadata lookup and only treats 404 as missing", async () => {
    const requests = [];
    const transport = createGcsPublisherTransport({
      async runCommand() {
        return { stdout: "test-token\n", stderr: "" };
      },
      async request(url, options) {
        requests.push([String(url), options]);
        return new Response(
          JSON.stringify({
            name: "desktop-updates/releases/0.79.0/darwin/arm64/a.zip",
            generation: "8",
            size: "12",
            md5Hash: "abc",
            contentType: "application/zip",
            cacheControl: "no-store",
            metadata: { releaseVersion: "0.79.0" },
          }),
          { status: 200 },
        );
      },
    });
    const remote = await transport.describeObject(
      "desktop-updates/releases/0.79.0/darwin/arm64/a.zip",
    );
    assert.equal(remote.generation, "8");
    assert.match(requests[0][0], /o\/desktop-updates%2Freleases%2F0.79.0%2Fdarwin%2Farm64%2Fa.zip/);
    assert.match(
      requests[0][0],
      /fields=name%2Cgeneration%2Csize%2Cmd5Hash%2CcontentType%2CcacheControl%2Cmetadata/,
    );
    assert.equal(requests[0][1].redirect, "error");
  });

  it("rejects stale reads, wrong generation headers, and oversized streams", async () => {
    const scenarios = [
      [new Response("", { status: 412 }), /Storage object read failed \(412\)/],
      [
        new Response("ok", { status: 200, headers: { "x-goog-generation": "12" } }),
        /generation changed/,
      ],
      [
        new Response("too-large", {
          status: 200,
          headers: { "x-goog-generation": "7", "content-length": "9" },
        }),
        /exceeds 2 bytes/,
      ],
    ];
    for (const [response, expected] of scenarios) {
      const transport = createGcsPublisherTransport({
        async runCommand() {
          return { stdout: "test-token", stderr: "" };
        },
        async request() {
          return response;
        },
      });
      await assert.rejects(
        transport.readObject({
          objectPath: "desktop-updates/channels/latest/latest-mac.yml",
          generation: "7",
          maximumBytes: 2,
        }),
        expected,
      );
    }
  });

  it("preserves a sanitized exact HTTP status for failed preconditions without retrying", async () => {
    let requests = 0;
    const transport = createGcsPublisherTransport({
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request() {
        requests += 1;
        return new Response("not exposed", { status: 412 });
      },
    });
    await assert.rejects(
      transport.readObject({
        objectPath: "desktop-updates/channels/latest/latest-mac.yml",
        generation: "7",
        maximumBytes: 2,
      }),
      (error) => error.httpStatus === 412 && error.message === "Storage object read failed (412)",
    );
    assert.equal(requests, 1);
  });

  it("starts immutable uploads with a generation-zero CAS and validates the final mutation response", async () => {
    const fixture = await createFixture();
    const action = (
      await runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
      })
    ).actions[0];
    const requests = [];
    const transport = createGcsPublisherTransport({
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request(url, options) {
        requests.push([String(url), options]);
        if (options.method === "POST") {
          return new Response("", {
            status: 200,
            headers: {
              location:
                "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=test-upload",
            },
          });
        }
        assert.equal(typeof options.body.pipe, "function");
        return new Response(
          JSON.stringify({
            name: action.objectPath,
            generation: "14",
            size: String(action.size),
            md5Hash: action.md5,
            contentType: action.contentType,
            cacheControl: action.cacheControl,
            metadata: action.metadata,
          }),
          { status: 200 },
        );
      },
    });
    const remote = await transport.uploadObject({ ...action, localPath: fixture.artifactPaths[0] });
    assert.equal(remote.generation, "14");
    assert.match(requests[0][0], /ifGenerationMatch=0/);
    assert.deepEqual(JSON.parse(requests[0][1].body).md5Hash, action.md5);
    assert.equal(requests.filter(([, options]) => options.method === "GET").length, 0);
  });

  it("does not retry ambiguous finalization and rejects malformed final metadata", async () => {
    const fixture = await createFixture();
    const action = (
      await runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
      })
    ).actions[0];
    let calls = 0;
    const transport = createGcsPublisherTransport({
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request(_url, options) {
        calls += 1;
        if (options.method === "POST")
          return new Response("", {
            status: 200,
            headers: {
              location:
                "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=test-upload",
            },
          });
        throw new Error("connection reset");
      },
    });
    await assert.rejects(
      transport.uploadObject({ ...action, localPath: fixture.artifactPaths[0] }),
      /Storage request failed/,
    );
    assert.equal(calls, 2);

    const malformed = createGcsPublisherTransport({
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request(_url, options) {
        if (options.method === "POST")
          return new Response("", {
            status: 200,
            headers: {
              location:
                "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=test-upload",
            },
          });
        return new Response(
          JSON.stringify({
            name: "desktop-updates/other-object",
            generation: "15",
            size: String(action.size),
            md5Hash: action.md5,
            contentType: action.contentType,
            cacheControl: action.cacheControl,
            metadata: action.metadata,
          }),
          { status: 200 },
        );
      },
    });
    await assert.rejects(
      malformed.uploadObject({ ...action, localPath: fixture.artifactPaths[0] }),
      /Remote object name is invalid/,
    );
  });

  it("rejects an invalid resumable upload location before opening an artifact stream", async () => {
    const fixture = await createFixture();
    const action = (
      await runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
      })
    ).actions[0];
    for (const location of [
      "https://storage.googleapis.com:8443/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=a",
      "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=",
      "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=a#fragment",
    ]) {
      let requests = 0;
      const transport = createGcsPublisherTransport({
        async runCommand() {
          return { stdout: "test-token", stderr: "" };
        },
        async request() {
          requests += 1;
          return new Response("", { status: 200, headers: { location } });
        },
      });
      await assert.rejects(
        transport.uploadObject({ ...action, localPath: fixture.artifactPaths[0] }),
        /Storage upload location is invalid/,
      );
      assert.equal(requests, 1);
    }
  });

  it("times out a response body that stalls after successful headers", async () => {
    const transport = createGcsPublisherTransport({
      timeoutMs: 10,
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request() {
        return new Response(
          new ReadableStream({
            pull() {
              return new Promise(() => {});
            },
          }),
          { status: 200, headers: { "x-goog-generation": "7" } },
        );
      },
    });
    await assert.rejects(
      transport.readObject({
        objectPath: "desktop-updates/channels/latest/latest-mac.yml",
        generation: "7",
        maximumBytes: 1024,
      }),
      /Storage request timed out/,
    );
  });

  it("uses the configured upload deadline for a stalled final PUT response", async () => {
    const fixture = await createFixture();
    const action = (
      await runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
      })
    ).actions[0];
    const transport = createGcsPublisherTransport({
      timeoutMs: 5_000,
      uploadTimeoutMs: 10,
      async runCommand() {
        return { stdout: "test-token", stderr: "" };
      },
      async request(_url, options) {
        if (options.method === "POST") {
          return new Response("", {
            status: 200,
            headers: {
              location:
                "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=test-upload",
            },
          });
        }
        return new Response(
          new ReadableStream({
            pull() {
              return new Promise(() => {});
            },
          }),
          { status: 200 },
        );
      },
    });
    await assert.rejects(
      transport.uploadObject({ ...action, localPath: fixture.artifactPaths[0] }),
      /Storage request timed out/,
    );
  });

  it("sanitizes credential failures and rejects final size and checksum mismatches", async () => {
    const credentials = createGcsPublisherTransport({
      async runCommand() {
        throw new Error("token session https://storage.googleapis.com/upload?upload_id=secret");
      },
    });
    await assert.rejects(
      credentials.describeObject("desktop-updates/channels/latest/latest-mac.yml"),
      (error) =>
        error.message === "Publisher authentication failed" &&
        !error.message.includes("secret") &&
        !error.message.includes("token"),
    );

    const fixture = await createFixture();
    const action = (
      await runFirebaseReleasePublish({
        distribution: "official",
        planPath: fixture.planPath,
      })
    ).actions[0];
    for (const responseChange of [{ size: String(action.size + 1) }, { md5Hash: "wrong" }]) {
      const transport = createGcsPublisherTransport({
        async runCommand() {
          return { stdout: "test-token", stderr: "" };
        },
        async request(_url, options) {
          if (options.method === "POST") {
            return new Response("", {
              status: 200,
              headers: {
                location:
                  "https://storage.googleapis.com/upload/storage/v1/b/jusfactory-e5112.firebasestorage.app/o?upload_id=test-upload",
              },
            });
          }
          return new Response(
            JSON.stringify({
              name: action.objectPath,
              generation: "15",
              size: String(action.size),
              md5Hash: action.md5,
              contentType: action.contentType,
              cacheControl: action.cacheControl,
              metadata: action.metadata,
              ...responseChange,
            }),
            { status: 200 },
          );
        },
      });
      await assert.rejects(
        transport.uploadObject({ ...action, localPath: fixture.artifactPaths[0] }),
        /Existing object (size|MD5) differs/,
      );
    }
  });
});
