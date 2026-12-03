import path from "node:path";

/** Real Factory station components, with an explicitly scripted run and a real daemon permission. */
export function factoryPermissionPluginSource(input: {
  agentId: string;
  workspaceId: string;
  cwd: string;
  stale: boolean;
  factorySourceRoot: string;
  factoryId: string;
  stationId: string;
}) {
  const factory = input.factorySourceRoot;
  return `import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { WatchPane } from ${JSON.stringify(path.join(factory, "factory-panes.client.tsx"))};
import { createFloorStyles } from ${JSON.stringify(path.join(factory, "factory-floor-kit.client.tsx"))};
import { factoryRunControls } from ${JSON.stringify(path.join(factory, "factory-lifecycle.shared.ts"))};
const input = ${JSON.stringify(input)};
const task = { id: ${JSON.stringify(input.stationId)}, role: "checking", label: "Checker", status: "started", provider: "mock/ten-second-stream", dependsOn: [], agentId: input.agentId, attentionReason: "permission" };
function StationPanel({ host, theme, layout }) {
  const [sheetTask, setSheetTask] = useState(null);
  const [generation, setGeneration] = useState(input.stale ? 1 : 2);
  const snapshot = { factoryId: ${JSON.stringify(input.factoryId)}, executionWorkspaceId: input.workspaceId, activeStationId: task.id, activityRevision: 4, deliveryLabel: null, error: null, goal: "Scripted station permission check", packId: "fixture.v1", status: "running", pendingDecision: null, watch: { tasks: [task], spans: [], routing: { decidedTeam: ["Checker"], ran: [task.id], why: "Waiting for permission" } } };
  return <View style={{ flex: 1 }}>
    <Text>Scripted station permission regression</Text>
    {input.stale ? <Pressable accessibilityRole="button" accessibilityLabel="Refresh station" onPress={() => setGeneration(2)}><Text>Refresh station</Text></Pressable> : null}
    <WatchPane theme={theme} styles={createFloorStyles(theme, layout.compact)} compact={layout.compact}
      snapshot={snapshot} cwd={input.cwd} sheetTask={sheetTask} AgentPermissions={host.AgentPermissions}
      busy={false} stopping={false} pausing={false} resuming={false} recovering={false}
      activityRevision={4} stationControls={new Map([[task.id, { stationId: task.id, generation, status: "started", controlState: null, pauseError: null, provider: task.provider }]])}
      stationProviderOptions={[]} stationControlPending={{}} stationControlErrors={{}} stationControlsReadError={null}
      runControls={factoryRunControls({ status: "running", engineAttached: true, activityRevision: 4, controls: [] })}
      onInspect={setSheetTask} onOpen={() => host.openAgent(task.agentId)} onHideSheet={() => setSheetTask(null)}
      onStationControl={async () => false} onStop={() => {}} onPause={() => {}} onResume={() => {}} onRecover={() => {}} />
  </View>;
}
export default function contribute(plugin) {
  plugin.addWorkspacePanel({ id: "station", title: "Permission station", icon: "Shield", context: "workspace", Component: StationPanel });
  plugin.addCommandCenterItem({ id: "station", title: "Permission station", icon: "Shield", context: "workspace", onSelect({ openPanel }) { openPanel("station"); } });
  return () => {};
}`;
}
