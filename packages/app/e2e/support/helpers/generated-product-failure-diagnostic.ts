import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export interface GeneratedProductDiagnosticFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface GeneratedProductDiagnosticSourceSnapshot {
  revision: string;
  dirty: boolean;
  status: string[];
  workingTreeDigest: string;
}

export type GeneratedProductDiagnosticKind =
  | "pre-acceptance-product-diagnostic"
  | "post-verified-evidence-failure"
  | "terminal-non-verified-product-diagnostic"
  | "terminal-pre-capture-run-diagnostic";

interface DiagnosticVisualEntry {
  id?: string;
  status?: string;
  path?: string | null;
}

interface DiagnosticFactorySnapshot {
  factoryId?: string;
  status: string;
  deliveryLabel?: string | null;
  runReport?: {
    visual?: DiagnosticVisualEntry[];
    chains?: unknown[];
    catches?: unknown[];
  } | null;
}

interface DiagnosticSourceEvidence {
  snapshot: GeneratedProductDiagnosticSourceSnapshot;
  patch: GeneratedProductDiagnosticFile;
  untracked: GeneratedProductDiagnosticFile;
}

export interface WriteGeneratedProductFailureDiagnosticInput {
  kind: GeneratedProductDiagnosticKind;
  scenario: string;
  snapshot: DiagnosticFactorySnapshot;
  captureCommit: string;
  primaryError: unknown;
  capturedAt?: string;
  testDirectory: string;
  stableDirectory: string;
  archive: GeneratedProductDiagnosticFile;
  hostSource: DiagnosticSourceEvidence;
  pluginSource: DiagnosticSourceEvidence;
  additionalFiles?: readonly GeneratedProductDiagnosticFile[];
  evidenceMapping?: unknown;
  afterDiagnosticTargetCommitted?: (target: string, committedCount: number) => Promise<void>;
}

export interface WriteGeneratedProductPreCaptureRunDiagnosticInput {
  scenario: string;
  snapshot: DiagnosticFactorySnapshot;
  primaryError: unknown;
  captureError: unknown;
  capturedAt?: string;
  testDirectory: string;
  stableDirectory: string;
  hostSource: DiagnosticSourceEvidence;
  pluginSource: DiagnosticSourceEvidence;
  additionalFiles?: readonly GeneratedProductDiagnosticFile[];
  evidenceMapping?: unknown;
  runnerArtifacts?: unknown;
  afterDiagnosticTargetCommitted?: (target: string, committedCount: number) => Promise<void>;
}

export type TerminalProductDiagnosticResult =
  | { retained: true; captureCommit: string }
  | { retained: true; captureCommit: null }
  | {
      retained: false;
      stage: "ineligible" | "capture" | "retention";
      error?: unknown;
    };

export type ProductCompletionDiagnosticResult =
  | { ok: true }
  | {
      ok: false;
      primaryError: unknown;
      diagnosticError?: unknown;
    };

export type CompletionManifestAttachmentResult =
  | { attached: true }
  | { attached: false; error: unknown };

export async function retainProductCompletionOrDiagnostic(input: {
  retainCompletion: () => Promise<void>;
  retainDiagnostic: (primaryError: unknown) => Promise<void>;
}): Promise<ProductCompletionDiagnosticResult> {
  try {
    await input.retainCompletion();
    return { ok: true };
  } catch (primaryError) {
    try {
      await input.retainDiagnostic(primaryError);
      return { ok: false, primaryError };
    } catch (diagnosticError) {
      return { ok: false, primaryError, diagnosticError };
    }
  }
}

export async function retainTerminalNonVerifiedProductDiagnostic<
  Snapshot extends DiagnosticFactorySnapshot,
