import { useCallback, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { FactorySidebarCoverage } from "@/utils/factory-sidebar-summary";

export type FactorySidebarFilter = "all" | "attention" | "approval" | "blocked" | "running";

const filters: { id: Exclude<FactorySidebarFilter, "all">; label: string }[] = [
  { id: "attention", label: "Needs my attention" },
  { id: "blocked", label: "Blocked" },
  { id: "approval", label: "Waiting on approval" },
  { id: "running", label: "Working now" },
];

function FactoryFilterButton({
  id,
  label,
  count,
  selected,
  onFilterChange,
  onOpenAttention,
}: {
  id: Exclude<FactorySidebarFilter, "all">;
  label: string;
  count: number | null;
  selected: boolean;
  onFilterChange: (filter: FactorySidebarFilter) => void;
  onOpenAttention?: () => void;
}) {
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const handlePress = useCallback(() => {
    if (id === "attention" && onOpenAttention) {
      onOpenAttention();
      return;
    }
    onFilterChange(selected ? "all" : id);
  }, [id, onFilterChange, onOpenAttention, selected]);
  const rowStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterRow,
      selected && styles.filterRowSelected,
      (hovered || pressed) && styles.rowHovered,
    ],
    [selected],
  );
  return (
    <Pressable
      testID={`factory-sidebar-filter-${id}`}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={`${label}, ${count === null ? "count unavailable" : `${count} Factory runs`}`}
      onPress={handlePress}
      style={rowStyle}
    >
      <Text style={[styles.filterLabel, selected && styles.filterLabelSelected]}>{label}</Text>
      <Text style={styles.count}>{count ?? "—"}</Text>
    </Pressable>
  );
}

export function FactorySidebarSection({
  filter,
  onFilterChange,
  onOpenAttention,
  counts,
}: {
  filter: FactorySidebarFilter;
  onFilterChange: (filter: FactorySidebarFilter) => void;
  onOpenAttention?: () => void;
  counts: {
    coverage: FactorySidebarCoverage;
    needsAttention: number | null;
    blocked: number | null;
    waitingOnApproval: number | null;
    running: number | null;
  };
}) {
  const countFor = (id: Exclude<FactorySidebarFilter, "all">): number | null => {
    switch (id) {
      case "attention":
        return counts.needsAttention;
      case "blocked":
        return counts.blocked;
      case "approval":
        return counts.waitingOnApproval;
      case "running":
        return counts.running;
    }
  };

  return (
    <View style={styles.section} testID="factory-sidebar-section">
      <Text style={styles.eyebrow}>YOUR WORK</Text>
      <View style={styles.filterList}>
        {filters.map((item) => (
          <FactoryFilterButton
            key={item.id}
            id={item.id}
            label={item.label}
            count={countFor(item.id)}
            selected={filter === item.id}
            onFilterChange={onFilterChange}
            onOpenAttention={onOpenAttention}
          />
        ))}
      </View>
      <View style={styles.factoriesHeading}>
        <Text style={styles.eyebrow}>FACTORIES</Text>
        <Text style={styles.sortHint}>sorted by urgency</Text>
      </View>
      {counts.coverage !== "complete" ? (
        <Text style={styles.partialNotice}>Some Factory status is unavailable.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[2],
    gap: theme.spacing[2],
  },
  eyebrow: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    letterSpacing: 1.5,
  },
  filterList: { gap: 2 },
  filterRow: {
    minHeight: 36,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  filterRowSelected: { backgroundColor: theme.colors.surfaceSidebarHover },
  rowHovered: { backgroundColor: theme.colors.surfaceSidebarHover },
  filterLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
  },
  filterLabelSelected: { fontWeight: theme.fontWeight.semibold },
  count: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    minWidth: 20,
    textAlign: "center",
  },
  factoriesHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginTop: theme.spacing[4],
  },
  sortHint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  partialNotice: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
