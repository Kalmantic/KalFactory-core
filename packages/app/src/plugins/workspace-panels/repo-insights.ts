import type { PluginRepoInsights, PluginRepoInsightsResult } from "@openkals/plugin";
import { z } from "zod";

const PROFILER_PLUGIN_ID = "profiler";
const START_METHOD = "profiler.repo_insights.start.request";
const STATUS_METHOD = "profiler.repo_insights.status.request";
const sourceSchema = z.enum(["claude", "codex", "cursor"]);

const repoInsightsResultSchema = z
  .object({
    state: z.enum(["pending", "ready", "error"]),
    generatedAt: z.number().nullable(),
    coverage: z
      .object({
        sessions: z.number().int().nonnegative(),
        scannedRepo: z.boolean(),
        windowDays: z.number().positive(),
        maxSessionsPerSource: z.number().int().positive(),
        sources: z.array(z.string()),
        caveat: z.string(),
      })
      .nullable(),
    readiness: z
      .object({
        score: z.number(),
        checks: z
          .array(z.object({ label: z.string(), pass: z.boolean(), note: z.string() }))
          .max(50),
      })
      .nullable(),
    findings: z
      .array(
        z.object({
          ruleId: z.string(),
          lens: z.string(),
          severity: z.string(),
          title: z.string(),
          recommendation: z.string(),
          costLabel: z.string(),
          detail: z.string().max(1200).optional(),
          impact: z.string().max(1200).optional(),
          disclaimer: z.string().max(1200).nullable().optional(),
          cost: z
            .object({
              occurrences: z.number().int().nonnegative(),
              sessions: z.number().int().nonnegative(),
              wastedMs: z.number().nonnegative(),
            })
            .optional(),
          lastSeen: z.number().nonnegative().nullable().optional(),
        }),
      )
      .max(50),
    analysis: z
      .object({
        version: z.literal(1),
        totalFindings: z.number().int().nonnegative(),
        totalReadinessChecks: z.number().int().nonnegative(),
        warningCount: z.number().int().nonnegative(),
        warnings: z
          .array(
            z.object({
              source: sourceSchema.nullable(),
              kind: z.enum(["unavailable", "truncated", "unreadable", "analysis"]),
              count: z.number().int().positive(),
            }),
          )
          .max(20),
        sourceSessions: z
          .array(
            z.object({
              source: sourceSchema,
              sessions: z.number().int().nonnegative(),
            }),
          )
          .max(3),
      })
      .optional(),
    error: z.string().nullable(),
  })
  .refine((report) => {
    const analysis = report.analysis;
    if (!analysis) return true;
    const warningCount = analysis.warnings.reduce((total, warning) => total + warning.count, 0);
    const sources = analysis.sourceSessions.map((source) => source.source);
    const sourceSessionCount = analysis.sourceSessions.reduce(
      (total, source) => total + source.sessions,
      0,
    );
    const sessionCountsConsistent =
      !report.coverage || sourceSessionCount <= report.coverage.sessions;
    return (
      analysis.totalFindings >= report.findings.length &&
      analysis.totalReadinessChecks >= (report.readiness?.checks.length ?? 0) &&
      analysis.warningCount === warningCount &&
      sessionCountsConsistent &&
      new Set(sources).size === sources.length
    );
  }, "Inconsistent AIDA analysis coverage");

interface PluginRpcClient {
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
}

/** The directory is captured from the selected workspace, never supplied by plugin UI. */
export function createWorkspaceRepoInsights(
  client: PluginRpcClient,
  workspaceDirectory: string,
): PluginRepoInsights {
  const cwd = workspaceDirectory.trim();
  if (!cwd) throw new Error("A repository directory is required for AIDA analysis.");
  const read = async (method: string, refresh?: boolean): Promise<PluginRepoInsightsResult> => {
    const input =
      method === START_METHOD ? { cwd, ...(refresh ? { refresh: true } : {}) } : { cwd };
    return repoInsightsResultSchema.parse(
      await client.invokePluginRpc(PROFILER_PLUGIN_ID, method, input),
    );
  };
  return {
    start: (options) => read(START_METHOD, options?.refresh),
    status: () => read(STATUS_METHOD),
  };
}
