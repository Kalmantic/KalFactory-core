import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  WORKSPACE_LABEL_COLORS,
  type WorkspaceLabelColor,
} from "@openkals/protocol/workspace-labels";
import { identityForeground } from "@/styles/identity-colors";
import type { Theme } from "@/styles/theme";

/**
 * Workspace-label color IDs remain part of the protocol, but first-party chrome renders them
 * through the shared neutral identity role. The name beside the dot carries the identity.
 */

/** Matches the status dot next to it in a menu row: small enough to mark, not to rank. */
const DOT_SIZE = 10;

/**
 * One stable mapping per color for the life of the module, for lucide glyphs that carry a
 * label's color (`withUnistyles` re-subscribes when `uniProps` changes identity). The scheme is
 * read inside the mapping, so switching themes repaints the glyph without a React render.
 */
export const WORKSPACE_LABEL_ICON_MAPPINGS: Record<
  WorkspaceLabelColor,
  (theme: Theme) => { color: string }
> = Object.fromEntries(
  WORKSPACE_LABEL_COLORS.map((color) => [
    color,
    (theme: Theme) => ({ color: identityForeground(color, theme.colorScheme) }),
  ]),
) as Record<WorkspaceLabelColor, (theme: Theme) => { color: string }>;

/** The mark that stands in for a label wherever its name is already spelled out beside it. */
export function WorkspaceLabelDot({ color }: { color: WorkspaceLabelColor }): ReactElement {
  return <View style={[styles.dot, fillStyle(color)]} />;
}

const styles = StyleSheet.create((theme) => ({
  dot: {
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    flexShrink: 0,
  },
  // Keep one registered style per wire ID so every compatible value can render without a
  // migration. All currently resolve to the same scheme-aware neutral role.
  fillViolet: { backgroundColor: identityForeground("violet", theme.colorScheme) },
  fillSky: { backgroundColor: identityForeground("sky", theme.colorScheme) },
  fillEmerald: { backgroundColor: identityForeground("emerald", theme.colorScheme) },
  fillOrange: { backgroundColor: identityForeground("orange", theme.colorScheme) },
  fillPink: { backgroundColor: identityForeground("pink", theme.colorScheme) },
  fillIndigo: { backgroundColor: identityForeground("indigo", theme.colorScheme) },
  fillTeal: { backgroundColor: identityForeground("teal", theme.colorScheme) },
  fillRed: { backgroundColor: identityForeground("red", theme.colorScheme) },
  fillAmber: { backgroundColor: identityForeground("amber", theme.colorScheme) },
  fillBlue: { backgroundColor: identityForeground("blue", theme.colorScheme) },
}));

// Read inside render, never into a module-scope table — see docs/unistyles.md.
function fillStyle(color: WorkspaceLabelColor) {
  switch (color) {
    case "violet":
      return styles.fillViolet;
    case "sky":
      return styles.fillSky;
    case "emerald":
      return styles.fillEmerald;
    case "orange":
      return styles.fillOrange;
    case "pink":
      return styles.fillPink;
    case "indigo":
      return styles.fillIndigo;
    case "teal":
      return styles.fillTeal;
    case "red":
      return styles.fillRed;
    case "amber":
      return styles.fillAmber;
    case "blue":
      return styles.fillBlue;
  }
}
