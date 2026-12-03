import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  openKalsConfigRawSchema,
  type openKalsConfigRaw,
  type openKalsConfigRevision,
  type ProjectConfigRpcError,
} from "@openkals/protocol/openkals-config-schema";
export {
  openKalsConfigRevisionSchema,
  ProjectConfigRpcErrorSchema,
  type openKalsConfigRevision,
  type ProjectConfigRpcError,
} from "@openkals/protocol/openkals-config-schema";

export const OPENKALS_CONFIG_FILE_NAME = "openkals.json";

export type ReadopenKalsConfigForEditResult =
  | { ok: true; config: openKalsConfigRaw | null; revision: openKalsConfigRevision | null }
  | { ok: false; error: ProjectConfigRpcError };

export type WriteopenKalsConfigForEditResult =
  | { ok: true; config: openKalsConfigRaw; revision: openKalsConfigRevision }
  | { ok: false; error: ProjectConfigRpcError };

export interface WriteopenKalsConfigForEditInput {
  repoRoot: string;
  config: openKalsConfigRaw;
  expectedRevision: openKalsConfigRevision | null;
}

export function resolveopenKalsConfigPath(repoRoot: string): string {
  return join(repoRoot, OPENKALS_CONFIG_FILE_NAME);
}

export function statopenKalsConfigPath(repoRoot: string): openKalsConfigRevision | null {
  const configPath = resolveopenKalsConfigPath(repoRoot);
  if (!existsSync(configPath)) {
    return null;
  }
  const stats = statSync(configPath);
  return {
    mtimeMs: stats.mtimeMs,
    size: stats.size,
  };
}

export function readopenKalsConfigJson(repoRoot: string): unknown {
  const configPath = resolveopenKalsConfigPath(repoRoot);
  if (!existsSync(configPath)) {
    return null;
  }
  return JSON.parse(readFileSync(configPath, "utf8"));
}

export function readopenKalsConfigForEdit(repoRoot: string): ReadopenKalsConfigForEditResult {
  try {
    const json = readopenKalsConfigJson(repoRoot);
    if (json === null) {
      return { ok: true, config: null, revision: null };
    }
    return {
      ok: true,
      config: openKalsConfigRawSchema.parse(json),
      revision: statopenKalsConfigPath(repoRoot),
    };
  } catch {
    return {
      ok: false,
      error: { code: "invalid_project_config" },
    };
  }
}

export function writeopenKalsConfigForEdit(
  input: WriteopenKalsConfigForEditInput,
): WriteopenKalsConfigForEditResult {
  const parsed = openKalsConfigRawSchema.safeParse(input.config);
  if (!parsed.success) {
    return { ok: false, error: { code: "invalid_project_config" } };
  }

  const configPath = resolveopenKalsConfigPath(input.repoRoot);
  const tempPath = join(
    input.repoRoot,
    `.${OPENKALS_CONFIG_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`,
  );

  try {
    writeFileSync(tempPath, `${JSON.stringify(parsed.data, null, 2)}\n`);
    const currentRevision = statopenKalsConfigPath(input.repoRoot);
    if (!openkalsConfigRevisionsEqual(currentRevision, input.expectedRevision)) {
      removeTempopenKalsConfig(tempPath);
      return {
        ok: false,
        error: { code: "stale_project_config", currentRevision },
      };
    }

    renameSync(tempPath, configPath);
    const revision = statopenKalsConfigPath(input.repoRoot);
    if (!revision) {
      return { ok: false, error: { code: "write_failed" } };
    }
    return { ok: true, config: parsed.data, revision };
  } catch {
    removeTempopenKalsConfig(tempPath);
    return { ok: false, error: { code: "write_failed" } };
  }
}

function openkalsConfigRevisionsEqual(
  left: openKalsConfigRevision | null,
  right: openKalsConfigRevision | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

function removeTempopenKalsConfig(tempPath: string): void {
  try {
    rmSync(tempPath, { force: true });
  } catch {
    // Best-effort cleanup only; callers need the original write outcome.
  }
}
