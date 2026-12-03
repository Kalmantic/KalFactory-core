import { useSyncExternalStore } from "react";

export interface FactoryFloorStartSlot {
  value: string;
  disabled: boolean;
  isSubmitLoading?: boolean;
  onChangeText: (value: string) => void;
  onSubmit: (input?: {
    attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }>;
  }) => void;
}

let startSlot: FactoryFloorStartSlot | null = null;
const listeners = new Set<() => void>();

export function bindFactoryFloorStartComposer(next: FactoryFloorStartSlot | null): void {
  startSlot = next;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeFactoryFloorStartComposer(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFactoryFloorStartComposer(): FactoryFloorStartSlot | null {
  return startSlot;
}

export function useFactoryFloorStartComposer(): FactoryFloorStartSlot | null {
  return useSyncExternalStore(
    subscribeFactoryFloorStartComposer,
    getFactoryFloorStartComposer,
    getFactoryFloorStartComposer,
  );
}