>(input: {
  snapshot: Snapshot | null;
  primaryError: unknown;
  readCaptureCommit: () => Promise<string>;
  retainDiagnostic: (input: {
    snapshot: Snapshot;
    captureCommit: string;
    kind: "terminal-non-verified-product-diagnostic";
    primaryError: unknown;
  }) => Promise<void>;
  retainWithoutCapture?: (input: {
    snapshot: Snapshot;
    kind: "terminal-pre-capture-run-diagnostic";
    primaryError: unknown;
    captureError: unknown;
  }) => Promise<void>;
}): Promise<TerminalProductDiagnosticResult> {
  const snapshot = input.snapshot;
  const terminal =
    snapshot !== null &&
    (Boolean(snapshot.deliveryLabel) ||
      snapshot.status === "verified" ||
      snapshot.status === "needs_attention" ||
      snapshot.status === "failed" ||
      snapshot.status === "waiting_for_provider");
  if (!snapshot || !terminal || snapshot.status === "verified") {
    return { retained: false, stage: "ineligible" };
  }

  const retainedSnapshot = structuredClone(snapshot) as Snapshot;
  let captureCommit: string;
  try {
    captureCommit = await input.readCaptureCommit();
  } catch (captureError) {
    if (!input.retainWithoutCapture) {
      return { retained: false, stage: "capture", error: captureError };
    }
    try {
      await input.retainWithoutCapture({
        snapshot: retainedSnapshot,
        kind: "terminal-pre-capture-run-diagnostic",
        primaryError: input.primaryError,
        captureError,
      });
      return { retained: true, captureCommit: null };
    } catch (error) {
      return { retained: false, stage: "retention", error };
    }
  }

  try {
    await input.retainDiagnostic({
      snapshot: retainedSnapshot,
      captureCommit,
      kind: "terminal-non-verified-product-diagnostic",
      primaryError: input.primaryError,
    });
    return { retained: true, captureCommit };
  } catch (error) {
    return { retained: false, stage: "retention", error };
  }
}

export async function writeGeneratedProductPreCaptureRunDiagnostic(
  input: WriteGeneratedProductPreCaptureRunDiagnosticInput,
): Promise<GeneratedProductDiagnosticFile> {
  const files = [
    input.hostSource.patch,
    input.hostSource.untracked,
    input.pluginSource.patch,
    input.pluginSource.untracked,
    ...(input.additionalFiles ?? []),
  ];
  if (new Set(files.map((file) => file.name)).size !== files.length) {
    throw new Error("Diagnostic evidence names must be unique.");
  }
  await Promise.all([
    verifyRetainedFiles(input.testDirectory, files),
    verifyRetainedFiles(input.stableDirectory, files),
  ]);

  const body = `${JSON.stringify(
    {
      schemaVersion: 1,
      kind: "terminal-pre-capture-run-diagnostic",
      completion: false,
      scenario: input.scenario,
      capturedAt: input.capturedAt ?? new Date().toISOString(),
      factory: {
        factoryId: input.snapshot.factoryId ?? null,
        terminalStatus: input.snapshot.status,
        deliveryLabel: input.snapshot.deliveryLabel ?? null,
        snapshot: input.snapshot,
      },
      productCapture: {
        status: "not-sealed",
        commit: null,
        archive: null,
      },
      primaryError: primaryErrorMessage(input.primaryError),
      captureError: primaryErrorMessage(input.captureError),
      evidenceMapping: input.evidenceMapping ?? null,
      runnerArtifacts: input.runnerArtifacts ?? null,
      source: {
        host: input.hostSource.snapshot,
        plugin: input.pluginSource.snapshot,
      },
      sourceEvidence: {
        host: { patch: input.hostSource.patch, untracked: input.hostSource.untracked },
        plugin: { patch: input.pluginSource.patch, untracked: input.pluginSource.untracked },
      },
      files,
      checksums: files.map(({ name, bytes, sha256: fileSha256 }) => ({
        name,
        bytes,
        sha256: fileSha256,
      })),
    },
    null,
    2,
  )}\n`;
  const metadata: GeneratedProductDiagnosticFile = {
    name: "diagnostic.json",
    bytes: Buffer.byteLength(body),
    sha256: sha256(Buffer.from(body)),
  };
  await writeDiagnosticPair({
    body,
    name: "diagnostic.json",
    testDirectory: input.testDirectory,
    stableDirectory: input.stableDirectory,
    afterTargetCommitted: input.afterDiagnosticTargetCommitted,
  });
  return metadata;
}

