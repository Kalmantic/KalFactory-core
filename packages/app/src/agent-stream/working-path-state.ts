export const WORKING_PATH_DURATION_MS = 1800;
export const WORKING_PATH_PHASE_COUNT = 12;

export type WorkingPathPhase = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
export type WorkingPathSegmentState = "queued" | "complete" | "signal";

export const WORKING_PATH_STATIC_PHASE: WorkingPathPhase = 0;

export interface WorkingPathState {
  nodes: readonly [WorkingPathSegmentState, WorkingPathSegmentState, WorkingPathSegmentState];
  rails: readonly [WorkingPathSegmentState, WorkingPathSegmentState];
  activeHalo: {
    opacity: number;
    scale: number;
  };
}

const WORKING_PATH_NODES = ["complete", "signal", "queued"] as const;
const WORKING_PATH_RAILS = ["complete", "queued"] as const;
const ACTIVE_HALO_REST_OPACITY = 0.5;
const ACTIVE_HALO_PEAK_OPACITY = 0.12;
const ACTIVE_HALO_PEAK_SCALE = 1.35;

export function getWorkingPathPhase(nowMs: number): WorkingPathPhase {
  const elapsedMs =
    ((nowMs % WORKING_PATH_DURATION_MS) + WORKING_PATH_DURATION_MS) % WORKING_PATH_DURATION_MS;
  return Math.floor(
    (elapsedMs * WORKING_PATH_PHASE_COUNT) / WORKING_PATH_DURATION_MS,
  ) as WorkingPathPhase;
}

export function selectWorkingPathPhase({
  nowMs,
  reduceMotion,
}: {
  nowMs: number;
  reduceMotion: boolean;
}): WorkingPathPhase {
  return reduceMotion ? WORKING_PATH_STATIC_PHASE : getWorkingPathPhase(nowMs);
}

export function getWorkingPathState(phase: WorkingPathPhase): WorkingPathState {
  // The path always reads complete -> active -> queued. Only the halo breathes,
  // so animation never changes the meaning or moves the surrounding footer.
  const pulse = (1 - Math.cos((phase / WORKING_PATH_PHASE_COUNT) * Math.PI * 2)) / 2;
  return {
    nodes: WORKING_PATH_NODES,
    rails: WORKING_PATH_RAILS,
    activeHalo: {
      opacity:
        ACTIVE_HALO_REST_OPACITY - (ACTIVE_HALO_REST_OPACITY - ACTIVE_HALO_PEAK_OPACITY) * pulse,
      scale: 1 + (ACTIVE_HALO_PEAK_SCALE - 1) * pulse,
    },
  };
}
