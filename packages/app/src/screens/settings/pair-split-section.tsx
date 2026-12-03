import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { MAX_PAIRS_PER_WORKSPACE, MIN_PAIRS_PER_WORKSPACE } from "@/pair-split/state";
import { usePairSplitStore } from "@/pair-split/store";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";

type PairLimit = `${number}`;

const PAIR_LIMIT_OPTIONS: SegmentedControlOption<PairLimit>[] = Array.from(
  { length: MAX_PAIRS_PER_WORKSPACE - MIN_PAIRS_PER_WORKSPACE + 1 },
  (_, index) => {
    const value = String(MIN_PAIRS_PER_WORKSPACE + index) as PairLimit;
    return { value, label: value, testID: `pairs-per-project-${value}` };
  },
);

/**
 * "Pairs per project": how many pairs of agents one workspace may hold. Pairing is app state, so
 * this is saved in this app with the pairs themselves, not on the host or by the Factory plugin.
 */
export function PairSplitSection() {
  const { t } = useTranslation();
  const limit = usePairSplitStore((state) => state.maxPairsPerWorkspace);
  const setLimit = usePairSplitStore((state) => state.setMaxPairsPerWorkspace);
  const select = useCallback((value: PairLimit) => setLimit(Number(value)), [setLimit]);
  return (
    <SettingsSection title={t("settings.host.factory.pairs.title")}>
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row} testID="pairs-per-project">
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>
              {t("settings.host.factory.pairs.perProject")}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.host.factory.pairs.perProjectHint")}
            </Text>
          </View>
          <SegmentedControl
            size="sm"
            options={PAIR_LIMIT_OPTIONS}
            value={String(limit) as PairLimit}
            onValueChange={select}
            testID="pairs-per-project-choice"
          />
        </View>
      </View>
    </SettingsSection>
  );
}
