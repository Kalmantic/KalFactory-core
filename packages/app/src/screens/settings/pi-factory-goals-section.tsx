import React, { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { settingsStyles } from "@/styles/settings";
import { SettingsSection } from "./settings-section";

export function PiFactoryGoalsSection({
  serverId,
  qualifiedModels,
  onReload,
}: {
  serverId: string;
  qualifiedModels: number;
  onReload: () => Promise<void>;
}) {
  const { entries, isLoading, refresh } = useProvidersSnapshot(serverId);
  const { patchConfig } = useDaemonConfig(serverId);
  const open = useProviderSettingsStore((state) => state.open);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pi = entries?.find((entry) => entry.provider === "pi");
  const disabled = pi?.enabled === false;
  let status = "Pi needs setup on this host.";
  if (isLoading) status = "Checking Pi availability…";
  else if (disabled) status = "Pi is disabled on this host.";
  else if (qualifiedModels > 0)
    status = `Built-in goal context is available for ${qualifiedModels} qualified Pi models.`;
  else if (pi?.status === "ready")
    status =
      "Pi models are not qualified for Factory. Direct vendor identity and current host goal support are required; proxy models are excluded.";

  const enable = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    let enabled = false;
    try {
      const config = await patchConfig({ providers: { pi: { enabled: true } } });
      if (!config) throw new Error("Host unavailable");
      enabled = true;
      await refresh(["pi"]);
      await onReload();
      setMessage("Pi enabled. Factory uses only models with verified vendor identity.");
    } catch {
      setError(
        enabled
          ? "Pi was enabled, but its catalog could not be refreshed. Open Pi settings and refresh again."
          : "Pi could not be enabled. Check the host connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }, [busy, patchConfig, refresh, onReload]);

  const openSettings = useCallback(() => {
    open({ serverId, provider: "pi" });
  }, [open, serverId]);

  const enableFromPress = useCallback(() => {
    void enable();
  }, [enable]);

  return (
    <SettingsSection title="Pi station goals">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{status}</Text>
            <Text style={settingsStyles.rowHint}>
              Factory controls continuation and cancellation. For supported Pi versions, station
              attempts use the bundled Factory managed goal extension. Other versions receive the
              objective as task context. Installed Pi goal extensions are not used for these
              sessions.
            </Text>
            <Text style={settingsStyles.rowHint}>
              Factory Pi currently supports built-in tools only. A station requiring MCP tools is
              blocked before launch; choose another provider for that station.
            </Text>
            {message ? <Text style={settingsStyles.rowHint}>{message}</Text> : null}
            {error ? (
              <Text accessibilityRole="alert" style={settingsStyles.rowError}>
                {error}
              </Text>
            ) : null}
          </View>
          {disabled ? (
            <Button variant="secondary" disabled={busy} onPress={enableFromPress}>
              {busy ? "Enabling Pi…" : "Enable Pi"}
            </Button>
          ) : (
            <Button variant="secondary" onPress={openSettings}>
              Pi settings
            </Button>
          )}
        </View>
      </View>
    </SettingsSection>
  );
}
