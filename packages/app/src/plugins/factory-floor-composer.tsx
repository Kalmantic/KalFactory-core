import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import ReanimatedAnimated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import { useWorkspaceAttachmentScopeKey } from "@/attachments/workspace-attachments-store";
import { Composer } from "@/composer";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { resolveComposerTrackTailClearance } from "@/composer/pill-styles";
import { COMPACT_FORM_FACTOR_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { useContainerWidthBelow } from "@/hooks/use-container-width";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { AgentTracks, hasAgentTracks } from "@/panels/agent-tracks";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { handoffFactoryDraft } from "./factory-floor-draft";
import { useArchiveFinishedSubagents, useSubagentsForParent } from "@/subagents";
import type { TodoEntry } from "@/types/stream";
import { openSidePanelView } from "@/workspace-tabs/side-panel";
import { captureDesktopEvent } from "@/desktop/analytics/desktop-analytics";
import {
  listFactoryFloorRecipients,
  listFactoryWatchStations,
  pickFactoryFloorRecipient,
  pickFactoryFloorSteerAgent,
  resolveFactoryFloorComposerKind,
  shouldBindFactoryFloorComposer,
} from "@/utils/factory-sidebar";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import type { MessagePayload } from "@/composer/types";
import {
  useFactoryFloorStartComposer,
  type FactoryFloorStartSlot,
} from "./factory-floor-start-slot";
import { factoryStartAttachmentsFromComposer } from "./factory-start-attachments";
import { submitFactoryFloorStart } from "./factory-floor-start-submission";

interface FactoryFloorStationAgent {
  id: string;
  workspaceId?: string | null;
  status: string;
  labels?: Readonly<Record<string, string>> | null;
  cwd?: string | null;
}

interface FloorSteerFacts {
  agentId: string | null;
}

const EMPTY_AGENTS: FactoryFloorStationAgent[] = [];
const EMPTY_STEER_FACTS: FloorSteerFacts = {
  agentId: null,
};
const EMPTY_ONLINE_SERVER_IDS: string[] = [];

function floorSteerFactsEqual(left: FloorSteerFacts, right: FloorSteerFacts): boolean {
  return left.agentId === right.agentId;
}

export function FactoryFloorComposer() {
  const agentId = useFactoryFloorSteerAgent();
  const startSlot = useFactoryFloorStartComposer();
  const { serverId, workspaceId, tabId } = usePaneContext();
  const { isPaneFocused } = usePaneFocus();
  const scope = JSON.stringify([serverId, workspaceId, tabId]);
  const previousRecipient = useRef<{ scope: string; agentId: string | null } | null>(null);
  const [draftRecipient, setDraftRecipient] = useState<{ scope: string; agentId: string } | null>(
    null,
  );
  const finishDraftHandoff = useCallback(() => setDraftRecipient(null), []);
  useEffect(() => {
    const previous = previousRecipient.current;
    previousRecipient.current = { scope, agentId };
    if (agentId && previous?.scope === scope && previous.agentId === null)
      setDraftRecipient({ scope, agentId });
  }, [scope, agentId]);
  const workspace = useWorkspace(serverId, workspaceId);
  const workspaceDirectory = workspace?.workspaceDirectory ?? "";

  if (!workspaceDirectory) {
    return null;
  }
  const composerKind = resolveFactoryFloorComposerKind({
    agentId,
    startSlotBound: startSlot !== null,
  });
  if (composerKind.kind === "bound") {
    return (
      <FactoryFloorComposerBound
        key={composerKind.agentId}
        agentId={composerKind.agentId}
        serverId={serverId}
        workspaceId={workspaceId}
        cwd={workspaceDirectory}
        isPaneFocused={isPaneFocused}
        handoffPendingDraft={draftRecipient?.scope === scope && draftRecipient.agentId === agentId}
        onDraftHandoffAttempted={finishDraftHandoff}
      />
    );
  }
  return (
    <FactoryFloorStartComposer
      key={`${serverId}:${workspaceId}`}
      serverId={serverId}
      workspaceId={workspaceId}
      cwd={workspaceDirectory}
      isPaneFocused={isPaneFocused}
      startSlot={startSlot}
    />
  );
}

function useFactoryFloorSteerAgent(): string | null {
  const { serverId, workspaceId } = usePaneContext();
  const workspace = useWorkspace(serverId, workspaceId);
  const workspaceDirectory = workspace?.workspaceDirectory ?? "";
  const facts = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!workspaceDirectory) {
        return EMPTY_STEER_FACTS;
      }
      const agents = state.sessions[serverId]?.agents?.values() ?? EMPTY_AGENTS;
      const recipients = listFactoryFloorRecipients({
        agents,
        workspaceId,
      });
      // Floor binds a watch station first (working, else first with an agent).
      // Recipient pick alone fails on multi-run folders and left the start banner
      // on live Watch Floors.
      const stations = listFactoryWatchStations({
        agents,
        workspaceId,
        workspaceDirectory,
      });
      return {
        agentId: pickFactoryFloorSteerAgent(stations) ?? pickFactoryFloorRecipient(recipients),
      };
    },
    floorSteerFactsEqual,
  );
  if (!shouldBindFactoryFloorComposer({ agentId: facts.agentId })) {
    return null;
  }
  return facts.agentId;
}

