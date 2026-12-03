import { create } from "zustand";
import type { PluginProjectSelection } from "@openkals/plugin";
import type { AddProjectStartIntent } from "@/add-project-flow/model";

export interface AddProjectFlowRequest {
  id: number;
  preferredHostId?: string;
  intent?: AddProjectStartIntent;
  suggestedName?: string;
  selectionOnly?: boolean;
}

export type OpenAddProjectInput =
  | string
  | {
      preferredHostId?: string;
      intent?: AddProjectStartIntent;
      suggestedName?: string;
    };

interface AddProjectFlowStoreState {
  request: AddProjectFlowRequest | null;
  open: (input?: OpenAddProjectInput) => void;
  select: (input: {
    preferredHostId: string;
    intent?: AddProjectStartIntent;
    suggestedName?: string;
  }) => Promise<PluginProjectSelection | null>;
  complete: (requestId: number, serverId: string, project: PluginProjectSelection) => void;
  cancel: (requestId: number) => void;
  close: () => void;
}

let nextRequestId = 1;

function requestFromInput(input?: OpenAddProjectInput): AddProjectFlowRequest {
  if (typeof input === "string") {
    return { id: nextRequestId++, preferredHostId: input };
  }
  return {
    id: nextRequestId++,
    ...(input?.preferredHostId ? { preferredHostId: input.preferredHostId } : {}),
    ...(input?.intent ? { intent: input.intent } : {}),
    ...(input?.suggestedName ? { suggestedName: input.suggestedName } : {}),
  };
}

export const useAddProjectFlowStore = create<AddProjectFlowStoreState>((set, get) => {
  let settleSelection: ((value: PluginProjectSelection | null) => void) | null = null;
  function settle(value: PluginProjectSelection | null) {
    const complete = settleSelection;
    settleSelection = null;
    complete?.(value);
  }
  return {
    request: null,
    open(input) {
      settle(null);
      set({ request: requestFromInput(input) });
    },
    select(input) {
      settle(null);
      return new Promise((resolve) => {
        settleSelection = resolve;
        set({ request: { ...requestFromInput(input), selectionOnly: true } });
      });
    },
    complete(requestId, serverId, project) {
      const request = get().request;
      if (!request?.selectionOnly || request.id !== requestId) return;
      if (request.preferredHostId !== serverId) return;
      set({ request: null });
      settle(project);
    },
    cancel(requestId) {
      if (get().request?.id === requestId) get().close();
    },
    close() {
      set({ request: null });
      settle(null);
    },
  };
});
