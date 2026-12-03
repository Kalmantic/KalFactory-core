import { create } from "zustand";

/**
 * The pair picker is opened from an agent tab's menu, which is built outside React, and shown by
 * the workspace screen. This is the one thing they share.
 */
interface PairPickerStore {
  /** The agent whose tab asked to pair; null while the picker is closed. */
  agentId: string | null;
  open: (agentId: string) => void;
  close: () => void;
}

export const usePairPickerStore = create<PairPickerStore>()((set) => ({
  agentId: null,
  open: (agentId) => set({ agentId }),
  close: () => set({ agentId: null }),
}));
