import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { RunMode } from "@/plugins/run-mode/run-mode";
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
  // The factory flow never opens the agent composer or the terminal.
  void terminalLaunch;
  void activity;
  void otherWork;
  void terminalComposer;
  void chatComposer;
  void formStack;
  return { composer: null, form: null };
}

export function LineHost({
  otherWork: _otherWork,
  activity,
  runMode: _runMode,
  serverId: _serverId,
  onToggleOther: _onToggleOther,
  onToggleActivity,
  onAcceptGoal: _onAcceptGoal,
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
      <StudioHome activity={activity} onToggleActivity={onToggleActivity} />
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  host: {
    flex: 1,
    width: "100%",
  },
}));
