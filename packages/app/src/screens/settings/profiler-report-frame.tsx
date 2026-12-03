import { useMemo } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  applyProfilerReportAppearance,
  nativeProfilerReportAppearance,
  profilerReportAppearance,
  type ProfilerReportAppearance,
} from "./profiler-report-appearance";

function ReportFrame({ html, appearance }: { html: string; appearance: ProfilerReportAppearance }) {
  const source = useMemo(
    () => ({ html: applyProfilerReportAppearance(html, appearance) }),
    [html, appearance],
  );
  return (
    <View style={styles.frame} testID="settings-profiler-report-frame">
      <WebView
        originWhitelist={["*"]}
        source={source}
        javaScriptEnabled={false}
        nestedScrollEnabled
        style={styles.web}
      />
    </View>
  );
}

export const ProfilerReportFrame = withUnistyles(ReportFrame, (theme) => ({
  appearance: nativeProfilerReportAppearance(profilerReportAppearance(theme)),
}));

const styles = StyleSheet.create((theme) => ({
  frame: {
    height: 720,
    width: "100%",
    backgroundColor: theme.colors.surface0,
  },
  web: {
    flex: 1,
    backgroundColor: "transparent",
  },
}));
