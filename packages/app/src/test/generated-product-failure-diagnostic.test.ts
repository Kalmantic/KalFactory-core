import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachCommittedCompletionManifest,
  retainGeneratedProductDiagnosticFileSnapshot,
  retainProductCompletionOrDiagnostic,
  retainTerminalNonVerifiedProductDiagnostic,
  writeCompletionManifestPair,
  writeGeneratedProductFailureDiagnostic,
  writeGeneratedProductPreCaptureRunDiagnostic,
  type GeneratedProductDiagnosticFile,
} from "../../e2e/support/helpers/generated-product-failure-diagnostic";
import {
  factoryHostReceiptPathForEvidence,
  type FactorySnapshot,
} from "../../e2e/support/helpers/factory-local";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

async function retainFixtureFile(
  directories: readonly string[],
  name: string,
  body: string,
): Promise<GeneratedProductDiagnosticFile> {
  const bytes = Buffer.from(body);
  await Promise.all(
    directories.map(async (directory) => {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, name), bytes);
    }),
  );
  return { name, bytes: bytes.byteLength, sha256: sha256(bytes) };
}

describe("generated product failure diagnostics", () => {
  it("snapshots a changing live diagnostic file from one read", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-live-diagnostic-file-"));
    temporaryDirectories.push(root);
    const source = path.join(root, "daemon.log");
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    const captured = Buffer.from("terminal checkpoint bytes\n");
    await writeFile(source, captured);

    const retained = await retainGeneratedProductDiagnosticFileSnapshot({
      source,
      name: "isolated-daemon.log",
      testDirectory,
      stableDirectory,
      afterSourceRead: async () => {
        await rm(source);
      },
    });

    expect(retained).toEqual({
      name: "isolated-daemon.log",
      bytes: captured.byteLength,
      sha256: sha256(captured),
    });
    await expect(readFile(path.join(testDirectory, retained.name))).resolves.toEqual(captured);
    await expect(readFile(path.join(stableDirectory, retained.name))).resolves.toEqual(captured);
  });

  it("keeps verified Host receipt selection strict for missing, ambiguous, and stale paths", () => {
    const receiptPath = "/evidence/factory-host/receipt.v1.json";
    const base: FactorySnapshot = {
      factoryId: "factory_tc127",
      revision: 1,
      status: "verified",
      watch: { tasks: [] },
    };

    expect(
      factoryHostReceiptPathForEvidence({
        ...base,
        runReport: { visual: [{ id: "look", status: "verified", path: receiptPath }] },
      }),
    ).toBe(receiptPath);
    expect(() =>
      factoryHostReceiptPathForEvidence({
        ...base,
        error: "Host receipt: /stale/receipt.v1.json",
        runReport: { visual: [] },
      }),
    ).toThrow("exactly one verified look receipt; found 0");
    expect(() =>
      factoryHostReceiptPathForEvidence({
        ...base,
        runReport: {
          visual: [
            { id: "look", status: "verified", path: receiptPath },
            { id: "look", status: "verified", path: "/other/receipt.v1.json" },
          ],
        },
      }),
    ).toThrow("exactly one verified look receipt; found 2");

    expect(
      factoryHostReceiptPathForEvidence({
        ...base,
        status: "waiting_for_provider",
        error: "Checker paused.\nHost receipt: /diagnostic/receipt.v1.json\nRetry later.",
      }),
    ).toBe("/diagnostic/receipt.v1.json");
  });

  it("preserves the primary evidence error when diagnostic retention also fails", async () => {
    const primaryError = new Error("primary evidence failure");
    const diagnosticError = new Error("diagnostic write failure");

    const result = await retainProductCompletionOrDiagnostic({
      retainCompletion: async () => {
        throw primaryError;
      },
      retainDiagnostic: async () => {
        throw diagnosticError;
      },
    });

    expect(result).toEqual({ ok: false, primaryError, diagnosticError });
  });

  it("retains a terminal non-verified sealed product with provider and Host evidence mapping", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-terminal-product-diagnostic-"));
    temporaryDirectories.push(root);
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    const directories = [testDirectory, stableDirectory];
    const archive = await retainFixtureFile(directories, "sealed-product.tar", "sealed product");
    const hostPatch = await retainFixtureFile(directories, "source-host.patch", "host patch");
    const hostUntracked = await retainFixtureFile(
      directories,
      "source-host-untracked.json",
      '{"entries":[]}',
    );
    const pluginPatch = await retainFixtureFile(directories, "source-plugin.patch", "plugin patch");
    const pluginUntracked = await retainFixtureFile(
      directories,
      "source-plugin-untracked.json",
      '{"entries":[]}',
    );
    const hostReceipt = await retainFixtureFile(
      directories,
      "host-receipt.v1.json",
      '{"status":"passed"}',
    );
    const hostRequest = await retainFixtureFile(
      directories,
      "host-request.v1.json",
      '{"scenarios":[]}',
    );
    const sourceSnapshot = {
      revision: "0123456789abcdef",
      dirty: false,
      status: [],
      workingTreeDigest: "source-tree-digest",
    };
    const snapshot: FactorySnapshot = {
      factoryId: "factory_tc127",
      revision: 9,
      status: "needs_attention",
      deliveryLabel: null,
      runReport: {
        chains: [
          {
            makerProvider: "opencode/opencode-go/gpt-6-luna",
            checkerProvider: "claude/claude-opus-5",
            verdict: "accept",
          },
        ],
        visual: [{ id: "look", status: "failed", path: null }],
      },
      watch: { tasks: [] },
    };
    const primaryError = new Error("TC-127 Factory status=needs_attention");

    const result = await retainTerminalNonVerifiedProductDiagnostic({
      snapshot,
      primaryError,
      readCaptureCommit: async () => "a".repeat(40),
      retainDiagnostic: async (diagnostic) => {
        await writeGeneratedProductFailureDiagnostic({
          kind: diagnostic.kind,
          scenario: "tc-127-existing-brand",
          snapshot: diagnostic.snapshot,
          captureCommit: diagnostic.captureCommit,
          primaryError: diagnostic.primaryError,
          capturedAt: "2026-09-28T12:00:00.000Z",
          testDirectory,
          stableDirectory,
          archive,
          hostSource: { snapshot: sourceSnapshot, patch: hostPatch, untracked: hostUntracked },
          pluginSource: {
            snapshot: { ...sourceSnapshot, revision: "fedcba9876543210" },
            patch: pluginPatch,
            untracked: pluginUntracked,
          },
          additionalFiles: [hostRequest, hostReceipt],
          evidenceMapping: {
            hostBrowser: {
              status: "retained",
              request: hostRequest.name,
              receipt: hostReceipt.name,
            },
          },
        });
      },
    });

    expect(result).toEqual({ retained: true, captureCommit: "a".repeat(40) });
    const diagnostic = JSON.parse(
      await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
    );
    expect(diagnostic).toMatchObject({
      kind: "terminal-non-verified-product-diagnostic",
      completion: false,
      factory: {
        terminalStatus: "needs_attention",
        deliveryLabel: null,
        runReport: snapshot.runReport,
        productCaptureCommit: "a".repeat(40),
      },
      primaryError: primaryError.message,
      evidenceMapping: {
        hostBrowser: { status: "retained", receipt: hostReceipt.name },
      },
    });
    expect(diagnostic.files).toContainEqual(hostReceipt);
    expect(diagnostic.files).toContainEqual(hostRequest);
    expect(await readFile(path.join(testDirectory, "diagnostic.json"), "utf8")).toBe(
      await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
    );
    await expect(
      access(path.join(stableDirectory, "completion-manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("retains a terminal run without manufacturing sealed-product completion evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-pre-capture-diagnostic-"));
    temporaryDirectories.push(root);
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    const directories = [testDirectory, stableDirectory];
    const hostPatch = await retainFixtureFile(directories, "source-host.patch", "host patch");
    const hostUntracked = await retainFixtureFile(
      directories,
      "source-host-untracked.json",
      '{"entries":[]}',
    );
    const pluginPatch = await retainFixtureFile(directories, "source-plugin.patch", "plugin patch");
    const pluginUntracked = await retainFixtureFile(
      directories,
      "source-plugin-untracked.json",
      '{"entries":[]}',
    );
    const overlay = await retainFixtureFile(
      directories,
      "factory-overlay.json",
      '{"error":"provider wait"}',
    );
    const daemonLog = await retainFixtureFile(
      directories,
      "isolated-daemon.log",
      "checkpoint mismatch\n",
    );
    const screenshot = await retainFixtureFile(
      directories,
      "terminal-pre-cleanup.png",
      "png bytes",
    );
    const sourceSnapshot = {
      revision: "0123456789abcdef",
      dirty: false,
      status: [],
      workingTreeDigest: "source-tree-digest",
    };
    const snapshot: FactorySnapshot = {
      factoryId: "factory_tc126",
      revision: 4,
      status: "waiting_for_provider",
      error: "Saved Factory progress does not match this Factory.",
      watch: {
        tasks: [
          {
            id: "station_maker",
            role: "implementation",
            status: "failed",
          },
        ],
      },
    };
    const primaryError = new Error("TC-126 terminal failure");
    const captureError = Object.assign(new Error("module-captures.json missing"), {
      code: "ENOENT",
    });
    let sealedRetentions = 0;
    let fallbackRetentions = 0;
    let observedPrimaryError: unknown;

    const result = await retainTerminalNonVerifiedProductDiagnostic({
      snapshot,
      primaryError,
      readCaptureCommit: async () => {
        throw captureError;
      },
      retainDiagnostic: async () => {
        sealedRetentions += 1;
      },
      retainWithoutCapture: async (diagnostic) => {
        fallbackRetentions += 1;
        observedPrimaryError = diagnostic.primaryError;
        await writeGeneratedProductPreCaptureRunDiagnostic({
          scenario: "tc-126-new-product",
          snapshot: diagnostic.snapshot,
          primaryError: diagnostic.primaryError,
          captureError: diagnostic.captureError,
          capturedAt: "2026-09-30T12:00:00.000Z",
          testDirectory,
          stableDirectory,
          hostSource: { snapshot: sourceSnapshot, patch: hostPatch, untracked: hostUntracked },
          pluginSource: {
            snapshot: { ...sourceSnapshot, revision: "fedcba9876543210" },
            patch: pluginPatch,
            untracked: pluginUntracked,
          },
          additionalFiles: [overlay, daemonLog, screenshot],
          evidenceMapping: {
            overlay: { status: "retained", file: overlay.name },
            daemonLog: { status: "retained", file: daemonLog.name },
          },
          runnerArtifacts: {
            outputDirectory: "/runner/output",
            expectedAfterTeardown: ["trace.zip", "video.webm", "test-failed-1.png"],
          },
        });
      },
    });

    expect(result).toEqual({ retained: true, captureCommit: null });
    expect(sealedRetentions).toBe(0);
    expect(fallbackRetentions).toBe(1);
    expect(observedPrimaryError).toBe(primaryError);
    const diagnostic = JSON.parse(
      await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
    );
    expect(diagnostic).toMatchObject({
      kind: "terminal-pre-capture-run-diagnostic",
      completion: false,
      factory: { snapshot },
      productCapture: { status: "not-sealed", commit: null, archive: null },
      primaryError: primaryError.message,
      captureError: captureError.message,
    });
    expect(diagnostic.files).toEqual(expect.arrayContaining([overlay, daemonLog, screenshot]));
    expect(await readFile(path.join(testDirectory, "diagnostic.json"), "utf8")).toBe(
      await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
    );
    await expect(
      access(path.join(stableDirectory, "completion-manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rolls back both diagnostics when the pair commit fails after one target", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-diagnostic-rollback-"));
    temporaryDirectories.push(root);
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    const directories = [testDirectory, stableDirectory];
    const archive = await retainFixtureFile(directories, "sealed-product.tar", "sealed product");
    const hostPatch = await retainFixtureFile(directories, "source-host.patch", "host patch");
    const hostUntracked = await retainFixtureFile(
      directories,
      "source-host-untracked.json",
      '{"entries":[]}',
    );
    const pluginPatch = await retainFixtureFile(directories, "source-plugin.patch", "plugin patch");
    const pluginUntracked = await retainFixtureFile(
      directories,
      "source-plugin-untracked.json",
      '{"entries":[]}',
    );
    const sourceSnapshot = {
      revision: "0123456789abcdef",
      dirty: false,
      status: [],
      workingTreeDigest: "source-tree-digest",
    };

    await expect(
      writeGeneratedProductFailureDiagnostic({
        kind: "terminal-non-verified-product-diagnostic",
        scenario: "tc-127-existing-brand",
        snapshot: { factoryId: "factory_tc127", status: "needs_attention" },
        captureCommit: "a".repeat(40),
        primaryError: new Error("primary failure"),
        testDirectory,
        stableDirectory,
        archive,
        hostSource: { snapshot: sourceSnapshot, patch: hostPatch, untracked: hostUntracked },
        pluginSource: {
          snapshot: { ...sourceSnapshot, revision: "fedcba9876543210" },
          patch: pluginPatch,
          untracked: pluginUntracked,
        },
        afterDiagnosticTargetCommitted: async (_target, committedCount) => {
          if (committedCount === 1) throw new Error("injected diagnostic commit failure");
        },
      }),
    ).rejects.toThrow("injected diagnostic commit failure");

    for (const directory of directories) {
      await expect(access(path.join(directory, "diagnostic.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await readdir(directory)).filter((name) => name.includes("diagnostic.json"))).toEqual(
        [],
      );
    }
  });

  it.each([
    ["verified", "Verified"],
    ["working", null],
  ])("does not label %s state as a terminal failure diagnostic", async (status, deliveryLabel) => {
    let captureReads = 0;
    let retentions = 0;
    const result = await retainTerminalNonVerifiedProductDiagnostic({
      snapshot: {
        factoryId: "factory_tc127",
        status,
        deliveryLabel,
      },
      primaryError: new Error("not eligible"),
      readCaptureCommit: async () => {
        captureReads += 1;
        return "a".repeat(40);
      },
      retainDiagnostic: async () => {
        retentions += 1;
      },
    });

    expect(result).toEqual({ retained: false, stage: "ineligible" });
    expect(captureReads).toBe(0);
    expect(retentions).toBe(0);
  });

  it("rolls back both completion manifests when the pair commit fails after creation", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-completion-rollback-"));
    temporaryDirectories.push(root);
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    await expect(
      writeCompletionManifestPair({
        manifest: { schemaVersion: 1, completion: true },
        testDirectory,
        stableDirectory,
        afterTargetCommitted: async (_target, committedCount) => {
          if (committedCount === 2) throw new Error("injected post-manifest failure");
        },
      }),
    ).rejects.toThrow("injected post-manifest failure");
    await expect(
      access(path.join(testDirectory, "completion-manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      access(path.join(stableDirectory, "completion-manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps committed completion evidence when Playwright attachment fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openkals-completion-attachment-"));
    temporaryDirectories.push(root);
    const testDirectory = path.join(root, "test");
    const stableDirectory = path.join(root, "stable");
    await writeCompletionManifestPair({
      manifest: { schemaVersion: 1, completion: true },
      testDirectory,
      stableDirectory,
    });
    const attachmentError = new Error("attachment transport failed");
    let reported: unknown;
    const result = await attachCommittedCompletionManifest({
      attach: async () => {
        throw attachmentError;
      },
      onFailure: (error) => {
        reported = error;
      },
    });

    expect(result).toEqual({ attached: false, error: attachmentError });
    expect(reported).toBe(attachmentError);
    await expect(
      readFile(path.join(testDirectory, "completion-manifest.json"), "utf8"),
    ).resolves.toContain('"completion": true');
    await expect(
      readFile(path.join(stableDirectory, "completion-manifest.json"), "utf8"),
    ).resolves.toContain('"completion": true');
  });

  it.each([
    "relative/receipt.v1.json",
    "/evidence/product-look.png",
    " /evidence/receipt.v1.json ",
  ])(
    "retains post-Verified evidence failure for rejected look path %s without completion evidence",
    async (lookPath) => {
      const root = await mkdtemp(path.join(tmpdir(), "openkals-product-diagnostic-"));
      temporaryDirectories.push(root);
      const testDirectory = path.join(root, "test");
      const stableDirectory = path.join(root, "stable");
      const directories = [testDirectory, stableDirectory];
      const archive = await retainFixtureFile(directories, "sealed-product.tar", "sealed product");
      const hostPatch = await retainFixtureFile(directories, "source-host.patch", "host patch");
      const hostUntracked = await retainFixtureFile(
        directories,
        "source-host-untracked.json",
        '{"entries":[]}',
      );
      const pluginPatch = await retainFixtureFile(
        directories,
        "source-plugin.patch",
        "plugin patch",
      );
      const pluginUntracked = await retainFixtureFile(
        directories,
        "source-plugin-untracked.json",
        '{"entries":[]}',
      );
      const sourceSnapshot = {
        revision: "0123456789abcdef",
        dirty: true,
        status: [" M changed.ts"],
        workingTreeDigest: "source-tree-digest",
      };

      const snapshot: FactorySnapshot = {
        factoryId: "factory_tc127",
        revision: 1,
        status: "verified",
        deliveryLabel: "Verified",
        runReport: {
          visual: [{ id: "look", status: "verified", path: lookPath }],
        },
        watch: { tasks: [] },
      };
      const result = await retainProductCompletionOrDiagnostic({
        retainCompletion: async () => {
          factoryHostReceiptPathForEvidence(snapshot);
        },
        retainDiagnostic: async (primaryError) => {
          await writeGeneratedProductFailureDiagnostic({
            kind: "post-verified-evidence-failure",
            scenario: "tc-127-existing-brand",
            snapshot,
            captureCommit: "capture-commit",
            primaryError,
            capturedAt: "2026-09-28T12:00:00.000Z",
            testDirectory,
            stableDirectory,
            archive,
            hostSource: { snapshot: sourceSnapshot, patch: hostPatch, untracked: hostUntracked },
            pluginSource: {
              snapshot: { ...sourceSnapshot, revision: "fedcba9876543210" },
              patch: pluginPatch,
              untracked: pluginUntracked,
            },
          });
        },
      });

      expect(result).toMatchObject({
        ok: false,
        primaryError: {
          message: `Verified look Host receipt path must be an absolute receipt.v1.json path; received ${JSON.stringify(lookPath)}.`,
        },
      });
      expect(result).not.toHaveProperty("diagnosticError");

      const diagnostic = JSON.parse(
        await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
      );
      expect(diagnostic).toMatchObject({
        kind: "post-verified-evidence-failure",
        completion: false,
        scenario: "tc-127-existing-brand",
        factory: {
          factoryId: "factory_tc127",
          terminalStatus: "verified",
          deliveryLabel: "Verified",
          runReport: {
            visual: [{ id: "look", status: "verified", path: lookPath }],
          },
          selectedVerifiedLookPath: lookPath,
          productCaptureCommit: "capture-commit",
        },
        source: {
          host: sourceSnapshot,
          plugin: { ...sourceSnapshot, revision: "fedcba9876543210" },
        },
      });
      expect(diagnostic.primaryError).toContain(JSON.stringify(lookPath));
      expect(diagnostic.files).toEqual(diagnostic.checksums);
      expect(diagnostic.files).toContainEqual(archive);
      await expect(
        access(path.join(testDirectory, "completion-manifest.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        access(path.join(stableDirectory, "completion-manifest.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(path.join(testDirectory, "diagnostic.json"), "utf8")).toBe(
        await readFile(path.join(stableDirectory, "diagnostic.json"), "utf8"),
      );
    },
  );
});
