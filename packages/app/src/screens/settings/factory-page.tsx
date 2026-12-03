import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown } from "lucide-react-native";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useHosts, useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { HostProviderDefaults } from "@/screens/settings/factory-provider-defaults";
import { FactoryProviderMenu } from "@/screens/settings/factory-provider-menu";
import { PiFactoryGoalsSection } from "@/screens/settings/pi-factory-goals-section";
import { FactoryStorageSection } from "@/screens/settings/factory-storage-section";
import { BrowserHomePageSection } from "@/screens/settings/browser-home-page-section";
import { SteeringSection } from "@/people/steering-section";
import { useSteering } from "@/people/use-steering";
import { MedicSection } from "@/screens/settings/medic-section";
import { PairSplitSection } from "@/screens/settings/pair-split-section";
import { RunPromptsSection } from "@/screens/settings/run-prompts-section";
import { getIsElectron } from "@/constants/platform";
import { SettingsSection } from "@/screens/settings/settings-section";
import { Button } from "@/components/ui/button";
import { router } from "expo-router";
import { useInstalledPlugin } from "@/plugins/registry";
import { buildPluginSurfaceRoute } from "@/plugins/routes";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  parseOccupyingFactories,
  runningOccupyingFactories,
  type OccupyingFactoryRef,
} from "@/utils/factory-occupancy";

const FACTORY_PLUGIN_ID = "software-factory";
const INSTANCE_OPTIONS = [1, 2, 3, 4] as const;

interface FactorySlot {
  makerProvider: string | null;
  checkerProvider: string | null;
}

type FactoryAgentAccess = "full" | "scoped";
type FactoryThinking = "medium" | "high" | "max";

interface FactorySettings {
  maxParallelInstances: number;
  slots: FactorySlot[];
  /** How much every Factory agent may do without asking. */
  agentAccess: FactoryAgentAccess;
  /** The thinking level every Factory agent starts with. */
  thinking: FactoryThinking;
  accessNoticeSeen: boolean;
}

const ACCESS_OPTIONS: readonly FactoryAgentAccess[] = ["full", "scoped"];
const THINKING_OPTIONS: readonly FactoryThinking[] = ["medium", "high", "max"];

interface LiveProvider {
  provider: string;
  independenceClass: string;
}

const ThemedChevronDown = withUnistyles(ChevronDown);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function dropdownTriggerStyle({ pressed }: PressableStateCallbackType) {
  return [styles.trigger, pressed ? styles.triggerPressed : null];
}

function replaceSlotField(
  slots: readonly FactorySlot[],
  index: number,
  field: keyof FactorySlot,
  provider: string | null,
): FactorySlot[] {
  return slots.map((current, slotIndex) => {
    if (slotIndex !== index) {
      return current;
    }
    return {
      makerProvider: field === "makerProvider" ? provider : current.makerProvider,
      checkerProvider: field === "checkerProvider" ? provider : current.checkerProvider,
    };
  });
}

export function HostFactoryPage({ serverId }: { serverId: string }) {
  const { state } = useSteering(serverId);
  const viewer = state.status === "loaded" && !state.snapshot.access.canSteer;
  return (
    <>
      <SteeringSection serverId={serverId} />
      {viewer ? null : <FactorySettingsBody serverId={serverId} />}
    </>
  );
}