function FactoryFloorStartComposer({
  serverId,
  workspaceId,
  cwd,
  isPaneFocused,
  startSlot,
}: {
  serverId: string;
  workspaceId: string;
  cwd: string;
  isPaneFocused: boolean;
  startSlot: FactoryFloorStartSlot | null;
}) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const draftKey = `factory-floor-start:${serverId}:${workspaceId}`;
  const composer = useMemo(
    () => ({
      initialServerId: serverId,
      initialValues: { workingDir: cwd },
      isVisible: true,
      onlineServerIds: isConnected ? [serverId] : EMPTY_ONLINE_SERVER_IDS,
      lockedWorkingDir: cwd,
    }),
    [cwd, isConnected, serverId],
  );
  const startDraft = useAgentInputDraft({
    draftKey,
    composer,
  });
  const boundSlotOwner = useRef<FactoryFloorStartSlot["onChangeText"] | null>(null);
  useLayoutEffect(() => {
    if (!startSlot) {
      boundSlotOwner.current = null;
      return;
    }
    if (!startDraft.isHydrated || boundSlotOwner.current === startSlot.onChangeText) return;
    boundSlotOwner.current = startSlot.onChangeText;
    if (!startSlot.value && startDraft.text) startSlot.onChangeText(startDraft.text);
  }, [startSlot, startDraft.isHydrated, startDraft.text]);
  const editStartText = useCallback(
    (value: string) => {
      startDraft.editText(value);
      startSlot?.onChangeText(value);
    },
    [startDraft, startSlot],
  );
  const recipientUnavailable = startSlot === null;
  const handleSubmit = useCallback(
    async (payload?: MessagePayload) => {
      const provider = startDraft.composerState?.selectedProvider;
      const model = startDraft.composerState?.effectiveModelId;
      submitFactoryFloorStart(
        startSlot,
        {
          attachments: factoryStartAttachmentsFromComposer(
            payload?.attachments ?? startDraft.attachments,
          ),
        },
        () => startDraft.clear("sent"),
        t("composer.squad.agentNotReady"),
      );
      void captureDesktopEvent({
        name: "factory.started",
        properties: {
          source: "new-factory",
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
        },
      });
    },
    [startDraft, startSlot, t],
  );
  const composerState = startDraft.composerState;
  return (
    <FloorComposerShell>
      {(isCompactLayout) => (
        <>
          {recipientUnavailable ? (
            <Text
              accessibilityRole="alert"
              testID="factory-composer-unavailable"
              style={styles.unavailable}
            >
              {t("composer.squad.agentNotReady")}
            </Text>
          ) : null}
          <Composer
            agentId={draftKey}
            inputWrapperStyle={styles.composerInput}
            serverId={serverId}
            workspaceId={workspaceId}
            externalKeyboardShift
            isPaneFocused={isPaneFocused}
            onSubmitMessage={handleSubmit}
            value={startSlot?.value ?? startDraft.text}
            onChangeText={editStartText}
            textReplacementKey={startDraft.textReplacementKey}
            attachments={startDraft.attachments}
            onChangeAttachments={startDraft.setAttachments}
            cwd={cwd}
            clearDraft={startDraft.clear}
            autoFocus
            autoFocusKey={String(startDraft.attachmentFocusRequestId)}
            interruptWhenEmpty={false}
            primaryActionTone="neutral"
            isSubmitLoading={startSlot?.isSubmitLoading ?? Boolean(startSlot?.disabled)}
            isCompactLayout={isCompactLayout}
            commandDraftConfig={composerState?.commandDraftConfig}
            agentControls={composerState?.agentControls}
            readOnly={Boolean(startSlot?.disabled)}
            placeholder={recipientUnavailable ? t("composer.squad.draftPlaceholder") : undefined}
          />
        </>
      )}
    </FloorComposerShell>
  );
}

