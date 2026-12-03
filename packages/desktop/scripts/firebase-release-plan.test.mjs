import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "vitest";
import {
  assertExpectedMachArchitecture,
  buildFirebaseReleasePlan,
  FIREBASE_RELEASE_ARCHES,
  FIREBASE_RELEASE_BUCKET,
  FIREBASE_RELEASE_KINDS,
  FIREBASE_RELEASE_ROOT,
  officialPackageVerificationErrors,
  parseFirebaseReleasePlanArgs,
  prepareFirebaseReleasePlan,
} from "./firebase-release-plan.mjs";

const releaseDir = "/tmp/openfactory-release-fixture";
const version = "0.79.0";
const sha512 = Buffer.alloc(64, 7).toString("base64");

function artifact(arch, kind, overrides = {}) {
  const fileName = `Software-Factory-${version}-${arch}.${kind}`;
  return {
    arch,
    kind,
    fileName,
    localPath: path.join(releaseDir, fileName),
    size: kind === "zip" ? 100 : 200,
    sha512,
    verification: {
      ok: true,
      errors: [],
      bundleId: "app.openfactory.desktop",
      bundleVersion: version,
      bundleExecutable: "open-Factory",
      expectedArch: arch,
      distribution: "official",
      productName: "open-Factory",
      rendererDistribution: {
        schemaVersion: 1,
        id: "official",
        productName: "open-Factory",
        officialAccount: true,
        officialUpdater: true,
      },
      protocolSchemes: ["openfactory", "openkals"],
      checks: 6,
    },
    ...overrides,
  };
}

function input(artifacts) {
  return {
    distribution: "official",
    releaseDir,
    channel: "stable",
    version,
    releaseDate: "2026-09-06T12:00:00.000Z",
    rolloutHours: 36,
    artifacts,
  };
}

function completeArtifacts() {
  return FIREBASE_RELEASE_ARCHES.flatMap((arch) =>
    FIREBASE_RELEASE_KINDS.map((kind) => artifact(arch, kind)),
  );
}

