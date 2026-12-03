import { z } from "zod";

export const PROFILER_PLUGIN_ID = "profiler";
export const PROFILER_REPORT_METHOD = "profiler.report";

const findingSchema = z.object({
  ruleId: z.string(),
  lens: z.string(),
  severity: z.string(),
  title: z.string(),
  recommendation: z.string(),
  costLabel: z.string(),
  disclaimer: z.string().nullable(),
});

export const profilerReportSchema = z.object({
  generatedAt: z.number(),
  sessions: z.number(),
  goal: z.string().nullable(),
  findings: z.array(findingSchema),
  warnings: z.array(z.string()),
  html: z.string().optional(),
});

export type ProfilerReport = z.infer<typeof profilerReportSchema>;

export function parseProfilerReport(value: unknown): ProfilerReport {
  return profilerReportSchema.parse(value);
}

export interface ProfilerRepoOption {
  name: string;
  path: string;
}

export function profilerRepoOptions(
  projects: readonly { projectName: string; iconWorkingDir: string }[],
): ProfilerRepoOption[] {
  const seen = new Set<string>();
  const options: ProfilerRepoOption[] = [];
  for (const project of projects) {
    const path = project.iconWorkingDir.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const name = project.projectName.trim() || path.split("/").pop() || path;
    options.push({ name, path });
  }
  options.sort((left, right) => left.name.localeCompare(right.name));
  return options;
}

export function profilerReportInput(cwd: string | null): { cwd?: string } {
  const trimmed = cwd?.trim() ?? "";
  return trimmed ? { cwd: trimmed } : {};
}
