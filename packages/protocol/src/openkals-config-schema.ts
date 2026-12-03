import { z } from "zod";

const TCP_PORT_RANGE_PATTERN = /^(\d{1,5})-(\d{1,5})$/;

export const openKalsServicePortAllocationSchema = z
  .object({
    range: z.string().trim().regex(TCP_PORT_RANGE_PATTERN).optional(),
    portScript: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine(
    (value) => value.range !== undefined || value.portScript !== undefined,
    "Expected range or portScript",
  )
  .refine((value) => {
    if (!value.range) return true;
    const match = TCP_PORT_RANGE_PATTERN.exec(value.range);
    if (!match) return false;
    const start = Number(match[1]);
    const end = Number(match[2]);
    return start >= 1 && end <= 65_535 && start <= end;
  }, "Expected an inclusive TCP port range from 1-65535");

export function normalizeLifecycleCommands(commands: unknown): string[] {
  if (typeof commands === "string") {
    return commands.trim().length > 0 ? [commands] : [];
  }
  if (!Array.isArray(commands)) {
    return [];
  }
  return commands.filter((command): command is string => {
    return typeof command === "string" && command.trim().length > 0;
  });
}

export const openKalsLifecycleCommandRawSchema = z.union([z.string(), z.array(z.string())]);

export const openKalsScriptEntryRawSchema = z
  .object({
    type: z.unknown().optional(),
    command: z.unknown().optional(),
    port: z.unknown().optional(),
  })
  .passthrough();

export const openKalsWorktreeConfigRawSchema = z
  .object({
    setup: openKalsLifecycleCommandRawSchema.optional(),
    teardown: openKalsLifecycleCommandRawSchema.optional(),
    terminals: z.unknown().optional(),
    servicePorts: openKalsServicePortAllocationSchema.optional(),
  })
  .passthrough();

export const openKalsMetadataGenerationEntrySchema = z
  .object({
    instructions: z.string().optional(),
  })
  .passthrough()
  .catch({});

export const openKalsMetadataGenerationSchema = z
  .object({
    title: openKalsMetadataGenerationEntrySchema.optional(),
    branchName: openKalsMetadataGenerationEntrySchema.optional(),
    commitMessage: openKalsMetadataGenerationEntrySchema.optional(),
    pullRequest: openKalsMetadataGenerationEntrySchema.optional(),
  })
  // COMPAT(projectMetadataAgentTitle): `agentTitle` project metadata prompts were removed
  // in v0.1.96; keep legacy openkals.json parseable until 2026-12-16.
  .passthrough()
  .catch({});

export const openKalsConfigRawSchema = z
  .object({
    worktree: openKalsWorktreeConfigRawSchema.optional(),
    scripts: z.record(z.string(), openKalsScriptEntryRawSchema).optional(),
    metadataGeneration: openKalsMetadataGenerationSchema.optional(),
  })
  .passthrough();

export const WorktreeConfigSchema = openKalsWorktreeConfigRawSchema
  .extend({
    setup: z.unknown().optional().transform(normalizeLifecycleCommands),
    teardown: z.unknown().optional().transform(normalizeLifecycleCommands),
  })
  .passthrough()
  .catch({ setup: [], teardown: [] });

export const ScriptEntrySchema = openKalsScriptEntryRawSchema.catch({});

export const openKalsConfigSchema = openKalsConfigRawSchema
  .extend({
    worktree: WorktreeConfigSchema.optional(),
    scripts: z.record(z.string(), ScriptEntrySchema).optional().catch({}),
    metadataGeneration: openKalsMetadataGenerationSchema.optional(),
  })
  .passthrough()
  .catch({});

export const openKalsConfigRevisionSchema = z.object({
  mtimeMs: z.number(),
  size: z.number(),
});

export const ProjectConfigRpcErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("project_not_found") }),
  z.object({ code: z.literal("invalid_project_config") }),
  z.object({
    code: z.literal("stale_project_config"),
    currentRevision: openKalsConfigRevisionSchema.nullable(),
  }),
  z.object({ code: z.literal("write_failed") }),
]);

export type openKalsScriptEntryRaw = z.infer<typeof openKalsScriptEntryRawSchema>;
export type openKalsMetadataGenerationEntry = z.infer<typeof openKalsMetadataGenerationEntrySchema>;
export type openKalsMetadataGeneration = z.infer<typeof openKalsMetadataGenerationSchema>;
export type openKalsServicePortAllocation = z.infer<typeof openKalsServicePortAllocationSchema>;
export type openKalsConfigRaw = z.infer<typeof openKalsConfigRawSchema>;
export type openKalsConfig = z.infer<typeof openKalsConfigSchema>;
export type openKalsConfigRevision = z.infer<typeof openKalsConfigRevisionSchema>;
export type ProjectConfigRpcError = z.infer<typeof ProjectConfigRpcErrorSchema>;
