import { useCallback, useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CircleCheck, CircleMinus } from "lucide-react-native";
import type { AgentProvider } from "@openkals/protocol/agent-types";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { SettingsSection } from "@/screens/settings/settings-section";
import {
  parseMedicView,
  splitModelRef,
  type MedicDirectProvider,
  type MedicView,
} from "@/screens/settings/medic-view";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const REFRESH_MS = 10_000;
/** Auto heal time: off, or 30 to 360 seconds; 60 is the default. */
const HEAL_AFTER_CHOICES = ["0", "30", "60", "120", "240", "360"] as const;
type HealAfter = (typeof HEAL_AFTER_CHOICES)[number];

function healAfterValue(seconds: number): HealAfter {
  const exact = HEAL_AFTER_CHOICES.find((choice) => Number(choice) === seconds);
  if (exact) return exact;
  return HEAL_AFTER_CHOICES.reduce((best, choice) =>
    Math.abs(Number(choice) - seconds) < Math.abs(Number(best) - seconds) ? choice : best,
  );
}

function medicStatus(view: MedicView, t: TFunction): string | null {
  if (!view.enabled) return null;
  if (!view.running) return t("settings.host.factory.medic.notRunning");
  return t("settings.host.factory.medic.watching", {
    count: view.runs.length,
    time: view.checkedAt ? new Date(view.checkedAt).toLocaleTimeString() : "–",
  });
}

/** Factory Medic: on or off, its model, and each live run as healthy, healing or needs you. */
export function MedicSection({ serverId }: { serverId: string | null }) {
  const { t } = useTranslation();
  const [view, setView] = useState<MedicView | null>(null);
  const load = useCallback(async () => {
    try {
      setView(
        parseMedicView(await invokeDesktopCommand<unknown>("desktop_medic_state"), Date.now()),
      );
    } catch {
      setView(null);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const patch = useCallback(
    async (input: Record<string, unknown>) => {
      await invokeDesktopCommand("desktop_medic_config", input).catch(() => undefined);
      await load();
    },
    [load],
  );

  const snapshot = useProvidersSnapshot(serverId);
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshot.entries),
    [snapshot.entries],
  );
  const chosen = view ? splitModelRef(view.model) : null;
  const setEnabled = useCallback((enabled: boolean) => void patch({ enabled }), [patch]);
  const useAutomatic = useCallback(() => void patch({ model: "auto" }), [patch]);
  const setHealAfter = useCallback(
    (value: HealAfter) => void patch({ healAfterSeconds: Number(value) }),
    [patch],
  );
  const healAfterOptions = useMemo(
    () =>
      HEAL_AFTER_CHOICES.map((value) => ({
        value,
        label: value === "0" ? t("settings.host.factory.medic.off") : `${value} s`,
      })),
    [t],
  );
  const selectModel = useCallback(
    (providerId: AgentProvider, modelId: string) => {
      if (modelId) void patch({ model: `${providerId}/${modelId}` });
    },
    [patch],
  );
  const openSelector = useCallback(
    () => snapshot.refetchIfStale(chosen?.providerId),
    [chosen?.providerId, snapshot],
  );
  const retryProvider = useCallback(
    (provider: AgentProvider) => void snapshot.refresh([provider]),
    [snapshot],
  );

  if (!view) return null;
  const status = medicStatus(view, t);

  return (
    <SettingsSection title={t("settings.host.factory.medic.title")} testID="factory-medic-section">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.host.factory.medic.enabled")}</Text>
            <Text style={settingsStyles.rowHint}>
              {status ?? t("settings.host.factory.medic.enabledHint")}
            </Text>
          </View>
          <Switch
            value={view.enabled}
            onValueChange={setEnabled}
            accessibilityLabel={t("settings.host.factory.medic.enabled")}
          />
        </View>
        <View
          style={[settingsStyles.row, settingsStyles.rowBorder]}
          testID="factory-medic-heal-after"
        >
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.host.factory.medic.autoHeal")}</Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.host.factory.medic.autoHealHint")}
            </Text>
          </View>
          <SegmentedControl
            size="sm"
            options={healAfterOptions}
            value={healAfterValue(view.healAfterSeconds)}
            onValueChange={setHealAfter}
            testID="factory-medic-heal-after-choice"
          />
        </View>
        <View style={[settingsStyles.row, settingsStyles.rowBorder]} testID="factory-medic-model">
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.host.factory.medic.model")}</Text>
            <Text style={settingsStyles.rowHint}>{t("settings.host.factory.medic.modelHint")}</Text>
          </View>
          <Button variant={chosen ? "outline" : "default"} size="sm" onPress={useAutomatic}>
            {t("settings.host.factory.medic.automatic")}
          </Button>
          <CombinedModelSelector
            providers={providers}
            selectedProvider={chosen?.providerId ?? ""}
            selectedModel={chosen?.modelId ?? ""}
            onSelect={selectModel}
            isLoading={snapshot.isLoading || snapshot.isFetching}
            onOpen={openSelector}
            onRetryProvider={retryProvider}
            isRetryingProvider={snapshot.isRefreshing}
            disabled={!serverId}
            serverId={serverId ?? undefined}
            desktopPlacement="bottom-start"
            desktopMinWidth={360}
          />
        </View>
        {view.enabled ? <MedicDirectRow direct={view.direct} /> : null}
        {view.enabled && view.runs.length === 0 ? (
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <Text style={settingsStyles.rowHint}>{t("settings.host.factory.medic.noRuns")}</Text>
          </View>
        ) : null}
        {view.runs.map((run) => (
          <MedicRunRow key={run.factoryId} run={run} onPatch={patch} />
        ))}
      </View>
    </SettingsSection>
  );
}

