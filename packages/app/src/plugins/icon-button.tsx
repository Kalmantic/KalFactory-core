import type { PluginHost } from "@openkals/plugin";
import { useMemo, type ComponentProps } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { resolvePluginIcon } from "./icons";

export function PluginIconButton({
  icon,
  label,
  expanded,
  selected,
  ...props
}: ComponentProps<NonNullable<PluginHost["IconButton"]>>) {
  const state = useMemo(() => ({ expanded, selected }), [expanded, selected]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          {...props}
          accessibilityLabel={label}
          accessibilityState={state}
          aria-expanded={expanded}
          variant={selected ? "secondary" : "ghost"}
          size="sm"
          leftIcon={resolvePluginIcon(icon)}
          style={styles.button}
        />
      </TooltipTrigger>
      <TooltipContent>
        <Text style={styles.label}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}
const styles = StyleSheet.create((theme) => ({
  button: { minWidth: 40, minHeight: 40, paddingHorizontal: 8 },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
