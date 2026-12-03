import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Mic, MicOff, Square } from "lucide-react-native";
import { FOOTER_HEIGHT } from "@/constants/layout";
import { useVoiceTelemetry } from "@/contexts/voice-context";
import type { VoiceRuntimePhase } from "@/voice/voice-runtime";
import { VolumeMeter } from "./volume-meter";

interface RealtimeVoiceOverlayProps {
  isMuted: boolean;
  isSwitching: boolean;
  phase: VoiceRuntimePhase;
  lastTranscript: string | null;
  onToggleMute: () => void;
  onStop: () => void;
}

const OVERLAY_BUTTON_SIZE = 44;
const OVERLAY_VERTICAL_PADDING = 8;

export function RealtimeVoiceOverlay({
  isMuted,
  isSwitching,
  phase,
  lastTranscript,
  onToggleMute,
  onStop,
}: RealtimeVoiceOverlayProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const { volume, isSpeaking } = useVoiceTelemetry();
  let status = t("realtimeVoice.status.listening");
  if (phase === "starting") status = t("realtimeVoice.status.starting");
  if (phase === "submitting" || phase === "waiting") {
    status = t("realtimeVoice.status.working");
  }
  if (phase === "playing") status = t("realtimeVoice.status.replying");
  if (phase === "stopping") status = t("realtimeVoice.status.stopping");
  const muteButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.muteButton,
      isMuted ? styles.muteButtonMuted : undefined,
      isSwitching ? styles.buttonDisabled : undefined,
    ],
    [isMuted, isSwitching],
  );
  const stopButtonStyle = useMemo(
    () => [styles.actionButton, styles.stopButton, isSwitching ? styles.buttonDisabled : undefined],
    [isSwitching],
  );
  return (
    <View style={styles.container}>
      <View style={styles.voiceFeedback}>
        <View style={styles.meterContainer}>
          <VolumeMeter
            volume={volume}
            isMuted={isMuted}
            isSpeaking={isSpeaking}
            orientation="horizontal"
            variant="compact"
          />
          <Text style={styles.statusText} accessibilityLiveRegion="polite">
            {status}
          </Text>
        </View>
        {lastTranscript ? (
          <Text
            style={styles.transcriptText}
            numberOfLines={1}
            testID="realtime-voice-transcript"
            accessibilityLiveRegion="polite"
          >
            {t("realtimeVoice.transcript", { text: lastTranscript })}
          </Text>
        ) : null}
      </View>

      <View style={styles.actionsContainer}>
        <Pressable
          onPress={onToggleMute}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={
            isMuted ? t("realtimeVoice.actions.unmute") : t("realtimeVoice.actions.mute")
          }
          style={muteButtonStyle}
        >
          {isMuted ? (
            <MicOff size={theme.iconSize.lg} color={theme.colors.surface0} strokeWidth={2.5} />
          ) : (
            <Mic size={theme.iconSize.lg} color={theme.colors.foreground} strokeWidth={2.5} />
          )}
        </Pressable>

        <Pressable
          onPress={onStop}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={t("realtimeVoice.actions.stop")}
          style={stopButtonStyle}
        >
          {isSwitching ? (
            <LoadingSpinner size="small" color={theme.colors.surface0} />
          ) : (
            <Square
              size={theme.iconSize.lg}
              color={theme.colors.surface0}
              fill={theme.colors.surface0}
              strokeWidth={2.5}
            />
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    height: FOOTER_HEIGHT,
    borderRadius: theme.borderRadius["2xl"],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: OVERLAY_VERTICAL_PADDING,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  voiceFeedback: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[1],
  },
  meterContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  transcriptText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    paddingHorizontal: theme.spacing[2],
  },
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.none,
    alignItems: "center",
    justifyContent: "center",
  },
  muteButton: {
    backgroundColor: theme.colors.surface0,
    borderWidth: 0,
  },
  muteButtonMuted: {
    backgroundColor: theme.colors.foreground,
  },
  stopButton: {
    backgroundColor: theme.colors.foreground,
    borderWidth: 0,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