const ThemedReady = withUnistyles(CircleCheck);
const ThemedUnready = withUnistyles(CircleMinus);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Which providers Medic reaches through their own CLIs, for when the daemon stops. */
function MedicDirectRow({ direct }: { direct: MedicDirectProvider[] | null }) {
  const { t } = useTranslation();
  return (
    <View style={[settingsStyles.row, settingsStyles.rowBorder]} testID="factory-medic-direct">
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{t("settings.host.factory.medic.direct")}</Text>
        <Text style={settingsStyles.rowHint}>{directHint(direct, t)}</Text>
        {direct?.map((entry) => (
          <View
            key={entry.provider}
            style={styles.provider}
            testID={`factory-medic-direct-${entry.provider}`}
          >
            {entry.ready ? (
              <ThemedReady size={ICON_SIZE.sm} uniProps={mutedColor} />
            ) : (
              <ThemedUnready size={ICON_SIZE.sm} uniProps={mutedColor} />
            )}
            <Text style={settingsStyles.rowHint} numberOfLines={1}>
              {entry.label}
              <Text style={styles.state}>{`  ${directStatus(entry, t)}`}</Text>
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function directHint(direct: MedicDirectProvider[] | null, t: TFunction): string {
  if (direct === null) return t("settings.host.factory.medic.directUnchecked");
  if (direct.some((entry) => entry.ready)) return t("settings.host.factory.medic.directHint");
  return t("settings.host.factory.medic.directNone");
}

function directStatus(entry: MedicDirectProvider, t: TFunction): string {
  if (entry.problem === "unanswered") return t("settings.host.factory.medic.directUnanswered");
  if (!entry.installed) return t("settings.host.factory.medic.directMissing");
  if (entry.signedIn === false) return t("settings.host.factory.medic.directSignedOut");
  if (entry.problem === "no_models") return t("settings.host.factory.medic.directNoModels");
  if (!entry.readOnlyMode) return t("settings.host.factory.medic.directNoReadOnly");
  // Labels like Claude's "Plan Mode" already say "mode"; the string adds it once.
  const mode = (entry.readOnlyModeLabel ?? entry.readOnlyMode).replace(/\s*mode$/i, "");
  return t("settings.host.factory.medic.directMode", { mode });
}

function MedicRunRow({
  run,
  onPatch,
}: {
  run: MedicView["runs"][number];
  onPatch: (input: Record<string, unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const onToggle = useCallback(
    () => void onPatch({ factoryId: run.factoryId, leaveAlone: !run.leftAlone }),
    [onPatch, run.factoryId, run.leftAlone],
  );
  return (
    <View
      style={[settingsStyles.row, settingsStyles.rowBorder]}
      testID={`factory-medic-run-${run.factoryId}`}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {run.name}
          <Text
            style={styles.state}
          >{`  ${t(`settings.host.factory.medic.states.${run.state}`)}`}</Text>
        </Text>
        {run.line ? (
          <Text style={settingsStyles.rowHint} numberOfLines={2}>
            {run.line}
          </Text>
        ) : null}
      </View>
      <Button variant="ghost" size="sm" onPress={onToggle}>
        {run.leftAlone
          ? t("settings.host.factory.medic.watch")
          : t("settings.host.factory.medic.leaveAlone")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  state: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  provider: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
}));
