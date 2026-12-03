import { useCallback, useMemo, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Check,
  ChevronDown,
  Folder,
  GitBranch,
  Link,
  Package,
  Plus,
  RotateCw,
  type LucideIcon,
} from "lucide-react-native";
import type {
  BuiltinSkillEntry,
  SkillImportPreview,
  SkillLibraryEntry,
  SkillLibrarySnapshot,
} from "@openkals/protocol/messages";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { matchesSkillSearch } from "./skill-format";
import { SkillDetailSheet, sourceKey, type SkillDetailTarget } from "./skill-detail-sheet";
import { skillErrorMessage, type SkillImportKind } from "./skill-import-model";
import { SkillImportSheet } from "./skill-import-sheet";
import { useSkillLibrary } from "./use-skill-library";

type SkillTab = "imported" | "builtin";

interface ImportSheetState {
  key: number;
  kind: SkillImportKind;
  preview: SkillImportPreview | null;
}

type DetailSelection = { kind: "imported"; id: string } | { kind: "builtin"; name: string };

const SOURCE_ICONS: Record<string, LucideIcon> = { git: GitBranch, url: Link, local: Folder };

function TileIcon({
  icon: Icon,
  color,
}: {
  icon: ComponentType<{ size: number; color?: string }>;
  color?: string;
}) {
  return <Icon size={ICON_SIZE.sm} color={color} />;
}
const ThemedTileIcon = withUnistyles(TileIcon);
const ThemedChevron = withUnistyles(ChevronDown);
const ThemedPlus = withUnistyles(Plus);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const gitIcon = <ThemedTileIcon icon={GitBranch} uniProps={mutedMapping} />;
const urlIcon = <ThemedTileIcon icon={Link} uniProps={mutedMapping} />;
const folderIcon = <ThemedTileIcon icon={Folder} uniProps={mutedMapping} />;

const STATE_MESSAGE_KEYS = {
  offline: "settings.host.skillLibrary.unavailable",
  unsupported: "settings.host.skillLibrary.updateHost",
  loading: "settings.host.skillLibrary.loading",
} as const;

export function HostSkillsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const library = useSkillLibrary(serverId);
  const { state } = library;

  if (state.status !== "loaded") {
    const message =
      state.status === "error"
        ? (skillErrorMessage(state.error) ?? t("settings.host.skillLibrary.loadFailed"))
        : t(STATE_MESSAGE_KEYS[state.status]);
    return (
      <View style={[settingsStyles.card, styles.stateCard]} testID="skills-page-state">
        {state.status === "loading" ? <ThemedSpinner uniProps={mutedMapping} /> : null}
        <Text style={styles.stateText}>{message}</Text>
        {state.status === "error" ? (
          <Button variant="ghost" size="sm" onPress={library.refresh}>
            {t("settings.host.skillLibrary.retry")}
          </Button>
        ) : null}
      </View>
    );
  }
  return <LoadedSkillsPage key={serverId} library={library} snapshot={state.snapshot} />;
}

function Spinner({ color = "" }: { color?: string }) {
  return <LoadingSpinner size="small" color={color} />;
}
const ThemedSpinner = withUnistyles(Spinner);

