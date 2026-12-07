import { Text, View } from "react-native";
import { KalFactoryLogo } from "./icons/kal-factory-logo";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { APP_BRAND_NAME } from "@/constants/distribution";
import type { Theme } from "@/styles/theme";

const MARK = 28;

interface QuietFactoryLockupProps {
  markSize?: number;
}

/** The loading animation retains its slab geometry; product identity uses the shared factory icon. */
export function slabFaces(y: number) {
  return {
    top: `16,${y} 28,${y + 6} 16,${y + 12} 4,${y + 6}`,
    left: `4,${y + 6} 16,${y + 12} 16,${y + 15} 4,${y + 9}`,
    right: `16,${y + 12} 28,${y + 6} 28,${y + 9} 16,${y + 15}`,
  };
}

function MarkShape({ size, ink }: { size: number; ink: string }) {
  return <KalFactoryLogo size={size} color={ink} />;
}

const ThemedMarkShape = withUnistyles(MarkShape, (theme: Theme) => ({
  ink: theme.colors.foreground,
}));

export function QuietFactoryMark({ size = MARK }: { size?: number }) {
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={`${APP_BRAND_NAME} mark`}
      testID="app-identity-icon"
    >
      <ThemedMarkShape size={size} />
    </View>
  );
}

/** The KalFactory mark and product name. */
export function QuietFactoryLockup({ markSize = MARK }: QuietFactoryLockupProps) {
  return (
    <View testID="app-identity" style={styles.row} accessibilityRole="header">
      <QuietFactoryMark size={markSize} />
      <Text style={styles.word}>{APP_BRAND_NAME}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  word: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize["4xl"],
    fontWeight: theme.fontWeight.semibold,
    letterSpacing: -0.3,
  },
}));
