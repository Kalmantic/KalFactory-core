import { Text, View } from "react-native";
import Svg, { Polygon } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { APP_BRAND_NAME } from "@/constants/distribution";
import type { Theme } from "@/styles/theme";

const MARK = 28;

interface QuietFactoryLockupProps {
  markSize?: number;
}

/**
 * Three isometric slabs, the top one Lemon: the Factory as a stack that builds
 * up, the same stack the boot loader assembles. No box: it sits on the ground
 * colour of the screen it is on, in both themes.
 */
export function slabFaces(y: number) {
  return {
    top: `16,${y} 28,${y + 6} 16,${y + 12} 4,${y + 6}`,
    left: `4,${y + 6} 16,${y + 12} 16,${y + 15} 4,${y + 9}`,
    right: `16,${y + 12} 28,${y + 6} 28,${y + 9} 16,${y + 15}`,
  };
}

const SLABS = [16, 10, 4] as const;

function MarkShape({
  size,
  ink,
  inkSoft,
  lemon,
  lemonSide,
}: {
  size: number;
  ink: string;
  inkSoft: string;
  lemon: string;
  lemonSide: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32">
      {SLABS.map((y, index) => {
        const faces = slabFaces(y);
        const isTop = index === SLABS.length - 1;
        return [
          <Polygon key={`${y}-l`} points={faces.left} fill={isTop ? lemonSide : inkSoft} />,
          <Polygon key={`${y}-r`} points={faces.right} fill={isTop ? lemonSide : ink} />,
          <Polygon
            key={`${y}-t`}
            points={faces.top}
            fill={isTop ? lemon : ink}
            opacity={isTop ? 1 : 0.18 + index * 0.1}
          />,
        ];
      })}
    </Svg>
  );
}

const ThemedMarkShape = withUnistyles(MarkShape, (theme: Theme) => ({
  ink: theme.colors.foreground,
  inkSoft: theme.colors.foregroundMuted,
  lemon: theme.colors.accent,
  lemonSide: "#C29A0C",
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

/** The stack mark with the brand name the website uses. */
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
