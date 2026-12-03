import { useCallback, useSyncExternalStore } from "react";
import type { RunMode } from "./run-mode";

/**
 * The mode a chat runs in. The choice belongs to the chat, so a new chat starts
 * over with the detected mode and an untouched conversation keeps what the user
 * picked.
 */
const manualModes = new Map<string, RunMode>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function manualRunMode(agentId: string): RunMode | null {
  return manualModes.get(agentId) ?? null;
}

export function setManualRunMode(agentId: string, mode: RunMode): void {
  if (manualModes.get(agentId) === mode) return;
  manualModes.set(agentId, mode);
  emit();
}

/**
 * Opens a chat in a mode before its composer first renders, as Build Something
 * New and Work on a PR do. It does not notify, so it is safe in a render-time
 * initializer; nothing is subscribed to a chat that has not rendered.
 */
export function seedManualRunMode(agentId: string, mode: RunMode): void {
  manualModes.set(agentId, mode);
}

export function clearManualRunMode(agentId: string): void {
  if (!manualModes.has(agentId)) return;
  manualModes.delete(agentId);
  emit();
}

export interface RunModeControlState {
  mode: RunMode;
  /** The mode the user picked, when they picked one. */
  manual: RunMode | null;
  setMode: (mode: RunMode) => void;
}

export function useRunMode(agentId: string, detected: RunMode): RunModeControlState {
  const manual = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => manualRunMode(agentId),
    () => null,
  );
  const setMode = useCallback((next: RunMode) => setManualRunMode(agentId, next), [agentId]);
  return { mode: manual ?? detected, manual, setMode };
}
