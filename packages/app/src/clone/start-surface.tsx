import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { FactoryAccessNotice } from "@/plugins/run-mode/factory-access-notice";
import type { RunMode } from "@/plugins/run-mode/run-mode";
import { RunModeEmptyState } from "@/plugins/run-mode/run-mode-empty-state";
import { CloneLine } from "./line";

export interface StartSlot {
  composer: ReactNode;
  form: ReactNode;
}

export function placedStart(
  terminalLaunch: boolean,
  otherWork: boolean,
  terminalComposer: ReactNode,
  chatComposer: ReactNode,
  formStack: ReactNode,
): StartSlot {
  if (terminalLaunch) return { composer: terminalComposer, form: formStack };
  if (otherWork) return { composer: chatComposer, form: formStack };
  return { composer: null, form: null };
}

export function LineHost({
  otherWork,
  runMode,
  serverId,
  onToggleOther,
  onAcceptGoal,
}: {
  otherWork: boolean;
  runMode: RunMode;
  serverId: string;
  onToggleOther: () => void;
  onAcceptGoal: (goal: string) => void;
}) {
  return (
    <View style={styles.host}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <CloneLine
          otherWork={otherWork}
          onToggleOther={onToggleOther}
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
