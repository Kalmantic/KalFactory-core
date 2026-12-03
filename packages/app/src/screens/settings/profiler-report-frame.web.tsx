import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  applyProfilerReportAppearance,
  profilerReportAppearance,
  type ProfilerReportAppearance,
} from "./profiler-report-appearance";

const frameDocumentStyle = {
  border: "none",
  width: "100%",
  height: "100%",
  background: "transparent",
} as const;

function ReportFrame({ html, appearance }: { html: string; appearance: ProfilerReportAppearance }) {
  const document = useMemo(
    () => applyProfilerReportAppearance(html, appearance),
    [html, appearance],
  );
  return (
    <View style={styles.frame} testID="settings-profiler-report-frame">
      <iframe title="Profiler report" sandbox="" srcDoc={document} style={frameDocumentStyle} />
    </View>
  );
}

export const ProfilerReportFrame = withUnistyles(ReportFrame, (theme) => ({
  appearance: profilerReportAppearance(theme),
}));

const styles = StyleSheet.create((theme) => ({
  frame: {
    height: 720,
    width: "100%",
    backgroundColor: theme.colors.surface0,
  },
}));
