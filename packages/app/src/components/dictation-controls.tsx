import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useMemo } from "react";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { X, ArrowUp, RefreshCcw, Check, Mic } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { VolumeMeter } from "./volume-meter";
import { FOOTER_HEIGHT } from "@/constants/layout";
import type { DictationStatus } from "@/hooks/use-dictation";

interface DictationControlsProps {
  volume: number;
  duration: number;
  transcript?: string;
  isRecording: boolean;
  isProcessing: boolean;
  status: DictationStatus;
  onStart: () => void;
  onCancel: () => void;
  onAccept: () => void;
  onAcceptAndSend: () => void;
  onRetry?: () => void;
  onDiscard?: () => void;
  disabled?: boolean;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

export function DictationControls({
  volume,
  duration,
  isRecording,
  isProcessing,
  status,
  onStart,
  onCancel,
  onAccept,
  onAcceptAndSend,
  onRetry,
  onDiscard,
  disabled = false,
}: DictationControlsProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isFailed = status === "failed";
  const showActiveState = isRecording || isProcessing || isFailed;
  const actionsDisabled = isProcessing;
  const handleCancel = isFailed && onDiscard ? onDiscard : onCancel;

  const micButtonStyle = useMemo(
    () => [styles.micButton, disabled && styles.buttonDisabled],
    [disabled],
  );
  const timerTextStyle = useMemo(
    () => [styles.timerText, { color: theme.colors.foreground }],
    [theme.colors.foreground],
  );
  const cancelButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.actionButtonCancel,
      actionsDisabled && !isFailed ? styles.buttonDisabled : undefined,
    ],
    [actionsDisabled, isFailed],
  );

  if (!showActiveState) {
    return (
      <Pressable
        onPress={onStart}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t("message.dictation.start")}
        style={micButtonStyle}
      >
        <Mic size={theme.iconSize.md} color={theme.colors.foreground} />
      </Pressable>
    );
  }

  return (
    <View style={styles.activeContainer}>
      <View style={styles.meterWrapper}>
        <VolumeMeter volume={volume} isMuted={false} isSpeaking={false} orientation="horizontal" />
      </View>
      <Text style={timerTextStyle}>{formatDuration(duration)}</Text>
      <View style={styles.actionGroup}>
        <Pressable
          onPress={handleCancel}
          disabled={actionsDisabled && !isFailed}
          accessibilityLabel={t("message.dictation.cancel")}
          style={cancelButtonStyle}
        >
          <X size={theme.iconSize.sm} color={theme.colors.foreground} />
        </Pressable>
        {actionsDisabled ? (
          <View style={styles.loadingContainer}>
            <LoadingSpinner size="small" color={theme.colors.foreground} />
          </View>
        ) : null}
        {!actionsDisabled && isFailed ? (
          <Pressable
            onPress={onRetry}
            accessibilityLabel={t("message.dictation.retry")}
            style={[styles.actionButton, styles.actionButtonConfirm]}
          >
            <RefreshCcw size={theme.iconSize.sm} color={theme.colors.surface0} />
          </Pressable>
        ) : null}
        {!actionsDisabled && !isFailed ? (
          <>
            <Pressable
              onPress={onAccept}
              accessibilityLabel={t("message.dictation.insert")}
              style={[styles.actionButton, styles.actionButtonSecondary]}
            >
              <Check size={theme.iconSize.sm} color={theme.colors.foreground} />
            </Pressable>
            <Pressable
              onPress={onAcceptAndSend}
              accessibilityLabel={t("message.dictation.insertAndSend")}
              style={[styles.actionButton, styles.actionButtonConfirm]}
            >
              <ArrowUp size={theme.iconSize.sm} color={theme.colors.surface0} />
            </Pressable>
          </>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Full-width overlay variant for the agent input footer.
 * Uses blue background with white icons.
 */
interface DictationOverlayProps {
  volume: number;
  duration: number;
  transcript: string;
  isRecording: boolean;
  isProcessing: boolean;
  status: DictationStatus;
  errorText?: string;
  onCancel: () => void;
  onFinish: () => void;
  onRetry?: () => void;
  onDiscard?: () => void;
}

type DictationOverlayPhase = "idle" | "recording" | "processing" | "failed";

function resolveDictationOverlayPhase(props: DictationOverlayProps): DictationOverlayPhase {
  if (props.status === "failed") return "failed";
  if (props.isProcessing) return "processing";
  if (props.isRecording) return "recording";
  return "idle";
}

function DictationOverlayFeedback({
  phase,
  volume,
  duration,
  transcript,
  errorText,
  foreground,
  timerTextStyle,
  transcriptTextStyle,
}: {
  phase: DictationOverlayPhase;
  volume: number;
  duration: number;
  transcript: string;
  errorText?: string;
  foreground: string;
  timerTextStyle: object;
  transcriptTextStyle: object;
}) {
  const { t } = useTranslation();
  let statusText = t("message.dictation.listening");
  if (phase === "processing") statusText = t("message.dictation.transcribing");
  if (phase === "failed") statusText = t("message.dictation.failedTitle");

  let detailText = transcript.trim();
  if (phase === "failed") {
    detailText = errorText
      ? t("message.dictation.failed", { error: errorText })
      : t("message.dictation.failedRetry");
  } else if (!detailText) {
    detailText =
      phase === "processing"
        ? t("message.dictation.transcribingHint")
        : t("message.dictation.listeningHint");
  }

  const showMeter = phase === "recording" || phase === "processing";
  return (
    <View style={overlayStyles.centerContainer} testID="dictation-transcript-preview">
      <View style={overlayStyles.meterRow}>
        {showMeter ? (
          <VolumeMeter
            volume={volume}
            isMuted={false}
            isSpeaking={false}
            orientation="horizontal"
            variant="compact"
            color={foreground}
          />
        ) : null}
        <Text style={timerTextStyle} accessibilityLiveRegion="polite">
          {statusText}
        </Text>
        {showMeter ? (
          <Text style={timerTextStyle} importantForAccessibility="no">
            · {formatDuration(duration)}
          </Text>
        ) : null}
      </View>
      <Text
        numberOfLines={1}
        style={transcriptTextStyle}
        accessibilityLiveRegion={phase === "failed" ? "polite" : "none"}
      >
        {detailText}
      </Text>
    </View>
  );
}

function DictationOverlayActions({
  phase,
  foreground,
  accent,
  iconSize,
  confirmButtonStyle,
  retryButtonStyle,
  onFinish,
  onRetry,
}: {
  phase: DictationOverlayPhase;
  foreground: string;
  accent: string;
  iconSize: number;
  confirmButtonStyle: object;
  retryButtonStyle: object;
  onFinish: () => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (phase === "processing") {
    return (
      <View style={overlayStyles.loadingContainer}>
        <LoadingSpinner size="small" color={foreground} />
      </View>
    );
  }
  if (phase === "failed") {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t("message.dictation.retry")}
        style={retryButtonStyle}
      >
        <RefreshCcw size={iconSize} color={accent} strokeWidth={2.5} />
      </Pressable>
    );
  }
  if (phase === "recording") {
    return (
      <Pressable
        onPress={onFinish}
        accessibilityRole="button"
        accessibilityLabel={t("composer.voice.stopDictation")}
        style={confirmButtonStyle}
      >
        <Check size={iconSize} color={accent} strokeWidth={2.5} />
      </Pressable>
    );
  }
  return null;
}

export function DictationOverlay({
  volume,
  duration,
  transcript,
  isRecording,
  isProcessing,
  status,
  errorText,
  onCancel,
  onFinish,
  onRetry,
  onDiscard,
}: DictationOverlayProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const phase = resolveDictationOverlayPhase({
    volume,
    duration,
    transcript,
    isRecording,
    isProcessing,
    status,
    errorText,
    onCancel,
    onFinish,
    onRetry,
    onDiscard,
  });
  const isFailed = phase === "failed";
  const actionsDisabled = phase === "processing";
  const handleCancel = isFailed && onDiscard ? onDiscard : onCancel;

  const containerStyle = useMemo(
    () => [overlayStyles.container, { backgroundColor: theme.colors.accent }],
    [theme.colors.accent],
  );
  const overlayCancelButtonStyle = useMemo(
    () => [
      overlayStyles.cancelButton,
      actionsDisabled && !isFailed && overlayStyles.buttonDisabled,
    ],
    [actionsDisabled, isFailed],
  );
  const overlayTimerTextStyle = useMemo(
    () => [overlayStyles.timerText, { color: theme.colors.accentForeground }],
    [theme.colors.accentForeground],
  );
  const overlayTranscriptTextStyle = useMemo(
    () => [overlayStyles.transcriptText, { color: theme.colors.accentForeground, opacity: 0.95 }],
    [theme.colors.accentForeground],
  );
  const overlayRetryButtonStyle = useMemo(
    () => [overlayStyles.actionButton, { backgroundColor: theme.colors.accentForeground }],
    [theme.colors.accentForeground],
  );
  const overlayConfirmButtonStyle = overlayRetryButtonStyle;

  if (phase === "idle") {
    return null;
  }

  return (
    <View style={containerStyle}>
      <Pressable
        onPress={handleCancel}
        disabled={actionsDisabled && !isFailed}
        accessibilityRole="button"
        accessibilityLabel={t("message.dictation.cancel")}
        style={overlayCancelButtonStyle}
      >
        <X size={theme.iconSize.lg} color={theme.colors.accentForeground} strokeWidth={2.5} />
      </Pressable>

      <DictationOverlayFeedback
        phase={phase}
        volume={volume}
        duration={duration}
        transcript={transcript}
        errorText={errorText}
        foreground={theme.colors.accentForeground}
        timerTextStyle={overlayTimerTextStyle}
        transcriptTextStyle={overlayTranscriptTextStyle}
      />

      <View style={overlayStyles.actionButtonsContainer}>
        <DictationOverlayActions
          phase={phase}
          foreground={theme.colors.accentForeground}
          accent={theme.colors.accent}
          iconSize={theme.iconSize.lg}
          confirmButtonStyle={overlayConfirmButtonStyle}
          retryButtonStyle={overlayRetryButtonStyle}
          onFinish={onFinish}
          onRetry={onRetry}
        />
      </View>
    </View>
  );
}

const BUTTON_SIZE = 32;

const styles = StyleSheet.create((theme) => ({
  micButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  activeContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  meterWrapper: {
    width: 80,
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  actionGroup: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
  },
  actionButtonCancel: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  actionButtonSecondary: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  actionButtonConfirm: {
    borderColor: theme.colors.foreground,
    backgroundColor: theme.colors.foreground,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  loadingContainer: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  statusLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
}));

const OVERLAY_BUTTON_SIZE = 44;
const OVERLAY_VERTICAL_PADDING = 8;

const overlayStyles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    borderRadius: theme.borderRadius["2xl"],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: OVERLAY_VERTICAL_PADDING,
    height: FOOTER_HEIGHT,
  },
  cancelButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: "rgba(0, 0, 0, 0.15)",
    alignItems: "center",
    justifyContent: "center",
  },
  centerContainer: {
    flex: 1,
    minWidth: 0,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[1],
  },
  meterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[4],
  },
  timerText: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  transcriptText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
    paddingHorizontal: theme.spacing[2],
    opacity: 0.9,
  },
  actionButtonsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  loadingContainer: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
}));
