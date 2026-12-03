import React, { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { ChevronDown, ChevronUp, Server } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { HostPicker as SharedHostPicker } from "@/components/hosts/host-picker";
import { HostStatusDot } from "@/components/host-status-dot";
import { HostIdentityIcon } from "@/hosts/host-badge";
import type { HostProfile } from "@/types/host-connection";
import type { EnableBuiltInDaemonOption } from "@/desktop/hooks/use-enable-built-in-daemon-option";
import type { Theme } from "@/styles/theme";

const ThemedServer = withUnistyles(Server);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface HostScopePickerProps {
  activeServerId: string | null;
  hosts: HostProfile[];
  compact: boolean;
  onSelectHost: (serverId: string) => void;
  onAddHost: () => void;
  enableBuiltInDaemonOption: EnableBuiltInDaemonOption;
}

export function HostScopePicker({
  activeServerId,
  hosts,
  compact,
  onSelectHost,
  onAddHost,
  enableBuiltInDaemonOption,
}: HostScopePickerProps): ReactElement {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<View | null>(null);
  const activeHost = hosts.find((host) => host.serverId === activeServerId) ?? hosts[0] ?? null;
  const handleOpen = useCallback(() => setIsOpen(true), []);
  const hostOptionTestID = useCallback(
    (serverId: string) => `settings-host-picker-item-${serverId}`,
    [],
  );
  const triggerStyle = useCallback(
    ({ hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.trigger,
      compact && styles.triggerCompact,
      hovered && styles.triggerHovered,
    ],
    [compact],
  );
  const Chevron = isOpen ? ThemedChevronUp : ThemedChevronDown;
  const accessibilityState = useMemo(() => ({ expanded: isOpen }), [isOpen]);

  return (
    <SharedHostPicker
      hosts={hosts}
      value={activeServerId ?? ""}
      onSelect={onSelectHost}
      open={isOpen}
      onOpenChange={setIsOpen}
      anchorRef={triggerRef}
      includeAddHost
      onAddHost={onAddHost}
      includeEnableBuiltInDaemon={enableBuiltInDaemonOption.visible}
      onEnableBuiltInDaemon={enableBuiltInDaemonOption.onPress}
      showActiveConnection
      searchable={false}
      title={t("settings.hostPicker.switchHost")}
      desktopMinWidth={240}
      addHostTestID="settings-add-host"
      hostOptionTestID={hostOptionTestID}
    >
      <ComboboxTrigger
        ref={triggerRef}
        block
        chevron={null}
        style={triggerStyle}
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={activeHost?.label ?? t("settings.groups.host")}
        accessibilityHint={t("settings.hostPicker.switchHost")}
        accessibilityState={accessibilityState}
        testID="settings-host-picker"
      >
        {activeHost ? (
          <HostIdentityIcon color={activeHost.appearance.color} size={20} />
        ) : (
          <ThemedServer size={20} uniProps={mutedColorMapping} />
        )}
        <Text style={styles.label} numberOfLines={1}>
          {activeHost?.label ?? t("settings.groups.host")}
        </Text>
        {activeHost ? (
          <View style={styles.status} importantForAccessibility="no-hide-descendants">
            <HostStatusDot serverId={activeHost.serverId} />
          </View>
        ) : null}
        <Chevron size={14} uniProps={mutedColorMapping} />
      </ComboboxTrigger>
    </SharedHostPicker>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 40,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  triggerCompact: {
    minHeight: 48,
  },
  triggerHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  label: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  status: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
}));