function FactorySettingsBody({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const factoryPlugin = useInstalledPlugin(serverId, FACTORY_PLUGIN_ID);
  const coworkerSettings =
    factoryPlugin?.surfaces.some((surface) => surface.id === "coworkers-settings") ?? false;
  const hosts = useHosts();
  const host = hosts.find((entry) => entry.serverId === serverId) ?? null;
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const [settings, setSettings] = useState<FactorySettings | null>(null);
  const [liveProviders, setLiveProviders] = useState<LiveProvider[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  const [occupyingFactories, setOccupyingFactories] = useState<OccupyingFactoryRef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const openCoworkers = useCallback(() => {
    router.push(
      buildPluginSurfaceRoute(serverId, FACTORY_PLUGIN_ID, {
        kind: "surface",
        id: "coworkers-settings",
      }),
    );
  }, [serverId]);

  const load = useCallback(async () => {
    if (!client || !connected) {
      return;
    }
    try {
      const result = parseSettingsResult(
        await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {}),
        serverId,
      );
      if (!result.ok || !result.settings) {
        setSettings(null);
        setOccupyingFactories([]);
        setError(result.message ?? t("settings.host.factory.missing"));
        return;
      }
      setSettings(result.settings);
      setLiveProviders(result.liveProviders);
      setActiveCount(result.activeFactoryCount);
      setOccupyingFactories(result.occupying);
      setError(null);
    } catch {
      setSettings(null);
      setOccupyingFactories([]);
      setError(t("settings.host.factory.missing"));
    }
  }, [client, connected, serverId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (patch: Partial<FactorySettings>) => {
      if (!client || !connected || !settings) {
        return;
      }
      const next: FactorySettings = { ...settings, ...patch };
      setSettings(next);
      try {
        const result = parseSettingsResult(
          await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
            maxParallelInstances: next.maxParallelInstances,
            slots: next.slots,
            agentAccess: next.agentAccess,
            thinking: next.thinking,
            accessNoticeSeen: next.accessNoticeSeen,
          }),
          serverId,
        );
        if (!result.ok || !result.settings) {
          setError(result.message ?? t("settings.host.factory.missing"));
          await load();
          return;
        }
        setSettings(result.settings);
        setLiveProviders(result.liveProviders);
        setActiveCount(result.activeFactoryCount);
        setOccupyingFactories(result.occupying);
        setError(null);
      } catch {
        setError(t("settings.host.factory.missing"));
        await load();
      }
    },
    [client, connected, load, serverId, settings, t],
  );

  if (!host) {
    return (
      <View>
        <View style={[settingsStyles.card, styles.emptyCard]}>
          <Text style={styles.emptyText}>{t("settings.host.notFound")}</Text>
        </View>
      </View>
    );
  }

  if (!connected) {
    return (
      <View>
        <View style={[settingsStyles.card, styles.emptyCard]}>
          <Text style={styles.emptyText}>{t("settings.host.factory.unavailable")}</Text>
        </View>
        <PairSplitSection />
      </View>
    );
  }

  if (!settings) {
    return (
      <View>
        <View style={[settingsStyles.card, styles.emptyCard]}>
          <Text style={styles.emptyText}>{error ?? t("settings.host.factory.missing")}</Text>
        </View>
        <PairSplitSection />
      </View>
    );
  }

  return (
    <View>
      {coworkerSettings ? (
        <SettingsSection title="AI CoWorkers">
          <View style={settingsStyles.card}>
            <Button
              variant="outline"
              size="sm"
              onPress={openCoworkers}
              testID="settings-ai-coworkers"
            >
              Configure AI CoWorkers
            </Button>
          </View>
        </SettingsSection>
      ) : null}
      <FactoryAgentDefaults settings={settings} onSave={save} />
      <SettingsSection title={t("settings.host.factory.parallel.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.host.factory.parallel.instances")}
              </Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.host.factory.parallel.instancesHint")}
              </Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.host.factory.active", { count: activeCount })}
              </Text>
              {runningOccupyingFactories(occupyingFactories).map((factory) => (
                <Text key={factory.factoryId} style={settingsStyles.rowHint}>
                  {factory.name}
                </Text>
              ))}
            </View>
            <DropdownMenu>
              <DropdownMenuTrigger
                style={dropdownTriggerStyle}
                accessibilityLabel={t("settings.host.factory.parallel.accessibility", {
                  value: String(settings.maxParallelInstances),
                })}
              >
                <Text style={styles.triggerText}>{String(settings.maxParallelInstances)}</Text>
                <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="bottom" align="end" width={120}>
                {INSTANCE_OPTIONS.map((value) => (
                  <InstanceCountItem
                    key={value}
                    value={value}
                    selected={settings.maxParallelInstances === value}
                    slots={settings.slots}
                    onSave={save}
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </View>
        </View>
      </SettingsSection>
      {settings.maxParallelInstances > 1
        ? settings.slots.map((slot, index) => (
            <FactorySlotCard
              key={`factory-slot-${String(index)}`}
              index={index}
              slot={slot}
              settings={settings}
              liveProviders={liveProviders}
              onSave={save}
            />
          ))
        : null}
      <PairSplitSection />
      <HostProviderDefaults serverId={serverId} providers={liveProviders} />
      <PiFactoryGoalsSection
        key={serverId}
        serverId={serverId}
        qualifiedModels={liveProviders.filter((entry) => entry.provider.startsWith("pi/")).length}
        onReload={load}
      />
      <RunPromptsSection serverId={serverId} />
      <FactoryStorageSection serverId={serverId} />
      {getIsElectron() ? <MedicSection serverId={serverId} /> : null}
      {getIsElectron() ? <BrowserHomePageSection /> : null}
      {error ? (
        <Text style={settingsStyles.rowError} testID="host-factory-error">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Defaults every Factory agent starts with, whatever its provider. */
function FactoryAgentDefaults({
  settings,
  onSave,
}: {
  settings: FactorySettings;
  onSave: (patch: Partial<FactorySettings>) => void;
}) {
  const { t } = useTranslation();
  const labelFor = useCallback((value: string) => t(`settings.host.factory.agents.${value}`), [t]);
  const selectAccess = useCallback(
    (agentAccess: FactoryAgentAccess) => onSave({ agentAccess, accessNoticeSeen: true }),
    [onSave],
  );
  const selectThinking = useCallback((thinking: FactoryThinking) => onSave({ thinking }), [onSave]);
  return (
    <SettingsSection title={t("settings.host.factory.agents.title")}>
      <View style={settingsStyles.card}>
        <DefaultChoiceRow
          title={t("settings.host.factory.agents.access")}
          hint={t(`settings.host.factory.agents.${settings.agentAccess}Hint`)}
          value={settings.agentAccess}
          options={ACCESS_OPTIONS}
          labelFor={labelFor}
          onSelect={selectAccess}
          testID="factory-agent-access"
        />
        <DefaultChoiceRow
          bordered
          title={t("settings.host.factory.agents.thinking")}
          hint={t("settings.host.factory.agents.thinkingHint")}
          value={settings.thinking}
          options={THINKING_OPTIONS}
          labelFor={labelFor}
          onSelect={selectThinking}
          testID="factory-agent-thinking"
        />
      </View>
    </SettingsSection>
  );
}

function DefaultChoiceRow<T extends string>({
  title,
  hint,
  value,
  options,
  labelFor,
  onSelect,
  testID,
  bordered = false,
}: {
  bordered?: boolean;
  title: string;
  hint: string;
  value: T;
  options: readonly T[];
  labelFor: (value: T) => string;
  onSelect: (value: T) => void;
  testID: string;
}) {
  return (
    <View style={bordered ? [settingsStyles.row, settingsStyles.rowBorder] : settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{title}</Text>
        <Text style={settingsStyles.rowHint}>{hint}</Text>
      </View>
      <DropdownMenu>
        <DropdownMenuTrigger
          style={dropdownTriggerStyle}
          accessibilityLabel={`${title}, ${labelFor(value)}`}
          testID={testID}
        >
          <Text style={styles.triggerText}>{labelFor(value)}</Text>
          <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" width={160}>
          {options.map((option) => (
            <ChoiceItem
              key={option}
              value={option}
              label={labelFor(option)}
              selected={option === value}
              onSelect={onSelect}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

function ChoiceItem<T extends string>({
  value,
  label,
  selected,
  onSelect,
}: {
  value: T;
  label: string;
  selected: boolean;
  onSelect: (value: T) => void;
}) {
  const handleSelect = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {label}
    </DropdownMenuItem>
  );
}

function InstanceCountItem({
  value,
  selected,
  slots,
  onSave,
}: {
  value: (typeof INSTANCE_OPTIONS)[number];
  selected: boolean;
  slots: FactorySlot[];
  onSave: (patch: Partial<FactorySettings>) => void;
}) {
  const handleSelect = useCallback(() => {
    onSave({ maxParallelInstances: value, slots });
  }, [onSave, slots, value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {String(value)}
    </DropdownMenuItem>
  );
}

function FactorySlotCard({
  index,
  slot,
  settings,
  liveProviders,
  onSave,
}: {
  index: number;
  slot: FactorySlot;
  settings: FactorySettings;
  liveProviders: readonly LiveProvider[];
  onSave: (patch: Partial<FactorySettings>) => void;
}) {
  const { t } = useTranslation();
  const saveMaker = useCallback(
    (provider: string | null) => {
      onSave({
        maxParallelInstances: settings.maxParallelInstances,
        slots: replaceSlotField(settings.slots, index, "makerProvider", provider),
      });
    },
    [index, onSave, settings.maxParallelInstances, settings.slots],
  );
  const saveChecker = useCallback(
    (provider: string | null) => {
      onSave({
        maxParallelInstances: settings.maxParallelInstances,
        slots: replaceSlotField(settings.slots, index, "checkerProvider", provider),
      });
    },
    [index, onSave, settings.maxParallelInstances, settings.slots],
  );
  return (
    <SettingsSection title={t("settings.host.factory.slots.factory", { n: index + 1 })}>
      <View style={settingsStyles.card}>
        <ProviderRow
          title={t("settings.host.factory.slots.maker")}
          hint={t("settings.host.factory.slots.makerHint")}
          value={slot.makerProvider}
          providers={liveProviders}
          onChange={saveMaker}
        />
        <View style={settingsStyles.rowBorder}>
          <ProviderRow
            title={t("settings.host.factory.slots.checker")}
            hint={t("settings.host.factory.slots.checkerHint")}
            value={slot.checkerProvider}
            providers={liveProviders}
            onChange={saveChecker}
          />
        </View>
      </View>
    </SettingsSection>
  );
}

function ProviderRow({
  title,
  hint,
  value,
  providers,
  onChange,
}: {
  title: string;
  hint: string;
  value: string | null;
  providers: readonly LiveProvider[];
  onChange: (provider: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{title}</Text>
        <Text style={settingsStyles.rowHint}>{hint}</Text>
      </View>
      <FactoryProviderMenu
        label={title}
        value={value}
        providers={providers.map((provider) => provider.provider)}
        autoLabel={t("settings.host.factory.slots.auto")}
        onChange={onChange}
      />
    </View>
  );
}

function parseSettingsResult(
  value: unknown,
  serverId: string,
): {
  ok: boolean;
  message: string | null;
  settings: FactorySettings | null;
  liveProviders: LiveProvider[];
  activeFactoryCount: number;
  occupying: OccupyingFactoryRef[];
} {
  if (typeof value !== "object" || value === null) {
    return {
      ok: false,
      message: null,
      settings: null,
      liveProviders: [],
      activeFactoryCount: 0,
      occupying: [],
    };
  }
  const record = value as Record<string, unknown>;
  const settingsRecord =
    typeof record.settings === "object" && record.settings !== null
      ? (record.settings as Record<string, unknown>)
      : null;
  const slots = Array.isArray(settingsRecord?.slots)
    ? settingsRecord.slots.flatMap((slot) => {
        if (typeof slot !== "object" || slot === null) {
          return [];
        }
        const entry = slot as Record<string, unknown>;
        return [
          {
            makerProvider: typeof entry.makerProvider === "string" ? entry.makerProvider : null,
            checkerProvider:
              typeof entry.checkerProvider === "string" ? entry.checkerProvider : null,
          },
        ];
      })
    : [];
  const liveProviders = Array.isArray(record.liveProviders)
    ? record.liveProviders.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) {
          return [];
        }
        const provider = entry as Record<string, unknown>;
        if (
          typeof provider.provider !== "string" ||
          typeof provider.independenceClass !== "string"
        ) {
          return [];
        }
        return [
          {
            provider: provider.provider,
            independenceClass: provider.independenceClass,
          },
        ];
      })
    : [];
  return {
    ok: record.ok === true,
    message: typeof record.message === "string" ? record.message : null,
    settings:
      settingsRecord && typeof settingsRecord.maxParallelInstances === "number"
        ? {
            maxParallelInstances: settingsRecord.maxParallelInstances,
            slots,
            agentAccess: settingsRecord.agentAccess === "scoped" ? "scoped" : "full",
            thinking:
              settingsRecord.thinking === "medium" || settingsRecord.thinking === "max"
                ? settingsRecord.thinking
                : "high",
            accessNoticeSeen: settingsRecord.accessNoticeSeen === true,
          }
        : null,
    liveProviders,
    activeFactoryCount:
      typeof record.activeFactoryCount === "number" ? record.activeFactoryCount : 0,
    occupying: parseOccupyingFactories(value, serverId),
  };
}

const styles = StyleSheet.create((theme) => ({
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    maxWidth: 220,
  },
  triggerPressed: {
    opacity: 0.85,
  },
  triggerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
}));
