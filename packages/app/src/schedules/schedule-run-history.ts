import type { ScheduleRun } from "@openkals/protocol/schedule/types";

export interface ScheduleRunPresentation {
  label: "Running" | "Succeeded" | "Failed";
  variant: "warning" | "success" | "error";
  detail: string;
}

export function sortScheduleRunsNewestFirst(runs: readonly ScheduleRun[]): ScheduleRun[] {
  return [...runs].sort((left, right) => {
    const leftTime = Date.parse(left.startedAt);
    const rightTime = Date.parse(right.startedAt);
    const safeLeft = Number.isFinite(leftTime) ? leftTime : 0;
    const safeRight = Number.isFinite(rightTime) ? rightTime : 0;
    return safeRight - safeLeft;
  });
}

export function presentScheduleRun(run: ScheduleRun): ScheduleRunPresentation {
  if (run.status === "running") {
    return {
      label: "Running",
      variant: "warning",
      detail: run.output?.trim() || "Run in progress",
    };
  }
  if (run.status === "succeeded") {
    return {
      label: "Succeeded",
      variant: "success",
      detail: run.output?.trim() || "Run completed",
    };
  }
  return {
    label: "Failed",
    variant: "error",
    detail: run.error?.trim() || run.output?.trim() || "Run failed",
  };
}
