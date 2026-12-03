import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import {
  clampPairsPerWorkspace,
  DEFAULT_PAIRS_PER_WORKSPACE,
  normalizeStoredPairs,
  pairAgents,
  pairOf,
  partnerOf,
  unpairAgent,
  withoutAgents,
  type PairSendTarget,
  type PairsByWorkspace,
} from "./state";

interface PairSplitStore {
  pairs: PairsByWorkspace;
  /** The "Pairs per project" setting: how many pairs one workspace may hold. */
  maxPairsPerWorkspace: number;
  setMaxPairsPerWorkspace: (value: number) => void;
  /** Who each paired agent's composer sends to; not saved, so a reload starts on "self". */
  sendTargetByAgent: Record<string, PairSendTarget>;
  /** A new agent opened to pair with `leftAgentId`: its draft tab, until the agent starts. */
  pendingDraft: { workspaceKey: string; leftAgentId: string; draftTabId: string } | null;
  setPendingDraft: (pending: PairSplitStore["pendingDraft"]) => void;
  pair: (workspaceKey: string, leftAgentId: string, rightAgentId: string) => void;
  /** Ends the pair this agent is in; the workspace's other pairs stay. */
  unpair: (workspaceKey: string, agentId: string) => void;
  /** Ends every pair of the workspace whose agent is no longer among its agents. */
  reconcile: (workspaceKey: string, presentAgentIds: ReadonlySet<string>) => void;
  setSendTarget: (agentId: string, target: PairSendTarget) => void;
}

const StoredPairSchema = z.strictObject({
  left: z.string(),
  right: z.string(),
  color: z.number().optional(),
});

// Version 1 saved one `{ left, right }` per workspace. The schema still reads that shape, because
// the validated storage drops a saved blob that fails it; `normalizeStoredPairs` turns it into a
// list of one.
const PersistedSchema = z.strictObject({
  pairs: z.record(z.string(), z.union([StoredPairSchema, z.array(StoredPairSchema)])).optional(),
  maxPairsPerWorkspace: z.number().optional(),
});

type PersistedPairState = z.infer<typeof PersistedSchema>;

export function restorePersistedPairState(persisted: unknown): {
  pairs: PairsByWorkspace;
  maxPairsPerWorkspace: number;
} {
  const parsed = PersistedSchema.safeParse(persisted);
  const state = parsed.success ? parsed.data : {};
  return {
    pairs: normalizeStoredPairs(state.pairs),
    maxPairsPerWorkspace: clampPairsPerWorkspace(state.maxPairsPerWorkspace),
  };
}

export const usePairSplitStore = create<PairSplitStore>()(
  persist<PairSplitStore, [], [], PersistedPairState>(
    (set) => ({
      pairs: {},
      maxPairsPerWorkspace: DEFAULT_PAIRS_PER_WORKSPACE,
      setMaxPairsPerWorkspace: (value) =>
        set({ maxPairsPerWorkspace: clampPairsPerWorkspace(value) }),
      sendTargetByAgent: {},
      pendingDraft: null,
      setPendingDraft: (pendingDraft) => set({ pendingDraft }),
      pair: (workspaceKey, leftAgentId, rightAgentId) =>
        set((state) => {
          const pairs = pairAgents(
            state.pairs,
            workspaceKey,
            leftAgentId,
            rightAgentId,
            state.maxPairsPerWorkspace,
          );
          return pairs === state.pairs ? state : { pairs };
        }),
      unpair: (workspaceKey, agentId) =>
        set((state) => {
          const pairs = unpairAgent(state.pairs, workspaceKey, agentId);
          return pairs === state.pairs ? state : { pairs };
        }),
      reconcile: (workspaceKey, presentAgentIds) =>
        set((state) => {
          const pairs = withoutAgents(state.pairs, workspaceKey, presentAgentIds);
          return pairs === state.pairs ? state : { pairs };
        }),
      setSendTarget: (agentId, target) =>
        set((state) => ({ sendTargetByAgent: { ...state.sendTargetByAgent, [agentId]: target } })),
    }),
    {
      name: "pair-split-state",
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: (state) => ({
        pairs: state.pairs,
        maxPairsPerWorkspace: state.maxPairsPerWorkspace,
      }),
      version: 2,
      // Both versions load through `restorePersistedPairState`, so there is nothing to step.
      migrate: (persisted) => persisted as PersistedPairState,
      merge: (persisted, current) => ({ ...current, ...restorePersistedPairState(persisted) }),
    },
  ),
);

/** The partner of an agent in a workspace, for components. */
export function usePairPartnerId(workspaceKey: string | null, agentId: string | null) {
  return usePairSplitStore((state) =>
    workspaceKey && agentId ? partnerOf(state.pairs, workspaceKey, agentId) : null,
  );
}

/** The colour slot of the pair an agent is in; null when it is not paired. */
export function usePairColorSlot(workspaceKey: string | null, agentId: string | null) {
  return usePairSplitStore((state) =>
    workspaceKey && agentId ? (pairOf(state.pairs, workspaceKey, agentId)?.color ?? null) : null,
  );
}
