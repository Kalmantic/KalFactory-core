import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react-native";
import { type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ICON_SIZE, type Theme } from "@/styles/theme";

export type AlertVariant = "default" | "info" | "success" | "warning" | "error";

export interface AlertProps {
  title?: string;
  description?: ReactNode;
  variant?: AlertVariant;
  icon?: ReactNode;
  children?: ReactNode;
  testID?: string;
}

const ThemedInfo = withUnistyles(Info);
const ThemedCheck = withUnistyles(CheckCircle2);
const ThemedWarning = withUnistyles(AlertTriangle);
const ThemedError = withUnistyles(XCircle);

const neutralIcon = (theme: Theme) => ({ color: theme.colors.foreground });
const captionIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const sendbackIcon = (theme: Theme) => ({ color: theme.colors.sendbackText });

export function Alert({
  title,
  description,
  variant = "default",
  icon,
  children,
  testID,
}: AlertProps) {
  const resolvedIcon = icon !== undefined ? icon : renderVariantIcon(variant);
  const hasDescription = description != null && description !== "";

  return (
    <View style={styles.container} testID={testID} accessibilityRole="alert">
      {resolvedIcon ? <View style={styles.iconSlot}>{resolvedIcon}</View> : null}
      <View style={styles.body}>
        {title ? (
          <Text style={variant === "error" ? styles.titleError : styles.title}>{title}</Text>
        ) : null}
        {hasDescription && typeof description === "string" ? (
          <Text style={styles.description}>{description}</Text>
        ) : null}
        {hasDescription && typeof description !== "string" ? (
          <View style={styles.descriptionSlot}>{description}</View>
        ) : null}
        {children ? <View style={styles.actions}>{children}</View> : null}
      </View>
    </View>
  );
}

function renderVariantIcon(variant: AlertVariant): ReactNode {
  if (variant === "info") return <ThemedInfo size={ICON_SIZE.sm} uniProps={captionIcon} />;
  if (variant === "success") return <ThemedCheck size={ICON_SIZE.sm} uniProps={neutralIcon} />;
  if (variant === "warning") return <ThemedWarning size={ICON_SIZE.sm} uniProps={captionIcon} />;
  if (variant === "error") return <ThemedError size={ICON_SIZE.sm} uniProps={sendbackIcon} />;
  return null;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    borderWidth: 0,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.none,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  iconSlot: {
    paddingTop: 2,
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  titleError: {
    color: theme.colors.sendbackText,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  descriptionSlot: {
    flexShrink: 1,
    minWidth: 0,
    gap: theme.spacing[2],
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[2],
    marginTop: theme.spacing[2],
  },
}));