function LoadedSkillsPage({
  library,
  snapshot,
}: {
  library: ReturnType<typeof useSkillLibrary>;
  snapshot: SkillLibrarySnapshot;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const compact = useIsCompactFormFactor();
  const size = compact ? "md" : "sm";
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<SkillTab>("imported");
  const [importSheet, setImportSheet] = useState<ImportSheetState | null>(null);
  const [detail, setDetail] = useState<DetailSelection | null>(null);
  const [updatePending, setUpdatePending] = useState(false);

  const imported = useMemo(
    () => snapshot.skills.filter((skill) => matchesSkillSearch(skill, query)),
    [query, snapshot.skills],
  );
  const builtin = useMemo(
    () => snapshot.builtin.filter((skill) => matchesSkillSearch(skill, query)),
    [query, snapshot.builtin],
  );
  const tabs = useMemo(
    () => [
      {
        value: "imported" as const,
        label: `${t("settings.host.skillLibrary.tabs.imported")} ${snapshot.skills.length}`,
        testID: "skills-tab-imported",
      },
      ...(snapshot.builtin.length > 0
        ? [
            {
              value: "builtin" as const,
              label: `${t("settings.host.skillLibrary.tabs.builtin")} ${snapshot.builtin.length}`,
              testID: "skills-tab-builtin",
            },
          ]
        : []),
    ],
    [snapshot.builtin.length, snapshot.skills.length, t],
  );

  const openImport = useCallback(
    (kind: SkillImportKind) =>
      setImportSheet((current) => ({ key: (current?.key ?? 0) + 1, kind, preview: null })),
    [],
  );
  const openGit = useCallback(() => openImport("git"), [openImport]);
  const openUrl = useCallback(() => openImport("url"), [openImport]);
  const openFolder = useCallback(() => openImport("local"), [openImport]);
  const closeImport = useCallback(() => setImportSheet(null), []);
  const store = library.store;
  const onInstalled = useCallback(
    (next: SkillLibrarySnapshot, preview: SkillImportPreview) => {
      store(next);
      setImportSheet(null);
      setTab("imported");
      toast.show(t("settings.host.skillLibrary.import.installed", { name: preview.name }));
    },
    [store, t, toast],
  );

  const setEnabled = library.setEnabled;
  const toggle = useCallback(
    (id: string, enabled: boolean) => {
      setEnabled({ id, enabled }).catch((error: unknown) =>
        toast.error(
          skillErrorMessage(error) ?? t("settings.host.skillLibrary.detail.toggleFailed"),
        ),
      );
    },
    [setEnabled, t, toast],
  );

  const detailTarget: SkillDetailTarget | null = useMemo(() => {
    if (!detail) return null;
    if (detail.kind === "imported") {
      const skill = snapshot.skills.find((entry) => entry.id === detail.id);
      return skill ? { kind: "imported", skill } : null;
    }
    const skill = snapshot.builtin.find((entry) => entry.name === detail.name);
    return skill ? { kind: "builtin", skill } : null;
  }, [detail, snapshot.builtin, snapshot.skills]);
  const closeDetail = useCallback(() => setDetail(null), []);
  const previewUpdate = library.previewUpdate;
  const update = useCallback(async () => {
    if (detail?.kind !== "imported") return;
    setUpdatePending(true);
    try {
      const preview = await previewUpdate(detail.id);
      setDetail(null);
      setImportSheet((current) => ({ key: (current?.key ?? 0) + 1, kind: "git", preview }));
    } catch (error) {
      toast.error(skillErrorMessage(error) ?? t("settings.host.skillLibrary.detail.updateFailed"));
    } finally {
      setUpdatePending(false);
    }
  }, [detail, previewUpdate, t, toast]);
  const onUpdate = useCallback(() => void update(), [update]);
  const removeSkill = library.remove;
  const remove = useCallback(async () => {
    if (detailTarget?.kind !== "imported") return;
    const { skill } = detailTarget;
    const confirmed = await confirmDialog({
      title: t("settings.host.skillLibrary.detail.removeTitle", { name: skill.name }),
      message: t("settings.host.skillLibrary.detail.removeMessage", {
        path: `${snapshot.root}/.trash`,
      }),
      confirmLabel: t("settings.host.skillLibrary.detail.removeConfirm"),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await removeSkill(skill.id);
      setDetail(null);
      toast.show(t("settings.host.skillLibrary.detail.removed", { name: skill.name }));
    } catch (error) {
      toast.error(skillErrorMessage(error) ?? t("settings.host.skillLibrary.detail.removeFailed"));
    }
  }, [detailTarget, removeSkill, snapshot.root, t, toast]);
  const onRemove = useCallback(() => void remove(), [remove]);
  const detailToggle = useCallback(
    (enabled: boolean) => {
      if (detailTarget?.kind === "imported") toggle(detailTarget.skill.id, enabled);
    },
    [detailTarget, toggle],
  );
  const refresh = library.refresh;
  const onRefresh = useCallback(() => void refresh(), [refresh]);

  const visibleTab: SkillTab =
    tab === "builtin" && snapshot.builtin.length > 0 ? "builtin" : "imported";
  const columns = compact ? 1 : 2;
  const gridItems: GridItem[] =
    visibleTab === "imported"
      ? imported.map((skill) => ({ kind: "imported", skill }))
      : builtin.map((skill) => ({ kind: "builtin", skill }));

  return (
    <View style={styles.page} testID="skills-page">
      <View style={styles.toolbar}>
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={t("settings.host.skillLibrary.search")}
            clearAccessibilityLabel={t("settings.host.skillLibrary.clearSearch")}
            testID="skills-search"
          />
        </View>
        <Button
          variant="ghost"
          size={size}
          leftIcon={RotateCw}
          onPress={onRefresh}
          disabled={library.refreshing}
          accessibilityLabel={t("settings.host.skillLibrary.refresh")}
          testID="skills-refresh"
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            style={addTriggerStyle}
            accessibilityLabel={t("settings.host.skillLibrary.add")}
            testID="skills-add"
          >
            <ThemedPlus size={ICON_SIZE.sm} uniProps={foregroundMapping} />
            <Text style={styles.addLabel}>{t("settings.host.skillLibrary.add")}</Text>
            <ThemedChevron size={ICON_SIZE.sm} uniProps={mutedMapping} />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="end" width={240}>
            <DropdownMenuItem leading={gitIcon} onSelect={openGit} testID="skills-add-git">
              {t("settings.host.skillLibrary.addFromGit")}
            </DropdownMenuItem>
            <DropdownMenuItem leading={urlIcon} onSelect={openUrl} testID="skills-add-url">
              {t("settings.host.skillLibrary.addFromUrl")}
            </DropdownMenuItem>
            <DropdownMenuItem leading={folderIcon} onSelect={openFolder} testID="skills-add-folder">
              {t("settings.host.skillLibrary.addFromFolder")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
      {tabs.length > 1 ? (
        <SegmentedControl
          options={tabs}
          value={visibleTab}
          onValueChange={setTab}
          size={size}
          style={styles.tabs}
          testID="skills-tabs"
        />
      ) : null}
      {gridItems.length > 0 ? (
        <SkillGrid
          columns={columns}
          items={gridItems}
          pendingId={library.togglePendingId}
          onToggle={toggle}
          onOpen={setDetail}
        />
      ) : (
        <EmptySkills
          libraryEmpty={visibleTab === "imported" && snapshot.skills.length === 0}
          size={size}
          onAdd={openGit}
        />
      )}
      <Text style={styles.footnote}>
        {visibleTab === "imported"
          ? `${t("settings.host.skillLibrary.factoryHint")} ${t("settings.host.skillLibrary.storedIn", { path: snapshot.root })}`
          : t("settings.host.skillLibrary.builtinHint")}
      </Text>
      {importSheet && library.transport ? (
        <SkillImportSheet
          key={importSheet.key}
          transport={library.transport}
          kind={importSheet.kind}
          preview={importSheet.preview}
          onClose={closeImport}
          onInstalled={onInstalled}
        />
      ) : null}
      {detailTarget ? (
        <SkillDetailSheet
          target={detailTarget}
          enabled={detailTarget.kind === "imported" ? detailTarget.skill.enabled : false}
          togglePending={
            detailTarget.kind === "imported" && library.togglePendingId === detailTarget.skill.id
          }
          updatePending={updatePending}
          removePending={library.removing}
          onToggle={detailToggle}
          onUpdate={onUpdate}
          onRemove={onRemove}
          onClose={closeDetail}
        />
      ) : null}
    </View>
  );
}

type GridItem =
  | { kind: "imported"; skill: SkillLibraryEntry }
  | { kind: "builtin"; skill: BuiltinSkillEntry };

function EmptySkills({
  libraryEmpty,
  size,
  onAdd,
}: {
  libraryEmpty: boolean;
  size: "sm" | "md";
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  if (!libraryEmpty) {
    return (
      <Text style={[styles.stateText, styles.empty]}>
        {t("settings.host.skillLibrary.noMatches")}
      </Text>
    );
  }
  return (
    <View style={styles.empty}>
      <Text style={styles.stateText}>{t("settings.host.skillLibrary.empty")}</Text>
      <Button variant="ghost" size={size} onPress={onAdd} testID="skills-empty-add">
        {t("settings.host.skillLibrary.emptyAction")}
      </Button>
    </View>
  );
}

function SkillGrid({
  items,
  columns,
  pendingId,
  onToggle,
  onOpen,
}: {
  items: GridItem[];
  columns: number;
  pendingId: string | null;
  onToggle: (id: string, enabled: boolean) => void;
  onOpen: (selection: DetailSelection) => void;
}) {
  const rows: GridItem[][] = [];
  for (let index = 0; index < items.length; index += columns) {
    rows.push(items.slice(index, index + columns));
  }
  return (
    <View style={styles.grid} testID="skills-grid">
      {rows.map((row) => (
        <View key={row.map(itemKey).join("|")} style={styles.gridRow}>
          {row.map((item) => (
            <SkillTile
              key={itemKey(item)}
              item={item}
              pending={item.kind === "imported" && pendingId === item.skill.id}
              onToggle={onToggle}
              onOpen={onOpen}
            />
          ))}
          {row.length < columns
            ? Array.from({ length: columns - row.length }, (_, index) => (
                <View key={`spacer-${index}`} style={styles.tileSpacer} />
              ))
            : null}
        </View>
      ))}
    </View>
  );
}

function itemKey(item: GridItem): string {
  return item.kind === "imported" ? `i:${item.skill.id}` : `b:${item.skill.name}`;
}

function tileStyle({ pressed }: PressableStateCallbackType) {
  return [styles.tile, pressed ? styles.tilePressed : null];
}

function addTriggerStyle({ pressed }: PressableStateCallbackType) {
  return [styles.addTrigger, pressed ? styles.tilePressed : null];
}

function SkillTile({
  item,
  pending,
  onToggle,
  onOpen,
}: {
  item: GridItem;
  pending: boolean;
  onToggle: (id: string, enabled: boolean) => void;
  onOpen: (selection: DetailSelection) => void;
}) {
  const { t } = useTranslation();
  const open = useCallback(
    () =>
      onOpen(
        item.kind === "imported"
          ? { kind: "imported", id: item.skill.id }
          : { kind: "builtin", name: item.skill.name },
      ),
    [item, onOpen],
  );
  const toggle = useCallback(
    (enabled: boolean) => {
      if (item.kind === "imported") onToggle(item.skill.id, enabled);
    },
    [item, onToggle],
  );
  const sourceIcon =
    item.kind === "imported" ? SOURCE_ICONS[sourceKey(item.skill.source.kind)] : undefined;
  const icon = sourceIcon ?? Package;
  return (
    <Pressable
      style={tileStyle}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={item.skill.name}
      testID={`skill-tile-${item.kind === "imported" ? item.skill.id : item.skill.name}`}
    >
      <View style={styles.tileIcon}>
        <ThemedTileIcon icon={icon} uniProps={mutedMapping} />
      </View>
      <View style={styles.tileText}>
        <Text style={styles.tileName} numberOfLines={1}>
          {item.skill.name}
        </Text>
        <Text style={styles.tileDescription} numberOfLines={1}>
          {item.skill.description}
        </Text>
      </View>
      {item.kind === "imported" ? (
        <Switch
          value={item.skill.enabled}
          onValueChange={toggle}
          disabled={pending}
          accessibilityLabel={t("settings.host.skillLibrary.useInFactory", {
            name: item.skill.name,
          })}
          testID={`skill-toggle-${item.skill.id}`}
        />
      ) : null}
      {item.kind === "builtin" && item.skill.installedForAgents ? (
        <View accessibilityLabel={t("settings.host.skillLibrary.builtinInstalled")}>
          <ThemedTileIcon icon={Check} uniProps={mutedMapping} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.spacing[4] },
  stateCard: {
    alignItems: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[6],
  },
  stateText: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  toolbar: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  search: { flex: 1, minWidth: 0 },
  addTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 32,
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  addLabel: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  tabs: { alignSelf: "flex-start" },
  grid: { gap: theme.spacing[2] },
  gridRow: { flexDirection: "row", gap: theme.spacing[2] },
  tile: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 64,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  tilePressed: { opacity: 0.85 },
  tileSpacer: { flex: 1 },
  tileIcon: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
  },
  tileText: { flex: 1, minWidth: 0 },
  tileName: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  tileDescription: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  empty: { alignItems: "center", gap: theme.spacing[2], paddingVertical: theme.spacing[8] },
  footnote: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
}));
