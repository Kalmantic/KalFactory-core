import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import type { PairSentKind } from "./envelope";
import { useAgentDisplayName } from "./names";
import { PairSendSheet } from "./pair-send-sheet";
import { readSessionText } from "./send";
import type { PairColorSlot } from "./state";
import { usePairColorSlot, usePairPartnerId } from "./store";

export interface PendingPairSend {
  kind: PairSentKind;
  body: string;
}

interface PairContextValue {
  serverId: string;
  workspaceKey: string;
  agentId: string;
  selfName: string;
  partner: { agentId: string; name: string };
  /** The pair's colour slot; the pane edge and both tabs draw it. */
  color: PairColorSlot;
  /** Opens the send sheet for a message, a selected part, or the whole session. */
  requestSend: (send: PendingPairSend) => void;
  requestSendSession: () => Promise<void>;
}

const PairContext = createContext<PairContextValue | null>(null);

/** The pair this agent pane is in; null in every pane that is not paired. */
export function usePair(): PairContextValue | null {
  return useContext(PairContext);
}

/**
 * Gives an agent pane its pair. Message footers, the composer strip and the selection pill read
 * it from here, so none of them is handed the partner through props.
 */
export function PairProvider({
  serverId,
  workspaceId,
  agentId,
  onError,
  onNotice,
  children,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const partnerId = usePairPartnerId(workspaceKey, agentId);
  const color = usePairColorSlot(workspaceKey, agentId);
  const selfName = useAgentDisplayName(serverId, agentId);
  const partnerName = useAgentDisplayName(serverId, partnerId);
  const [pending, setPending] = useState<PendingPairSend | null>(null);
  const closeSheet = useCallback(() => setPending(null), []);
  const fallbackName = t("pairSplit.agent");
  const requestSendSession = useCallback(async () => {
    try {
      setPending({ kind: "session", body: await readSessionText({ serverId, agentId }) });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [agentId, onError, serverId]);
  const value = useMemo<PairContextValue | null>(
    () =>
      workspaceKey && partnerId && color !== null
        ? {
            serverId,
            workspaceKey,
            agentId,
            selfName: selfName ?? fallbackName,
            partner: { agentId: partnerId, name: partnerName ?? fallbackName },
            color,
            requestSend: setPending,
            requestSendSession,
          }
        : null,
    [
      agentId,
      color,
      fallbackName,
      partnerId,
      partnerName,
      requestSendSession,
      selfName,
      serverId,
      workspaceKey,
    ],
  );
  return (
    <PairContext.Provider value={value}>
      {children}
      {value && pending ? (
        <PairSendSheet
          serverId={serverId}
          fromName={value.selfName}
          to={value.partner}
          pending={pending}
          onClose={closeSheet}
          onError={onError}
          onNotice={onNotice}
        />
      ) : null}
    </PairContext.Provider>
  );
}
