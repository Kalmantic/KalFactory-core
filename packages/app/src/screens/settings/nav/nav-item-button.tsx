import React, { useCallback, useMemo, type ReactElement } from "react";
import {
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { LucideIcon } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import type { AppNavItem, HostNavItem } from "./nav-items";

export type SettingsNavDisplayItem = AppNavItem | HostNavItem;

interface NavIconLeafProps {
  icon: LucideIcon;
  selected: boolean;
  size: number;
  foregroundColor: string;
  mutedColor: string;
}

function NavIconLeaf({
  icon: Icon,
  selected,
  size,
  foregroundColor,
  mutedColor,
}: NavIconLeafProps) {
  return <Icon size={size} color={selected ? foregroundColor : mutedColor} />;
}

const ThemedNavIcon = withUnistyles(NavIconLeaf, (theme: Theme) => ({
  size: theme.iconSize.md,
  foregroundColor: theme.colors.foreground,
  mutedColor: theme.colors.foregroundMuted,
}));

interface SettingsNavItemButtonProps<Item extends SettingsNavDisplayItem> {
  item: Item;
  label: string;
  compact: boolean;
  selected: boolean;
  highlighted: boolean;
  testID: string;
  onSelect: (item: Item) => void;
  onLayout: (event: LayoutChangeEvent) => void;
}

function baseItemStyle({ hovered = false }: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.item, hovered && styles.itemHovered];
}

export function SettingsNavItemButton<Item extends SettingsNavDisplayItem>({
  item,
  label,
  compact,
  selected,
  highlighted,
  testID,
  onSelect,
  onLayout,
}: SettingsNavItemButtonProps<Item>): ReactElement {
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const handlePress = useCallback(() => onSelect(item), [item, onSelect]);
  const style = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) => [
      ...baseItemStyle(state),
      compact && styles.itemCompact,
      selected && styles.itemSelected,
      highlighted && styles.itemHighlighted,
    ],
    [compact, highlighted, selected],
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onLayout={onLayout}
      onPress={handlePress}
      style={style}
      testID={testID}
    >
      {highlighted ? (
        <View pointerEvents="none" style={styles.highlightMarker} testID="settings-nav-highlight" />
      ) : null}
      <ThemedNavIcon icon={item.icon} selected={selected} />
      <Text style={[styles.label, selected && styles.labelSelected]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  item: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 38,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  itemCompact: {
    minHeight: 44,
  },
  itemHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  itemSelected: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  itemHighlighted: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  highlightMarker: {
    position: "absolute",
    left: 0,
    top: theme.spacing[1],
    bottom: theme.spacing[1],
    width: 2,
    borderRadius: theme.borderRadius.none,
    backgroundColor: theme.colors.foreground,
  },
  label: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.normal,
    flex: 1,
  },
  labelSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
}));
