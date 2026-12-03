import { useCallback, useMemo, useState } from "react";
import { isNative } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import { Pressable, Text, View } from "react-native";
import { Factory, Pencil } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { getProviderIcon } from "@/components/provider-icons";
import { useSidebarModel } from "@/components/sidebar/sidebar-model";
import { projectSidebarContent } from "@/components/sidebar/project-content";
import { useProjectSavedSquads } from "@/components/sidebar/use-project-saved-squads";
import { useArchiveOneMessageChats } from "@/components/sidebar/use-archive-one-message-chats";
import type { ProjectSavedSquad } from "@/components/sidebar/project-saved-squads";
import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import { resolveAgentTabIconProvider, resolveAgentTabLabel } from "@/panels/agent-tab-identity";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { FactorySidebarRow } from "@/utils/factory-sidebar-summary";

function ProjectChatRow({
  agent,
  onNavigate,
  onRename,
}: {
  agent: Agent;
  onNavigate?: () => void;
  onRename: (agent: Agent) => void;
}) {
  const { t } = useTranslation();
  const Icon = getProviderIcon(resolveAgentTabIconProvider(agent.provider, agent.model));
  const label = resolveAgentTabLabel(agent.title, agent.cwd) ?? t("agentList.fallbackTitle");
  const open = useCallback(() => {
    if (!agent.workspaceId) return;
    onNavigate?.();
    navigateToWorkspace({
      serverId: agent.serverId,
      workspaceId: agent.workspaceId,
      target: { kind: "agent", agentId: agent.id },
    });
  }, [agent.id, agent.serverId, agent.workspaceId, onNavigate]);
  const rename = useCallback(() => onRename(agent), [agent, onRename]);
  // The rename pencil shows on hover; touch has no hover, so it stays visible there.
  const isCompact = useIsCompactFormFactor();
  const [hovered, setHovered] = useState(false);
  const enter = useCallback(() => setHovered(true), []);
  const leave = useCallback(() => setHovered(false), []);
  const showRename = hovered || isNative || isCompact;
  return (
    <View style={styles.row} onPointerEnter={enter} onPointerLeave={leave}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        style={styles.rowMain}
        testID={`sidebar-project-chat-${agent.serverId}-${agent.id}`}
        onPress={open}
      >
        <Icon size={14} color={styles.icon.color} />
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t("renameModal.rename")} ${label}`}
        onPress={rename}
        style={[styles.rename, showRename ? null : styles.renameHidden]}
        testID={`sidebar-project-chat-rename-${agent.serverId}-${agent.id}`}
      >
        <Pencil size={13} color={styles.icon.color} />
      </Pressable>
    </View>
  );
}

function ProjectSquadRow({
  squad,
  onNavigate,
}: {
  squad: FactorySidebarRow;
  onNavigate?: () => void;
}) {
  const open = useCallback(() => {
    if (!squad.workspaceId) return;
    onNavigate?.();
    navigateToWorkspace({
      serverId: squad.serverId,
      workspaceId: squad.workspaceId,
      target: {
        kind: "plugin",
        pluginId: "software-factory",
        panelId: "factory-floor",
        context: "workspace",
        panelContext: { factoryId: squad.factoryId, cwd: squad.cwd },
      },
    });
  }, [onNavigate, squad]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={squad.name}
      style={styles.rowMain}
      testID={`sidebar-project-squad-${squad.serverId}-${squad.factoryId}`}
      onPress={open}
    >
      <Factory size={14} color={styles.icon.color} />
      <Text style={styles.label} numberOfLines={1}>
        {squad.name}
      </Text>
    </Pressable>
  );
}

function SavedSquadRow({
  squad,
  onNavigate,
}: {
  squad: ProjectSavedSquad;
  onNavigate?: () => void;
}) {
  const open = useCallback(() => {
    onNavigate?.();
    navigateToWorkspace({
      serverId: squad.serverId,
      workspaceId: squad.workspaceId,
      target: {
        kind: "plugin",
        pluginId: "software-factory",
        panelId: "factory-squad-preview",
        context: "workspace",
        panelContext: { templateId: squad.templateId },
      },
    });
  }, [onNavigate, squad]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={squad.name}
      style={styles.rowMain}
      testID={`sidebar-project-saved-squad-${squad.serverId}-${squad.templateId}`}
      onPress={open}
    >
      <Factory size={14} color={styles.icon.color} />
      <Text style={styles.label} numberOfLines={1}>
        {squad.name}
      </Text>
    </Pressable>
  );
}

const NO_CHATS: readonly Agent[] = [];

/** Agent and Factory records are joined to their owning project before rendering. */
export function ProjectContentRows({
  project,
  squads,
  leadingRun: knownLeadingRun = null,
  onNavigate,
  onNewChat,
}: {
  project: SidebarProjectEntry;
  squads: readonly FactorySidebarRow[];
  /** The run the project's status speaks for; shown even when no workspace joins it here. */
  leadingRun?: FactorySidebarRow | null;
  onNavigate?: () => void;
  onNewChat?: () => void;
}) {
  const { t } = useTranslation();
  const { allProjects } = useSidebarModel();
  const sessions = useSessionStore((state) => state.sessions);
  const [renaming, setRenaming] = useState<Agent | null>(null);
  const fullProject = allProjects.find((entry) => entry.viewKey === project.viewKey) ?? project;
  const savedSquads = useProjectSavedSquads(fullProject);
  const content = useMemo(() => {
    const agents: Agent[] = [];
    for (const session of Object.values(sessions)) {
      if (!session) continue;
      agents.push(...(session.agents?.values() ?? []));
      agents.push(...(session.agentDetails?.values() ?? []));
    }
    return projectSidebarContent({ projects: [fullProject], agents, squads }).projects[0];
  }, [fullProject, sessions, squads]);
  const chats = useArchiveOneMessageChats(content?.chats ?? NO_CHATS);
  const rename = useCallback(
    async (title: string) => {
      if (!renaming) return;
      const client = getHostRuntimeStore().getClient(renaming.serverId);
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      await client.updateAgent(renaming.id, { name: title.trim() });
    },
    [renaming, t],
  );
  const closeRename = useCallback(() => setRenaming(null), []);
  const [chatsOpen, setChatsOpen] = useState(false);
  const toggleChats = useCallback(() => setChatsOpen((open) => !open), []);
  const chatsState = useMemo(() => ({ expanded: chatsOpen }), [chatsOpen]);
  // Saved templates are often named after the project; one row per name.
  const savedSquadRows = useMemo(() => {
    const seen = new Set<string>();
    return savedSquads.squads.filter((squad) => {
      const key = squad.name.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [savedSquads.squads]);
  if (!content) return null;
  // Every saved run carries the project's name, so listing them reads as duplicates. The
  // project shows its leading run (sorted first: the one that needs you, is working, or is
  // newest); the Floor lists the rest.
  const leadingRun = content.squads[0] ?? knownLeadingRun ?? undefined;
  return (
    <View testID={`sidebar-project-content-${project.viewKey}`}>
      {onNewChat ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("sidebar.sections.newChat")}
          style={styles.rowMain}
          onPress={onNewChat}
          testID={`sidebar-project-new-chat-${project.viewKey}`}
        >
          <Text style={styles.icon}>＋</Text>
          <Text style={styles.label}>{t("sidebar.sections.newChat")}</Text>
        </Pressable>
      ) : null}
      {chats.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={chatsState}
          onPress={toggleChats}
          style={styles.headingRow}
          testID={`sidebar-project-chats-toggle-${project.viewKey}`}
        >
          <Text style={styles.headingText}>
            {`${t("sidebar.sections.chats")} · ${String(chats.length)}`}
          </Text>
          <Text style={styles.chevron}>{chatsOpen ? "⌄" : "›"}</Text>
        </Pressable>
      ) : null}
      {(chatsOpen ? chats : []).map((agent) => (
        <ProjectChatRow
          key={JSON.stringify([agent.serverId, agent.id])}
          agent={agent}
          onNavigate={onNavigate}
          onRename={setRenaming}
        />
      ))}
      {leadingRun || savedSquadRows.length > 0 || savedSquads.unavailable ? (
        <Text style={styles.heading}>{t("sidebar.sections.squads")}</Text>
      ) : null}
      {savedSquadRows.map((squad) => (
        <SavedSquadRow
          key={JSON.stringify([squad.serverId, squad.templateId])}
          squad={squad}
          onNavigate={onNavigate}
        />
      ))}
      {savedSquads.unavailable ? (
        <Text style={styles.heading}>{t("sidebar.sections.squadsUnavailable")}</Text>
      ) : null}
      {leadingRun ? <ProjectSquadRow squad={leadingRun} onNavigate={onNavigate} /> : null}
      <AdaptiveRenameModal
        visible={renaming !== null}
        title={t("workspace.tabs.menu.renameAgent")}
        initialValue={renaming?.title ?? ""}
        onClose={closeRename}
        onSubmit={rename}
        maxLength={200}
        testID="sidebar-project-chat-rename-modal"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  heading: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginLeft: 28,
    marginTop: 10,
    marginBottom: 3,
  },
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 28,
    paddingLeft: 28,
    paddingRight: 8,
    marginTop: 6,
  },
  headingText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  chevron: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: { flexDirection: "row", alignItems: "center" },
  rowMain: {
    flex: 1,
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 28,
    paddingRight: 8,
  },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
  icon: { color: theme.colors.foregroundMuted },
  rename: { minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" },
  renameHidden: { opacity: 0 },
}));
