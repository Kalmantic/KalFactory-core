import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown } from "lucide-react-native";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import {
  createControlGeometry,
  resolveControlInteractionStyles,
  type FieldControlSize,
} from "@/components/ui/control-geometry";
import { Field } from "@/components/ui/form-field";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { AgentProfileGlyph } from "../internal/agent-profile-glyph";
import {
  AGENT_PROFILE_ICON_KEYS,
  resolveAgentProfileColor,
  resolveAgentProfileIconKey,
  type AgentProfileIconKey,
} from "../internal/profile-appearance";

const CELL_SIZE = 40;
const CELL_GAP = 4;
const GRID_COLUMNS = 5;
const CELL_ROW_WIDTH = GRID_COLUMNS * CELL_SIZE + (GRID_COLUMNS - 1) * CELL_GAP;
/** Matches `styles.body.padding`; both derive from `theme.spacing[3]`. */
const CELL_GRID_PADDING = 12;
const EMPTY_COMBOBOX_OPTIONS: ComboboxOption[] = [];
const ThemedChevronDown = withUnistyles(ChevronDown);

const foregroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * Locked, not a floor: an unlocked popover stretches to its 400px maximum and
 * the wrapping grid follows it to eight columns. Two spare pixels so a frame
 * border can never push the fifth cell onto its own row.
 */
const DESKTOP_WIDTH = CELL_ROW_WIDTH + CELL_GRID_PADDING * 2 + 2;

function IconCell({
  iconKey,
  selected,
  color,
  onSelect,
}: {
  iconKey: AgentProfileIconKey | null;
  selected: boolean;
  color: ReturnType<typeof resolveAgentProfileColor>;
  onSelect: (iconKey: AgentProfileIconKey | null) => void;
}) {
  const handlePress = useCallback(() => onSelect(iconKey), [iconKey, onSelect]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const cellStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.cell,
      Boolean(hovered) && styles.cellHovered,
      pressed && styles.cellPressed,
      selected && styles.cellSelected,
    ],
    [selected],
  );
  return (
    <Pressable
      onPress={handlePress}
      style={cellStyle}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={iconKey ?? "default"}
      testID={`agent-profile-icon-cell-${iconKey ?? "default"}`}
    >
      <AgentProfileGlyph
        {...(iconKey ? { icon: iconKey } : {})}
        color={color}
        size={ICON_SIZE.lg}
      />
    </Pressable>
  );
}

/**
 * Profile color IDs remain in storage and on the wire for compatibility, but Quiet Factory
 * renders identity neutrally. Icon changes preserve the saved color without exposing a control
 * that no longer has a visible effect.
 */
export function AgentProfileAppearanceField({
  label,
  icon,
  color,
  onChange,
  size = "md",
  disabled = false,
  testID,
  triggerTestID,
}: {
  label: string;
  icon: string;
  color: string;
  onChange: (next: { icon: string; color: string }) => void;
  size?: FieldControlSize;
  disabled?: boolean;
  testID?: string;
  triggerTestID?: string;
}): ReactElement {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const selectedIcon = resolveAgentProfileIconKey(icon);
  const selectedColor = resolveAgentProfileColor(color);

  const handleTriggerPress = useCallback(() => {
    if (disabled) {
      return;
    }
    setOpen((current) => !current);
  }, [disabled]);

  const handleIconSelect = useCallback(
    (next: AgentProfileIconKey | null) => {
      onChange({ icon: next ?? "", color });
      setOpen(false);
    },
    [color, onChange],
  );

  const triggerStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.trigger,
      size === "sm" ? styles.triggerSm : styles.triggerMd,
      styles.triggerIconOnly,
      resolveControlInteractionStyles(
        {
          controlRest: styles.controlRest,
          controlHover: styles.controlHover,
          controlActive: styles.controlActive,
          controlDisabled: styles.controlDisabled,
        },
        { hovered: Boolean(hovered), active: pressed || open, disabled },
      ),
    ],
    [disabled, open, size],
  );

  const header = useMemo(() => ({ title: label }), [label]);

  return (
    <Field label={label} testID={testID}>
      <View ref={anchorRef} collapsable={false}>
        <Pressable
          onPress={handleTriggerPress}
          disabled={disabled}
          style={triggerStyle}
          accessibilityRole="button"
          accessibilityLabel={label}
          testID={triggerTestID}
        >
          <AgentProfileGlyph
            {...(selectedIcon ? { icon: selectedIcon } : {})}
            color={selectedColor}
            size={ICON_SIZE.md}
          />
          <ThemedChevronDown size={ICON_SIZE.sm} uniProps={foregroundMutedMapping} />
        </Pressable>
      </View>
      <Combobox
        options={EMPTY_COMBOBOX_OPTIONS}
        value=""
        onSelect={noop}
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        header={header}
        desktopMinWidth={DESKTOP_WIDTH}
        desktopLockWidth
      >
        <View style={styles.body} testID="agent-profile-appearance-picker">
          <View style={styles.grid}>
            <IconCell
              iconKey={null}
              selected={selectedIcon === null}
              color={selectedColor}
              onSelect={handleIconSelect}
            />
            {AGENT_PROFILE_ICON_KEYS.map((key) => (
              <IconCell
                key={key}
                iconKey={key}
                selected={key === selectedIcon}
                color={selectedColor}
                onSelect={handleIconSelect}
              />
            ))}
          </View>
        </View>
      </Combobox>
    </Field>
  );
}

function noop() {}

const styles = StyleSheet.create((theme) => {
  const geometry = createControlGeometry(theme);

  return {
    trigger: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing[1],
      backgroundColor: theme.colors.surface2,
    },
    triggerSm: { ...geometry.fieldControlSm },
    triggerMd: { ...geometry.fieldControlMd },
    // The field geometry pads for a line of text. This trigger holds a glyph and
    // a chevron, so it keeps the shared height and drops the text-sized inset.
    triggerIconOnly: {
      paddingHorizontal: theme.spacing[2],
    },
    controlRest: { ...geometry.controlRest },
    controlHover: { ...geometry.controlHover },
    controlActive: { ...geometry.controlActive },
    controlDisabled: { ...geometry.controlDisabled },

    body: {
      padding: CELL_GRID_PADDING,
      gap: theme.spacing[3],
    },
    grid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: CELL_GAP,
    },
    cell: {
      width: CELL_SIZE,
      height: CELL_SIZE,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.md,
      borderWidth: theme.borderWidth[1],
      borderColor: "transparent",
    },
    cellHovered: {
      backgroundColor: theme.colors.surface2,
    },
    cellPressed: {
      opacity: 0.7,
    },
    cellSelected: {
      backgroundColor: theme.colors.surface2,
      borderColor: theme.colors.border,
    },
  };
});
