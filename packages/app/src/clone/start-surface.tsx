import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { FactoryAccessNotice } from "@/plugins/run-mode/factory-access-notice";
import type { RunMode } from "@/plugins/run-mode/run-mode";
import { RunModeEmptyState } from "@/plugins/run-mode/run-mode-empty-state";
import { StudioHome } from "@/studio/home";

export interface StartSlot {
  composer: ReactNode;
  form: ReactNode;
}

export function placedStart(
  terminalLaunch: boolean,
  activity: boolean,
  otherWork: boolean,
  terminalComposer: ReactNode,
  chatComposer: ReactNode,
  formStack: ReactNode,
): StartSlot {
  if (terminalLaunch && activity) return { composer: terminalComposer, form: null };
  if (otherWork) return { composer: chatComposer, form: formStack };
  return { composer: null, form: null };
}

export function LineHost({
  otherWork,
  activity,
  runMode,
  serverId,
  onToggleOther,
  onToggleActivity,
  onAcceptGoal,
}: {
  otherWork: boolean;
  activity: boolean;
  runMode: RunMode;
  serverId: string;
  onToggleOther: () => void;
  onToggleActivity: () => void;
  onAcceptGoal: (goal: string) => void;
}) {
  return (
    <View style={styles.host}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <StudioHome
          otherWork={otherWork}
          activity={activity}
          onToggleOther={onToggleOther}
          onToggleActivity={onToggleActivity}
          onAcceptGoal={onAcceptGoal}
        />
        {otherWork ? <RunModeEmptyState mode={runMode} /> : null}
        {otherWork ? <FactoryAccessNotice serverId={serverId} /> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  host: {
    flex: 1,
    width: "100%",
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingBottom: theme.spacing[6],
  },
}));