function FactoryFloorComposerBound({
  agentId,
  serverId,
  workspaceId,
  cwd,
  isPaneFocused,
  handoffPendingDraft,
  onDraftHandoffAttempted,
}: {
  agentId: string;
  serverId: string;
  workspaceId: string;
  cwd: string;
  isPaneFocused: boolean;
  handoffPendingDraft: boolean;
  onDraftHandoffAttempted: () => void;
}) {
  const isCompactFormFactor = useIsCompactFormFactor();
  const agentInputDraft = useAgentInputDraft({
    draftKey: buildDraftStoreKey({ serverId, agentId }),
  });
  const replaceAgentDraftText = agentInputDraft.replaceText;
  const pendingDraftKey = `factory-floor-start:${serverId}:${workspaceId}`;
  const pendingDraft = useAgentInputDraft({
    draftKey: handoffPendingDraft ? pendingDraftKey : buildDraftStoreKey({ serverId, agentId }),
  });
  useEffect(() => {
    if (!handoffPendingDraft || !pendingDraft.isHydrated || !agentInputDraft.isHydrated) return;
    const store = useDraftStore.getState();
    const targetKey = buildDraftStoreKey({ serverId, agentId });
    if (
      handoffFactoryDraft({
        store,
        sourceKey: pendingDraftKey,
        targetKey,
      })
    ) {
      // The input keeps its live keystrokes locally; a programmatic handoff
      // must also publish a replacement revision to its mounted text field.
      replaceAgentDraftText(store.getDraftInput(targetKey)?.text ?? "");
    }
    onDraftHandoffAttempted();
  }, [
    handoffPendingDraft,
    pendingDraft.isHydrated,
    agentInputDraft.isHydrated,
    replaceAgentDraftText,
    pendingDraftKey,
    serverId,
    agentId,
    onDraftHandoffAttempted,
  ]);

  const workspaceAttachmentScopeKey = useWorkspaceAttachmentScopeKey({
    serverId,
    cwd,
    workspaceId,
  });
  const attachmentScopeKeys = useMemo(
    () => [workspaceAttachmentScopeKey],
    [workspaceAttachmentScopeKey],
  );
  const handleOpenWorkspaceAttachment = useCallback(
    (attachment: WorkspaceComposerAttachment) => {
      if (attachment.kind !== "review") {
        return;
      }
      openSidePanelView({
        isCompact: isCompactFormFactor,
        workspaceKey: buildWorkspaceTabPersistenceKey({ serverId, workspaceId }),
        checkout: { serverId, cwd: attachment.attachment.cwd, isGit: true },
        view: "changes",
      });
    },
    [isCompactFormFactor, serverId, workspaceId],
  );
  const subagentRows = useSubagentsForParent({ serverId, parentAgentId: agentId });
  const tasks = useSessionStore((state): TodoEntry[] | undefined =>
    state.sessions[serverId]?.agentTasks.get(agentId),
  );
  const archiveFinishedSubagents = useArchiveFinishedSubagents({
    serverId,
    parentAgentId: agentId,
    rows: subagentRows,
  });
  const showAgentTracks = hasAgentTracks({
    subagentRows,
    tasks,
    archiveFinishedStatus: archiveFinishedSubagents.status,
  });
  const trackClearance = resolveComposerTrackTailClearance(isCompactFormFactor);

  return (
    <FloorComposerShell>
      {(isCompactLayout) => (
        <>
          {showAgentTracks ? (
            <View style={[styles.tracksRail, { height: trackClearance }]}>
              <AgentTracks
                serverId={serverId}
                subagentRows={subagentRows}
                tasks={tasks}
                archiveFinishedStatus={archiveFinishedSubagents.status}
                onArchiveFinished={archiveFinishedSubagents.archiveFinished}
              />
            </View>
          ) : null}
          <Composer
            agentId={agentId}
            inputWrapperStyle={styles.composerInput}
            serverId={serverId}
            workspaceId={workspaceId}
            externalKeyboardShift
            isPaneFocused={isPaneFocused}
            value={agentInputDraft.text}
            onChangeText={agentInputDraft.editText}
            textReplacementKey={agentInputDraft.textReplacementKey}
            attachments={agentInputDraft.attachments}
            attachmentScopeKeys={attachmentScopeKeys}
            onOpenWorkspaceAttachment={handleOpenWorkspaceAttachment}
            onChangeAttachments={agentInputDraft.setAttachments}
            cwd={cwd}
            clearDraft={agentInputDraft.clear}
            autoFocus
            autoFocusKey={String(agentInputDraft.attachmentFocusRequestId)}
            interruptWhenEmpty={false}
            primaryActionTone="neutral"
            isCompactLayout={isCompactLayout}
          />
        </>
      )}
    </FloorComposerShell>
  );
}

function FloorComposerShell({ children }: { children: (isCompactLayout: boolean) => ReactNode }) {
  const insets = useSafeAreaInsets();
  const isCompactFormFactor = useIsCompactFormFactor();
  const { onLayout: onInputAreaLayout, isBelow: isCompactComposerLayout } = useContainerWidthBelow(
    COMPACT_FORM_FACTOR_WIDTH,
    { initialIsBelow: isCompactFormFactor },
  );
  const { style: composerKeyboardStyle } = useKeyboardShiftStyle({
    mode: "translate",
  });
  const inputAreaStyle = useMemo(
    () => [styles.inputAreaWrapper, { paddingBottom: insets.bottom }, composerKeyboardStyle],
    [composerKeyboardStyle, insets.bottom],
  );
  return (
    <ReanimatedAnimated.View
      style={inputAreaStyle}
      onLayout={onInputAreaLayout}
      testID="factory-floor-composer"
    >
      {children(isCompactComposerLayout)}
    </ReanimatedAnimated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  composerInput: {
    borderRadius: 5,
  },
  inputAreaWrapper: {
    width: "100%",
  },
  tracksRail: {
    width: "100%",
    position: "relative",
  },
  unavailable: {
    paddingHorizontal: 16,
    paddingTop: 8,
    color: theme.colors.foregroundMuted,
    fontSize: 13,
  },
}));