describe("Firebase desktop release plan", () => {
  it("emits immutable arm64 objects before one pending channel manifest", () => {
    const plan = buildFirebaseReleasePlan(input(completeArtifacts()));

    assert.equal(plan.publishable, true);
    assert.equal(plan.schemaVersion, 2);
    assert.equal(plan.distribution, "official");
    assert.deepEqual(plan.publishOrder, ["immutable_artifacts", "channel_manifest"]);
    assert.equal(plan.bucket, FIREBASE_RELEASE_BUCKET);
    assert.equal(
      plan.channelManifest.objectPath,
      `${FIREBASE_RELEASE_ROOT}/channels/latest/latest-mac.yml`,
    );
    assert.deepEqual(
      plan.channelManifest.manifest.files.map((file) => file.url),
      [
        `${FIREBASE_RELEASE_ROOT}/releases/${version}/darwin/arm64/Software-Factory-${version}-arm64.zip`,
        `${FIREBASE_RELEASE_ROOT}/releases/${version}/darwin/arm64/Software-Factory-${version}-arm64.dmg`,
      ],
    );
  });

  it("reports a zip-only preview as non-publishable without producing a channel manifest", () => {
    const plan = buildFirebaseReleasePlan(input([artifact("arm64", "zip")]));

    assert.equal(plan.publishable, false);
    assert.deepEqual(plan.missing, [`Software-Factory-${version}-arm64.dmg`]);
    assert.equal(plan.channelManifest, null);
    assert.deepEqual(plan.publishOrder, []);
  });

  it("fails closed on a renamed, unverified, or malformed artifact observation", () => {
    const artifacts = completeArtifacts();
    const invalidArtifact = artifact("arm64", "zip");
    artifacts[0] = {
      ...invalidArtifact,
      fileName: "renamed.zip",
      sha512: "not-a-digest",
      verification: {
        ...invalidArtifact.verification,
        ok: false,
        errors: ["not notarized"],
      },
    };
    const plan = buildFirebaseReleasePlan(input(artifacts));

    assert.equal(plan.publishable, false);
    assert.equal(plan.channelManifest, null);
    assert.deepEqual(plan.invalid[0], {
      artifact: `Software-Factory-${version}-arm64.zip`,
      errors: [
        "not notarized",
        `Expected filename Software-Factory-${version}-arm64.zip`,
        "Artifact SHA-512 is invalid",
        "Artifact verification did not pass",
      ],
    });
  });

  it("fails closed when packaged and renderer distribution identity is absent or mismatched", () => {
    const missing = artifact("arm64", "zip", {
      verification: {
        ok: true,
        errors: [],
        bundleId: "app.openfactory.desktop",
        bundleVersion: version,
      },
    });
    const selfHosted = artifact("arm64", "dmg");
    selfHosted.verification.distribution = "self-hosted";
    selfHosted.verification.rendererDistribution = {
      ...selfHosted.verification.rendererDistribution,
      id: "self-hosted",
      productName: "openKals",
      officialAccount: false,
      officialUpdater: false,
    };

    assert.deepEqual(officialPackageVerificationErrors(missing.verification), [
      "Packaged distribution marker is not official",
      "Packaged product name is not open-Factory",
      "Renderer distribution marker is not the exact official profile",
      "Packaged protocols are not the exact official protocol set",
    ]);
    const plan = buildFirebaseReleasePlan(input([missing, selfHosted]));
    assert.equal(plan.publishable, false);
    assert.match(plan.invalid[0].errors.join("\n"), /distribution marker is not official/);
    assert.match(plan.invalid[1].errors.join("\n"), /exact official profile/);
  });

  it("rejects absent or self-hosted distribution at the release-plan domain boundary", () => {
    const base = input(completeArtifacts());
    assert.throws(
      () => buildFirebaseReleasePlan({ ...base, distribution: undefined }),
      /requires distribution: "official"/,
    );
    assert.throws(
      () => buildFirebaseReleasePlan({ ...base, distribution: "self-hosted" }),
      /requires distribution: "official"/,
    );
  });

  it("rejects a non-official prepare call before inspecting its release directory", async () => {
    for (const distribution of [undefined, "self-hosted"]) {
      await assert.rejects(
        prepareFirebaseReleasePlan({
          ...input([]),
          distribution,
          releaseDir: "/does/not/exist",
        }),
        /requires distribution: "official"/,
      );
    }
  });

  it("rejects duplicate observations instead of selecting one by order", () => {
    assert.throws(
      () => buildFirebaseReleasePlan(input([artifact("arm64", "zip"), artifact("arm64", "zip")])),
      /Duplicate release artifact/,
    );
  });

  it("binds each artifact label to one exact Mach-O architecture", () => {
    assert.doesNotThrow(() => assertExpectedMachArchitecture("arm64", "arm64\n"));
    assert.throws(
      () => assertExpectedMachArchitecture("arm64", "x86_64 arm64\n"),
      /expected arm64, found x86_64, arm64/,
    );
    assert.throws(
      () => assertExpectedMachArchitecture("x64", "x86_64\n"),
      /Unsupported executable architecture: x64/,
    );
  });

  it("rejects unknown, duplicate, and valueless CLI arguments", () => {
    assert.throws(
      () =>
        parseFirebaseReleasePlanArgs(["--release-dir", releaseDir, "--mystery", "x"], {
          OPENKALS_DISTRIBUTION: "official",
        }),
      /Unknown argument: --mystery/,
    );
    assert.throws(
      () =>
        parseFirebaseReleasePlanArgs(["--channel", "stable", "--channel", "beta"], {
          OPENKALS_DISTRIBUTION: "official",
        }),
      /Duplicate argument: --channel/,
    );
    assert.throws(
      () =>
        parseFirebaseReleasePlanArgs(["--release-dir", "--channel", "stable"], {
          OPENKALS_DISTRIBUTION: "official",
        }),
      /Missing value for argument: --release-dir/,
    );
    assert.throws(
      () => parseFirebaseReleasePlanArgs(["--release-dir", releaseDir]),
      /OPENKALS_DISTRIBUTION=official/,
    );
    assert.throws(
      () =>
        parseFirebaseReleasePlanArgs(["--release-dir", releaseDir], {
          OPENKALS_DISTRIBUTION: "self-hosted",
        }),
      /OPENKALS_DISTRIBUTION=official/,
    );
  });
});
