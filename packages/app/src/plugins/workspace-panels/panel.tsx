import type {
  PluginAgentPanelProps,
  PluginHostProps,
  PluginHost,
  PluginTheme,
  PluginWorkspacePanelProps,
} from "@openkals/plugin";
import { PluginClientStateProvider } from "@openkals/plugin/host";
import { CircleAlert } from "lucide-react-native";
import { useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { Platform, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import invariant from "tiny-invariant";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { usePaneContext } from "@/panels/pane-context";
import type { PanelDescriptor, PanelRegistration } from "@/panels/panel-registry";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspace, useWorkspaceExists } from "@/stores/session-store-hooks";
import type { Theme } from "@/styles/theme";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";
import { createPluginClientStateSource } from "../client-state/source";
import { toPluginTheme } from "../theme";
import { usePluginProjectActions } from "../use-project-actions";
import { resolvePluginIcon } from "../icons";
import { useInstalledPlugin } from "../registry";
import { PluginRuntimeBoundary } from "../runtime-boundary";
import { createPluginSurfaceRuntime } from "../surface-runtime";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import { reportPluginHostUsage } from "@/desktop/analytics/plugin-host-usage";
import { FactoryFloorComposer } from "../factory-floor-composer";
import { mountsFactoryFloorComposer } from "../factory-home";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { explicitHostProviderDefault } from "@/provider-selection/host-provider-preference";
import { loadHostProviderPreferences } from "@/provider-selection/host-provider-preference-storage";
import { EmbeddedAgentConversation } from "./embedded-agent-conversation";
import { EmbeddedAgentPermissions } from "./embedded-agent-permissions";
import { DEFAULT_APP_BASE_URL } from "@openkals/protocol/daemon-endpoints";
import { isWeb } from "@/constants/platform";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { getIsElectron } from "@/constants/platform";
import { PluginDocumentPreview } from "../document-preview";
import { downloadPluginDocument } from "../download-document";
import { pluginDocumentLink } from "../document-link";
import { usePluginDocumentPicker } from "../use-surface-tools";
import { InstructionEditor } from "../instruction-editor";
import { PluginIconButton } from "../icon-button";
import { buildHostWorkspaceOpenRoute, encodePluginPanelOpenIntent } from "@/utils/host-routes";
import { usePairPickerStore } from "@/pair-split/picker-store";
import { pluginPanelPresentation, pluginPanelResourceKey } from "./resource-context";
import { resolvePluginWorkspacePanel } from "./resolution";
import { createWorkspaceRepoInsights } from "./repo-insights";

const pluginThemeMapping = (theme: Theme) => ({
  theme: toPluginTheme(theme),
});

function resolvePlatform(): PluginHostProps["layout"]["platform"] {
  if (Platform.OS === "ios") return "ios";
  if (Platform.OS === "android") return "android";
  return "web";
}

function PluginPanelBody({ theme }: { theme: PluginTheme }) {
  const { serverId, workspaceId, target, retargetCurrentTab } = usePaneContext();
  const active = useRetainedPanelActive();
  invariant(target.kind === "plugin", "PluginPanel requires plugin target");
  const plugin = useInstalledPlugin(serverId, target.pluginId);
  const contribution = resolvePluginWorkspacePanel(plugin, target);
  const isFactoryFloor =
    contribution?.context === "workspace" && mountsFactoryFloorComposer(target.panelId);
  const profiler = useInstalledPlugin(serverId, "profiler");
  const workspaceExists = useWorkspaceExists(serverId, workspaceId);
  const workspace = useWorkspace(serverId, workspaceId);
  const agentExists = useSessionStore((state) => {
    if (target.context !== "agent") return null;
    const session = state.sessions[serverId];
    const agent = session?.agents.get(target.agentId) ?? session?.agentDetails.get(target.agentId);
    return (
      Boolean(agent) &&
      normalizeWorkspaceOpaqueId(agent?.workspaceId) === normalizeWorkspaceOpaqueId(workspaceId)
    );
  });
  const client = useHostRuntimeClient(serverId);
  const runtime = useMemo(
    () => createPluginSurfaceRuntime(client, target.pluginId),
    [client, target.pluginId],
  );
  const compact = useIsCompactFormFactor();
  const hosts = useHosts();
  const hostLabel = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
  const openWorkspace = useCallback(
    (
      nextWorkspaceId: string,
      panelId?: string,
      panelContext?: import("@openkals/plugin").PluginPanelContext,
    ) => {
      navigateToWorkspace({
        serverId,
        workspaceId: nextWorkspaceId,
        target: panelId
          ? {
              kind: "plugin",
              pluginId: target.pluginId,
              panelId,
              context: "workspace",
              ...(panelContext !== undefined ? { panelContext } : {}),
            }
          : undefined,
      });
    },
    [serverId, target.pluginId],
  );
  const setPanelContext = useCallback(
    (panelContext: import("@openkals/plugin").PluginPanelContext) => {
      if (target.context === "workspace") retargetCurrentTab({ ...target, panelContext });
    },
    [retargetCurrentTab, target],
  );
  const openAgent = useCallback(
    (agentId: string, options?: { pin?: boolean }) => {
      navigateToAgent({ serverId, agentId, pin: options?.pin === true });
    },
    [serverId],
  );
  const router = useRouter();
  const { pickProject, listProjects } = usePluginProjectActions(serverId);
  const repoInsights = useMemo(
    () =>
      isFactoryFloor && client && profiler && workspace?.workspaceDirectory
        ? createWorkspaceRepoInsights(client, workspace.workspaceDirectory)
        : undefined,
    [client, isFactoryFloor, profiler, workspace?.workspaceDirectory],
  );
  const openProviderSetup = useCallback(
    (providerId: string | null) => {
      if (!providerId) {
        router.push(buildSettingsHostSectionRoute(serverId, "providers"));
        return;
      }
      useProviderSettingsStore.getState().open({ serverId, provider: providerId });
    },
    [router, serverId],
  );
  const pickDocuments = usePluginDocumentPicker();
  const copyWorkspacePanelLink = useCallback(
    async (panelId: string, panelContext: import("@openkals/plugin").PluginPanelContext) => {
      if (
        !plugin?.workspacePanels.some(
          (panel) => panel.id === panelId && panel.context === "workspace",
        )
      )
        throw new Error("This panel is unavailable.");
      const baseUrl = isWeb && !getIsElectron() ? window.location.origin : DEFAULT_APP_BASE_URL;
      const route = buildHostWorkspaceOpenRoute(
        serverId,
        workspaceId,
        encodePluginPanelOpenIntent(target.pluginId, panelId, panelContext),
      );
      await copyToClipboard(new URL(route, baseUrl).toString());
    },
    [plugin, serverId, workspaceId, target.pluginId],
  );
  const openPairPicker = useCallback(
    (agentId: string) => {
      const agent = useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
      if (!agent || agent.archivedAt || agent.workspaceId !== workspaceId) return;
      usePairPickerStore.getState().open(agentId);
    },
    [serverId, workspaceId],
  );
  const copyWorkspaceFileLink = useCallback(
    async (path: string) => {
      if (!workspace?.workspaceDirectory) throw new Error("The workspace is unavailable.");
      const baseUrl = isWeb && !getIsElectron() ? window.location.origin : DEFAULT_APP_BASE_URL;
      await copyToClipboard(
        pluginDocumentLink({
          baseUrl,
          serverId,
          workspaceId,
          workspaceDirectory: workspace.workspaceDirectory,
          path,
        }),
      );
    },
    [serverId, workspaceId, workspace?.workspaceDirectory],
  );
  const host = useMemo<PluginHost>(
    () => ({
      id: serverId,
      label: hostLabel,
      openWorkspace,
      setPanelContext,
      openAgent,
      supportsAgentConversation: true,
      supportsCoworkerRuns: true,
      IconButton: PluginIconButton,
      DocumentPreview: PluginDocumentPreview,
      downloadDocument: downloadPluginDocument,
      copyWorkspaceFileLink,
      copyWorkspacePanelLink,
      openPairPicker,
      pickDocuments,
      InstructionEditor,
      supportsPluginPanelPrimaryAction: true,
      AgentConversation: EmbeddedAgentConversation,
      AgentPermissions: EmbeddedAgentPermissions,
      repoInsights,
      pickProject,
      listProjects,
      openProviderSetup,
      readLaunchProviderDefault: async (context: "factory_planning" | "factory_station") => {
        const store = await loadHostProviderPreferences();
        return explicitHostProviderDefault(store, serverId, context);
      },
      reportUsage: reportPluginHostUsage,
    }),
    [
      hostLabel,
      pickDocuments,
      copyWorkspaceFileLink,
      copyWorkspacePanelLink,
      openPairPicker,
      openAgent,
      openProviderSetup,
      openWorkspace,
      setPanelContext,
      pickProject,
      listProjects,
      repoInsights,
      serverId,
    ],
  );
  const layout = useMemo(() => ({ compact, platform: resolvePlatform() }), [compact]);
  const stateSource = useMemo(() => createPluginClientStateSource(serverId), [serverId]);

  if (!plugin || !contribution || !workspaceExists) {
    return <PluginPanelUnavailable />;
  }
  if (!runtime) {
    return <PluginPanelUnavailable message="Plugin host is offline." />;
  }

  let panel;
  let Surface: unknown;
  if (contribution.context === "workspace") {
    const props: PluginWorkspacePanelProps = {
      context: "workspace",
      active,
      theme,
      host,
      layout,
      workspaceId,
      ...(target.context === "workspace" && target.panelContext !== undefined
        ? { panelContext: target.panelContext }
        : {}),
    };
    const Component = contribution.Component;
    Surface = Component;
    panel = <Component {...props} />;
  } else if (agentExists && target.context === "agent") {
    const props: PluginAgentPanelProps = {
      context: "agent",
      theme,
      host,
      layout,
      workspaceId,
      agentId: target.agentId,
    };
    const Component = contribution.Component;
    Surface = Component;
    panel = <Component {...props} />;
  } else {
    return <PluginPanelUnavailable />;
  }

  if (isFactoryFloor) {
    panel = (
      <View style={styles.factoryFloor}>
        <View style={styles.factoryFloorBody}>{panel}</View>
        <FactoryFloorComposer />
      </View>
    );
  }

  return (
    <SurfaceErrorBoundary
      installation={plugin}
      Surface={Surface}
      key={`${serverId}/${target.pluginId}/${target.panelId}/${target.context}`}
    >
      <PluginRuntimeBoundary plugin={plugin} runtime={runtime}>
        <PluginClientStateProvider source={stateSource}>{panel}</PluginClientStateProvider>
      </PluginRuntimeBoundary>
    </SurfaceErrorBoundary>
  );
}

const ThemedPluginPanelBody = withUnistyles(PluginPanelBody);

function PluginPanel() {
  return <ThemedPluginPanelBody uniProps={pluginThemeMapping} />;
}

function PluginPanelUnavailable({
  message = "This plugin panel is unavailable.",
}: {
  message?: string;
}) {
  return (
    <View style={styles.unavailable}>
      <Text style={styles.unavailableText}>{message}</Text>
    </View>
  );
}

function usePluginPanelDescriptor(
  target: Extract<import("@/workspace-tabs/model").WorkspaceTabTarget, { kind: "plugin" }>,
  context: { serverId: string },
): PanelDescriptor {
  const plugin = useInstalledPlugin(context.serverId, target.pluginId);
  const panel = plugin?.workspacePanels.find(
    (contribution) => contribution.id === target.panelId && contribution.context === target.context,
  );
  if (!panel) {
    return {
      label: "Plugin unavailable",
      subtitle: target.pluginId,
      tooltip: "This plugin panel is unavailable",
      titleState: "ready",
      icon: CircleAlert,
      statusBucket: null,
    };
  }
  const presentation =
    target.context === "workspace" ? pluginPanelPresentation(target.panelContext) : null;
  return {
    label: presentation?.title ?? panel.title,
    subtitle: presentation?.subtitle ?? target.pluginId,
    tooltip: presentation
      ? `${presentation.title}${presentation.subtitle ? ` · ${presentation.subtitle}` : ""}`
      : panel.title,
    titleState: "ready",
    icon: resolvePluginIcon(panel.icon),
    statusBucket: null,
  };
}

export const pluginPanelRegistration: PanelRegistration<"plugin"> = {
  kind: "plugin",
  resourceKey: pluginPanelResourceKey,
  component: PluginPanel,
  useDescriptor: usePluginPanelDescriptor,
};

const styles = StyleSheet.create((theme) => ({
  factoryFloor: {
    flex: 1,
  },
  factoryFloorBody: {
    flex: 1,
    minHeight: 0,
  },
  unavailable: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
    backgroundColor: theme.colors.surface0,
  },
  unavailableText: {
    color: theme.colors.foregroundMuted,
  },
}));
