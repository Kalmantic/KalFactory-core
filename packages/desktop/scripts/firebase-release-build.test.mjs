import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  assertReleaseSources,
  createReleaseBuildSteps,
  createExclusiveOutputDirectory,
  executeReleaseBuild,
  inspectCandidateBuild,
  macosSdkRoot,
  parseReleaseBuildArgs,
  releaseBuildEnvironment,
  candidateDistribution,
  RELEASE_BUILD_NODE_HEAP_MIB,
} from "./firebase-release-build.mjs";

const execFileAsync = promisify(execFile);

const sources = [
  { name: "host", branch: "main", commit: "a".repeat(40), dirty: false },
  { name: "plugin", branch: "main", commit: "b".repeat(40), dirty: false },
];
const input = {
  outputDir: "/tmp/new-release",
  channel: "stable",
  version: "0.79.0",
  notaryProfile: "profile",
  platform: "darwin",
  arch: "arm64",
};

describe("macOS Firebase release preparation", () => {
  it("defaults to planning and rejects ambiguous arguments", () => {
    expect(
      parseReleaseBuildArgs(["--out", "/tmp/release"], {
        APPLE_KEYCHAIN_PROFILE: "profile",
        OPENKALS_DISTRIBUTION: "official",
      }),
    ).toMatchObject({ execute: false, deferSmoke: false });
    expect(
      parseReleaseBuildArgs(
        ["--out", "/tmp/release", "--allow-follow-up-source", "--defer-smoke"],
        {
          APPLE_KEYCHAIN_PROFILE: "profile",
          OPENKALS_DISTRIBUTION: "official",
        },
      ),
    ).toMatchObject({ execute: false, deferSmoke: true, allowFollowUpSource: true });
    for (const args of [
      ["--out", "relative"],
      ["--out", "/tmp/a", "--out", "/tmp/b"],
      ["--out", "/tmp/a", "--channel", "other"],
      ["--out", "/tmp/a", "--publish"],
      ["--out", "/tmp/a", "--defer-smoke", "--defer-smoke"],
      ["--out"],
    ]) {
      expect(() =>
        parseReleaseBuildArgs(args, {
          APPLE_KEYCHAIN_PROFILE: "profile",
          OPENKALS_DISTRIBUTION: "official",
        }),
      ).toThrow();
    }
    expect(() =>
      parseReleaseBuildArgs(["--out", "/tmp/a"], { OPENKALS_DISTRIBUTION: "official" }),
    ).toThrow("APPLE_KEYCHAIN_PROFILE");
    expect(
      parseReleaseBuildArgs(["--out", "/tmp/a"], {
        APPLE_KEYCHAIN_PROFILE: "profile",
        OPENKALS_DISTRIBUTION: "self-hosted",
      }),
    ).toMatchObject({ execute: false, deferSmoke: false });
  });

  it("builds arm64 without publishing, staples before verifying hashes, and smokes the native app", () => {
    const steps = createReleaseBuildSteps(input);
    expect(steps[0].args).toContain("--arm64");
    expect(steps[0].args).not.toContain("--x64");
    expect(steps[0].args.slice(5, 7)).toEqual(["--publish", "never"]);
    expect(steps.map((step) => step.id)).toEqual([
      "build",
      "verify-dmg-arm64",
      "notarize-dmg-arm64",
      "staple-dmg-arm64",
      "packaged-smoke-native-architecture",
      "prepare-verified-artifacts",
    ]);
    expect(steps.at(-2).args.at(-1)).toBe("/tmp/new-release/mac-arm64/open-Factory.app");
    expect(() => createReleaseBuildSteps({ ...input, arch: "x64" })).toThrow("arm64 macOS host");
    expect(() => createReleaseBuildSteps({ ...input, platform: "linux" })).toThrow("macOS host");
  });

  it("defer-smoke keeps signing and notarization but creates neither smoke nor Firebase plan", () => {
    const steps = createReleaseBuildSteps({ ...input, deferSmoke: true });
    expect(steps.map((step) => step.id)).toEqual([
      "build",
      "verify-dmg-arm64",
      "notarize-dmg-arm64",
      "staple-dmg-arm64",
      "validate-staple-dmg-arm64",
    ]);
    expect(steps[0].args).toContain("--arm64");
    expect(steps[0].args).toContain("never");
  });

  it("caps the spawned desktop build heap while retaining unrelated inherited options", () => {
    expect(
      releaseBuildEnvironment({
        NODE_OPTIONS: "--trace-warnings --max-old-space-size=8192",
        APPLE_KEYCHAIN_PROFILE: "profile",
      }),
    ).toEqual({
      NODE_OPTIONS: `--trace-warnings --max-old-space-size=${String(RELEASE_BUILD_NODE_HEAP_MIB)}`,
      APPLE_KEYCHAIN_PROFILE: "profile",
    });
  });

  it("builds native modules against the platform SDK of the selected developer directory", async () => {
    const sdk = await macosSdkRoot();
    const { stdout } = await execFileAsync("xcrun", ["-sdk", "macosx", "--show-sdk-path"]);
    expect(sdk).toBe(stdout.trim());
    expect(releaseBuildEnvironment({ SDKROOT: sdk }).SDKROOT).toBe(sdk);
    expect(releaseBuildEnvironment({ SDKROOT: "/other/sdk" }).SDKROOT).toBe("/other/sdk");
    // the platform SDK is not the Command Line Tools SDK that
    // `xcrun --show-sdk-path` resolves to when both are installed
    const { stdout: ambient } = await execFileAsync("xcrun", ["--show-sdk-path"]);
    if (ambient.trim() !== stdout.trim()) {
      expect(sdk).not.toBe(ambient.trim());
    }
  });

  it("requires clean main sources", () => {
    for (const changed of [{ branch: "work" }, { dirty: true }, { commit: "unresolved" }]) {
      expect(() => assertReleaseSources([{ ...sources[0], ...changed }])).toThrow();
    }
    const onRelease = sources.map((source) => ({ ...source, branch: "release/2.5" }));
    expect(() => assertReleaseSources(onRelease)).not.toThrow();
    const offRelease = ["release/next", "release/2.5-hotfix", "releases/2.5"].map((branch) => [
      { ...sources[0], branch },
    ]);
    for (const wrong of offRelease) {
      expect(() => assertReleaseSources(wrong)).toThrow("release/<version>");
    }
    expect(() =>
      assertReleaseSources([{ ...sources[0], branch: "codex/0791-local-e2e" }], {
        allowFollowUpSource: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertReleaseSources([{ ...sources[0], branch: "codex/0791-local-e2e", dirty: true }], {
        allowFollowUpSource: true,
      }),
    ).toThrow("uncommitted");
    expect(() =>
      assertReleaseSources([{ ...sources[0], branch: "local-dirty-overlay-20260909" }], {
        allowFollowUpSource: true,
      }),
    ).toThrow("parked overlay");
  });

  it("requires the sources to be pushed, so a build never carries a local-only commit", () => {
    expect(() =>
      assertReleaseSources([
        { ...sources[0], upstream: "origin/main", remoteCommit: "c".repeat(40), pushed: false },
      ]),
    ).toThrow("not on origin/main");
    expect(() =>
      assertReleaseSources([
        { ...sources[0], upstream: "origin/main", remoteCommit: sources[0].commit, pushed: true },
      ]),
    ).not.toThrow();
    expect(() =>
      assertReleaseSources(
        [{ ...sources[0], branch: "codex/0791-local-e2e", pushed: false, upstream: null }],
        {
          allowFollowUpSource: true,
        },
      ),
    ).not.toThrow();
  });

  it("claims the output directory exclusively and preserves a concurrent occupant", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "openkals-release-build-test-"));
    const output = path.join(parent, "release");
    try {
      await createExclusiveOutputDirectory(output);
      const sentinel = path.join(output, "sentinel.txt");
      await writeFile(sentinel, "keep me\n");
      await expect(createExclusiveOutputDirectory(output)).rejects.toThrow("claimed concurrently");
      await expect(readFile(sentinel, "utf8")).resolves.toBe("keep me\n");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("does not create or execute anything with dirty sources or occupied output", async () => {
    const calls = [];
    const ports = {
      assertOutputAbsent: async () => {
        calls.push("check-output");
        throw new Error("exists");
      },
      begin: async () => calls.push("begin"),
      run: async () => calls.push("run"),
    };
    await expect(
      executeReleaseBuild({ steps: [], sources: [{ ...sources[0], dirty: true }] }, ports),
    ).rejects.toThrow("uncommitted");
    expect(calls).toEqual([]);
    await expect(executeReleaseBuild({ steps: [], sources }, ports)).rejects.toThrow("exists");
    expect(calls).toEqual(["check-output"]);
  });

  it("retains earlier receipts and stops immediately when notarization fails", async () => {
    const calls = [];
    await expect(
      executeReleaseBuild(
        { sources, steps: [{ id: "build" }, { id: "notarize" }, { id: "publish" }] },
        {
          assertOutputAbsent: async () => {},
          begin: async () => {},
          assertSourcesUnchanged: async () => {},
          run: async (step) => {
            calls.push(step.id);
            if (step.id === "notarize") throw new Error("Apple rejected");
          },
          record: async (receipt) => calls.push(receipt.completed.join(",")),
          assertPublishablePlan: async () => calls.push("verify"),
        },
      ),
    ).rejects.toThrow("Apple rejected");
    expect(calls).toEqual(["build", "build", "notarize"]);
  });

  it("checks sources around every step and returns preparation, never publication", async () => {
    const calls = [];
    const result = await executeReleaseBuild(
      { sources, steps: [{ id: "build" }, { id: "verify" }] },
      {
        assertOutputAbsent: async () => calls.push("output"),
        begin: async () => calls.push("begin"),
        assertSourcesUnchanged: async () => calls.push("sources"),
        run: async (step) => calls.push(step.id),
        record: async () => calls.push("receipt"),
        assertPublishablePlan: async () => calls.push("publishable"),
      },
    );
    expect(calls).toEqual([
      "output",
      "begin",
      "sources",
      "build",
      "receipt",
      "sources",
      "verify",
      "receipt",
      "sources",
      "publishable",
    ]);
    expect(result).toEqual({ completed: ["build", "verify"], published: false });
  });

  it("finishes a candidate only after final source checks and records DMG size and SHA-256", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "openkals-candidate-build-test-"));
    const outputDir = path.join(parent, "candidate");
    const bytes = Buffer.from("signed notarized DMG fixture\n");
    const calls = [];
    try {
      const steps = createReleaseBuildSteps({ ...input, outputDir, deferSmoke: true });
      const result = await executeReleaseBuild(
        { sources, steps, deferSmoke: true },
        {
          assertOutputAbsent: async () => calls.push("output"),
          begin: async () => {
            calls.push("begin");
            await mkdir(outputDir);
          },
          assertSourcesUnchanged: async () => calls.push("sources"),
          run: async (step) => {
            calls.push(step.id);
            if (step.id === "build") {
              await writeFile(
                path.join(outputDir, `Software-Factory-${input.version}-arm64.dmg`),
                bytes,
              );
            }
          },
          record: async () => calls.push("step-receipt"),
          inspectCandidate: async ({ completed, sources: candidateSources }) => {
            calls.push("inspect-candidate");
            return inspectCandidateBuild({
              outputDir,
              version: input.version,
              channel: input.channel,
              sources: candidateSources,
              completed,
            });
          },
          recordCandidate: async (candidate) => {
            calls.push("candidate-receipt");
            await writeFile(
              path.join(outputDir, "candidate-build-receipt.json"),
              JSON.stringify(candidate),
            );
          },
          assertPublishablePlan: async () => {
            throw new Error("candidate must not prepare plan");
          },
        },
      );
      expect(result).toEqual({
        completed: steps.map((step) => step.id),
        smokePending: true,
        published: false,
      });
      expect(calls.slice(-3)).toEqual(["inspect-candidate", "sources", "candidate-receipt"]);
      const receipt = JSON.parse(
        await readFile(path.join(outputDir, "candidate-build-receipt.json"), "utf8"),
      );
      expect(receipt).toMatchObject({
        kind: "candidate-only",
        version: input.version,
        channel: "stable",
        sourceCommits: { host: "a".repeat(40), plugin: "b".repeat(40) },
        dmg: {
          filename: `Software-Factory-${input.version}-arm64.dmg`,
          sizeBytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        smokePending: true,
        publishable: false,
        published: false,
      });
      await expect(
        readFile(path.join(outputDir, "firebase-plan/publish-plan.json")),
      ).rejects.toThrow();
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("does not issue a candidate receipt when sources change during DMG hashing", async () => {
    let sourceChecks = 0;
    let recorded = false;
    await expect(
      executeReleaseBuild(
        { sources, steps: [{ id: "build" }], deferSmoke: true },
        {
          assertOutputAbsent: async () => {},
          begin: async () => {},
          assertSourcesUnchanged: async () => {
            sourceChecks += 1;
            if (sourceChecks === 3) throw new Error("Source commits changed during preparation");
          },
          run: async () => {},
          record: async () => {},
          inspectCandidate: async () => ({ smokePending: true }),
          recordCandidate: async () => {
            recorded = true;
          },
          assertPublishablePlan: async () => {
            throw new Error("must not run");
          },
        },
      ),
    ).rejects.toThrow("Source commits changed");
    expect(recorded).toBe(false);
  });
});

describe("local candidate distribution", () => {
  it("keeps the default local and preserves explicit operator selection", () => {
    expect(candidateDistribution({})).toBe("self-hosted");
    expect(candidateDistribution({ OPENKALS_DISTRIBUTION: "self-hosted" })).toBe("self-hosted");
    expect(
      releaseBuildEnvironment({ OPENKALS_DISTRIBUTION: "self-hosted" }).OPENKALS_DISTRIBUTION,
    ).toBe("self-hosted");
  });
});

describe("credential-independent local candidate", () => {
  it("requires explicit opt-in and never submits or publishes", () => {
    expect(parseReleaseBuildArgs(["--local-only", "--out", "/tmp/local"], {})).toMatchObject({
      localOnly: true,
      execute: false,
    });
    const steps = createReleaseBuildSteps({ ...input, localOnly: true });
    expect(steps.map((step) => step.id)).toEqual(["build", "verify-local-app", "verify-local-dmg"]);
    expect(steps[0].args).toContain("-c.mac.identity=-");
    expect(steps[0].args).toContain("-c.mac.timestamp=none");
    expect(steps[0].args).toContain("-c.mac.notarize=false");
    expect(steps[0].args).toContain("never");
    expect(steps.some((step) => step.command === "xcrun")).toBe(false);
  });
});