export async function writeCompletionManifestPair(input: {
  manifest: Record<string, unknown>;
  testDirectory: string;
  stableDirectory: string;
  afterTargetCommitted?: (target: string, committedCount: number) => Promise<void>;
}): Promise<void> {
  const body = `${JSON.stringify(input.manifest, null, 2)}\n`;
  const nonce = randomUUID();
  const targets = [
    path.join(input.stableDirectory, "completion-manifest.json"),
    path.join(input.testDirectory, "completion-manifest.json"),
  ];
  for (const target of targets) {
    try {
      await access(target);
      throw new Error(`Refusing to replace existing completion manifest ${target}`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing to replace")) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  const temporaryTargets = targets.map((target) => `${target}.partial-${nonce}`);
  const committedTargets: string[] = [];
  try {
    await Promise.all(
      temporaryTargets.map(async (temporary) => {
        await mkdir(path.dirname(temporary), { recursive: true });
        await writeFile(temporary, body, { flag: "wx" });
      }),
    );
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index]!;
      await rename(temporaryTargets[index]!, target);
      committedTargets.push(target);
      await input.afterTargetCommitted?.(target, committedTargets.length);
    }
  } catch (error) {
    const cleanup = await Promise.allSettled(
      [...temporaryTargets, ...committedTargets].map((target) => rm(target, { force: true })),
    );
    const cleanupErrors = cleanup.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (cleanupErrors.length > 0) {
      throw new Error(
        `Completion manifest commit failed and could not be rolled back: ${cleanupErrors.map(String).join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    await Promise.all(temporaryTargets.map((target) => rm(target, { force: true })));
  }
}

export async function attachCommittedCompletionManifest(input: {
  attach: () => Promise<void>;
  onFailure?: (error: unknown) => void;
}): Promise<CompletionManifestAttachmentResult> {
  try {
    await input.attach();
    return { attached: true };
  } catch (error) {
    input.onFailure?.(error);
    return { attached: false, error };
  }
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function primaryErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function retainGeneratedProductDiagnosticFileSnapshot(input: {
  source: string;
  name: string;
  testDirectory: string;
  stableDirectory: string;
  afterSourceRead?: () => Promise<void>;
}): Promise<GeneratedProductDiagnosticFile> {
  if (path.basename(input.name) !== input.name) {
    throw new Error(`Diagnostic evidence name must be a direct child: ${input.name}`);
  }
  const body = await readFile(input.source);
  await input.afterSourceRead?.();
  await Promise.all(
    [input.testDirectory, input.stableDirectory].map(async (directory) => {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, input.name), body);
    }),
  );
  return { name: input.name, bytes: body.byteLength, sha256: sha256(body) };
}

function verifiedLookPath(snapshot: DiagnosticFactorySnapshot): string | null {
  const verifiedLooks = (snapshot.runReport?.visual ?? []).filter(
    (entry) => entry.id === "look" && entry.status === "verified",
  );
  if (verifiedLooks.length !== 1) return null;
  return typeof verifiedLooks[0]?.path === "string" ? verifiedLooks[0].path : null;
}

async function verifyRetainedFiles(
  directory: string,
  files: readonly GeneratedProductDiagnosticFile[],
): Promise<void> {
  for (const file of files) {
    if (path.basename(file.name) !== file.name) {
      throw new Error(`Diagnostic evidence name must be a direct child: ${file.name}`);
    }
    const body = await readFile(path.join(directory, file.name));
    if (body.byteLength !== file.bytes || sha256(body) !== file.sha256) {
      throw new Error(`Diagnostic evidence checksum mismatch: ${path.join(directory, file.name)}`);
    }
  }
}

export async function writeGeneratedProductFailureDiagnostic(
  input: WriteGeneratedProductFailureDiagnosticInput,
): Promise<GeneratedProductDiagnosticFile> {
  const files = [
    input.archive,
    input.hostSource.patch,
    input.hostSource.untracked,
    input.pluginSource.patch,
    input.pluginSource.untracked,
    ...(input.additionalFiles ?? []),
  ];
  if (new Set(files.map((file) => file.name)).size !== files.length) {
    throw new Error("Diagnostic evidence names must be unique.");
  }
  await Promise.all([
    verifyRetainedFiles(input.testDirectory, files),
    verifyRetainedFiles(input.stableDirectory, files),
  ]);

  const runReport = {
    chains: input.snapshot.runReport?.chains ?? [],
    catches: input.snapshot.runReport?.catches ?? [],
    visual: input.snapshot.runReport?.visual ?? [],
  };
  const body = `${JSON.stringify(
    {
      schemaVersion: 1,
      kind: input.kind,
      completion: false,
      scenario: input.scenario,
      capturedAt: input.capturedAt ?? new Date().toISOString(),
      factory: {
        factoryId: input.snapshot.factoryId ?? null,
        terminalStatus: input.snapshot.status,
        deliveryLabel: input.snapshot.deliveryLabel ?? null,
        runReport,
        selectedVerifiedLookPath: verifiedLookPath(input.snapshot),
        productCaptureCommit: input.captureCommit,
      },
      primaryError: primaryErrorMessage(input.primaryError),
      evidenceMapping: input.evidenceMapping ?? null,
      source: {
        host: input.hostSource.snapshot,
        plugin: input.pluginSource.snapshot,
      },
      sourceEvidence: {
        host: { patch: input.hostSource.patch, untracked: input.hostSource.untracked },
        plugin: { patch: input.pluginSource.patch, untracked: input.pluginSource.untracked },
      },
      files,
      checksums: files.map(({ name, bytes, sha256: fileSha256 }) => ({
        name,
        bytes,
        sha256: fileSha256,
      })),
    },
    null,
    2,
  )}\n`;
  const metadata: GeneratedProductDiagnosticFile = {
    name: "diagnostic.json",
    bytes: Buffer.byteLength(body),
    sha256: sha256(Buffer.from(body)),
  };
  await writeDiagnosticPair({
    body,
    name: "diagnostic.json",
    testDirectory: input.testDirectory,
    stableDirectory: input.stableDirectory,
    afterTargetCommitted: input.afterDiagnosticTargetCommitted,
  });
  return metadata;
}

async function writeDiagnosticPair(input: {
  body: string;
  name: "diagnostic.json";
  testDirectory: string;
  stableDirectory: string;
  afterTargetCommitted?: (target: string, committedCount: number) => Promise<void>;
}): Promise<void> {
  const nonce = randomUUID();
  const targets = [
    path.join(input.stableDirectory, input.name),
    path.join(input.testDirectory, input.name),
  ];
  for (const target of targets) {
    try {
      await access(target);
      throw new Error(`Refusing to replace existing diagnostic ${target}`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing to replace")) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  const temporaryTargets = targets.map((target) => `${target}.partial-${nonce}`);
  const committedTargets: string[] = [];
  try {
    await Promise.all(
      temporaryTargets.map(async (temporary) => {
        await mkdir(path.dirname(temporary), { recursive: true });
        await writeFile(temporary, input.body, { flag: "wx" });
      }),
    );
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index]!;
      await rename(temporaryTargets[index]!, target);
      committedTargets.push(target);
      await input.afterTargetCommitted?.(target, committedTargets.length);
    }
  } catch (error) {
    const cleanup = await Promise.allSettled(
      [...temporaryTargets, ...committedTargets].map((target) => rm(target, { force: true })),
    );
    const cleanupErrors = cleanup.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (cleanupErrors.length > 0) {
      throw new Error(
        `Diagnostic commit failed and could not be rolled back: ${cleanupErrors.map(String).join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    await Promise.all(temporaryTargets.map((target) => rm(target, { force: true })));
  }
}
