import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check } from "lucide-react-native";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import {
  formatDiskBytes,
  keepStorageSelection,
  parseFactoryDiskUsage,
  parseFactoryArchive,
  parseFactoryStorageScan,
  selectStorageReviewAvailability,
  storageReviewLines,
  storageReviewSummary,
  type FactoryDiskUsageView,
  type FactoryStorageScanStatus,
  type FactoryStorageRow,
  type FactoryStorageScanView,
  type StorageReviewUnavailableReason,
  type StorageReviewSummary,
} from "@/screens/settings/factory-storage";
import type { Theme } from "@/styles/theme";

const FACTORY_PLUGIN_ID = "software-factory";
const CHECKED = { checked: true } as const;
const UNCHECKED = { checked: false } as const;
const ThemedCheck = withUnistyles(Check);
const checkedIconMapping = (theme: Theme) => ({ color: theme.colors.surface0 });

interface StorageScanState {
  serverId: string;
  scan: FactoryStorageScanView | null;
  status: FactoryStorageScanStatus;
}

export function FactoryStorageSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const [scanState, setScanState] = useState<StorageScanState>({
    serverId,
    scan: null,
    status: "loading",
  });
  const [usageById, setUsageById] = useState<Record<string, FactoryDiskUsageView | "calculating">>(
    {},
  );
  const scanEpoch = useRef(0);
  const usageEpoch = useRef(0);
  const [reviewing, setReviewing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveMessage, setArchiveMessage] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const reasonId = useId();
  const scan = scanState.serverId === serverId ? scanState.scan : null;
  let scanStatus: FactoryStorageScanStatus = "loading";
  if (!connected) scanStatus = "offline";
  else if (scanState.serverId === serverId) scanStatus = scanState.status;
  const reviewAvailability = selectStorageReviewAvailability({ status: scanStatus, scan });
  const reviewReason = reviewAvailability.reason
    ? t(reviewReasonKey(reviewAvailability.reason))
    : null;

  const measureRows = useCallback(
    async (rows: readonly FactoryStorageRow[], requestedHost: string) => {
      if (!client) return;
      const epoch = usageEpoch.current + 1;
      usageEpoch.current = epoch;
      const calculating: Record<string, FactoryDiskUsageView | "calculating"> = {};
      for (const row of rows) calculating[row.factoryId] = "calculating";
      setUsageById(calculating);
      await Promise.all(
        rows.map(async (row) => {
          let next: FactoryDiskUsageView | "calculating" = diskUnavailable(row.factoryId);
          try {
            const parsed = parseFactoryDiskUsage(
              await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.storage.usage", {
                factoryId: row.factoryId,
              }),
            );
            if (parsed) next = parsed;
          } catch {
            next = diskUnavailable(row.factoryId);
          }
          if (usageEpoch.current !== epoch || serverIdRef.current !== requestedHost) return;
          setUsageById((current) => ({ ...current, [row.factoryId]: next }));
        }),
      );
    },
    [client],
  );
  const load = useCallback(async () => {
    const requestedHost = serverId;
    const epoch = ++scanEpoch.current;
    if (!client || !connected) {
      setScanState((current) => ({
        serverId: requestedHost,
        scan: current.serverId === requestedHost ? current.scan : null,
        status: "offline",
      }));
      return;
    }
    setScanState((current) => {
      const confirmedScan = current.serverId === requestedHost ? current.scan : null;
      return {
        serverId: requestedHost,
        scan: confirmedScan,
        status: confirmedScan ? "refreshing" : "loading",
      };
    });
    try {
      const parsed = parseFactoryStorageScan(
        await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.storage.scan", {}),
      );
      if (
        scanEpoch.current !== epoch ||
        serverIdRef.current !== requestedHost ||
        !connectedRef.current
      ) {
        return;
      }
      setScanState((current) => {
        const confirmedScan = current.serverId === requestedHost ? current.scan : null;
        return {
          serverId: requestedHost,
          scan: parsed ? keepStorageSelection(confirmedScan, parsed) : confirmedScan,
          status: parsed ? "ready" : "failed",
        };
      });
      if (parsed) void measureRows([...parsed.suggested, ...parsed.keep], requestedHost);
    } catch {
      if (
        scanEpoch.current !== epoch ||
        serverIdRef.current !== requestedHost ||
        !connectedRef.current
      ) {
        return;
      }
      setScanState((current) => ({
        serverId: requestedHost,
        scan: current.serverId === requestedHost ? current.scan : null,
        status: "failed",
      }));
    }
  }, [client, connected, measureRows, serverId]);

  useEffect(() => {
    setReviewing(false);
    void load();
    return () => {
      scanEpoch.current += 1;
      usageEpoch.current += 1;
    };
  }, [load]);
  const cancelUsage = useCallback(() => {
    if (!client) return;
    usageEpoch.current += 1;
    const ids = Object.keys(usageById).filter(
      (factoryId) => usageById[factoryId] === "calculating",
    );
    for (const factoryId of ids) {
      void client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.storage.usage.cancel", { factoryId });
    }
    setUsageById((current) => {
      const next = { ...current };
      for (const factoryId of ids) {
        if (next[factoryId] === "calculating") next[factoryId] = diskCancelled(factoryId);
      }
      return next;
    });
  }, [client, usageById]);
  const toggle = useCallback(
    (factoryId: string) => {
      setScanState((current) => {
        if (current.serverId !== serverId || !current.scan) return current;
        return {
          ...current,
          scan: {
            suggested: current.scan.suggested.map((row) => toggleRow(row, factoryId)),
            keep: current.scan.keep.map((row) => toggleRow(row, factoryId)),
          },
        };
      });
    },
    [serverId],
  );
  const scanAgain = useCallback(() => {
    void load();
  }, [load]);
  const openReview = useCallback(() => {
    if (!reviewAvailability.enabled) return;
    setArchiveMessage(null);
    setDeleteArmed(false);
    setReviewing(true);
  }, [reviewAvailability.enabled]);
  const closeReview = useCallback(() => {
    if (archiving || deleting) return;
    if (deleteArmed) {
      setDeleteArmed(false);
      return;
    }
    setReviewing(false);
  }, [archiving, deleteArmed, deleting]);
  const header = useMemo<SheetHeader>(
    () => ({
      title: t(
        deleteArmed
          ? "settings.host.factory.storage.deleteTitle"
          : "settings.host.factory.storage.reviewTitle",
      ),
    }),
    [deleteArmed, t],
  );
  const reviewRows = useMemo(() => (scan ? [...scan.suggested, ...scan.keep] : []), [scan]);
  const reviewLines = useMemo(() => storageReviewLines(reviewRows), [reviewRows]);
  const reviewSummary = useMemo(
    () => storageReviewSummary({ rows: reviewRows, usageById }),
    [reviewRows, usageById],
  );
  const archiveRecords = useCallback(async () => {
    if (!client || reviewLines.length === 0) return;
    const requestedHost = serverId;
    setArchiving(true);
    setArchiveMessage(null);
    try {
      const parsed = parseFactoryArchive(
        await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.storage.archive", {
          factoryIds: reviewLines.map((entry) => entry.factoryId),
        }),
      );
      if (serverIdRef.current !== requestedHost) return;
      if (!parsed) {
        setArchiveMessage(t("settings.host.factory.storage.archiveFailed"));
        return;
      }
      setArchiveMessage(
        t("settings.host.factory.storage.archiveResult", {
          completed: String(parsed.completed.length),
          untouched: String(parsed.untouched.length),
        }),
      );
      await load();
    } catch {
      if (serverIdRef.current === requestedHost) {
        setArchiveMessage(t("settings.host.factory.storage.archiveFailed"));
      }
    } finally {
      if (serverIdRef.current === requestedHost) setArchiving(false);
    }
  }, [client, load, reviewLines, serverId, t]);
  const armDelete = useCallback(() => setDeleteArmed(true), []);
  const deleteFiles = useCallback(async () => {
    if (!client || reviewLines.length === 0) return;
    const requestedHost = serverId;
    setDeleting(true);
    setArchiveMessage(null);
    try {
      const parsed = parseFactoryArchive(
        await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.storage.delete", {
          factoryIds: reviewLines.map((entry) => entry.factoryId),
        }),
      );
      if (serverIdRef.current !== requestedHost) return;
      if (!parsed) {
        setArchiveMessage(t("settings.host.factory.storage.deleteFailed"));
        return;
      }
      setArchiveMessage(
        t("settings.host.factory.storage.deleteResult", {
          completed: String(parsed.completed.length),
          untouched: String(parsed.untouched.length),
        }),
      );
      setDeleteArmed(false);
      await load();
    } catch {
      if (serverIdRef.current === requestedHost) {
        setArchiveMessage(t("settings.host.factory.storage.deleteFailed"));
      }
    } finally {
      if (serverIdRef.current === requestedHost) setDeleting(false);
    }
  }, [client, load, reviewLines, serverId, t]);
  const usageLabel = useCallback(
    (factoryId: string) => diskCaption(t, usageById[factoryId]),
    [t, usageById],
  );
  const usageDetail = useCallback(
    (factoryId: string) => diskDetail(t, usageById[factoryId]),
    [t, usageById],
  );
  const measuring = Object.values(usageById).some((usage) => usage === "calculating");

  return (
    <SettingsSection title={t("settings.host.factory.storage.title")}>
      <View style={styles.section}>
        {scan ? (
          <>
            <StorageGroup
              title={t("settings.host.factory.storage.suggested")}
              rows={scan.suggested}
              onToggle={toggle}
              usageLabel={usageLabel}
              usageDetail={usageDetail}
            />
            <StorageGroup
              title={t("settings.host.factory.storage.keep")}
              rows={scan.keep}
              onToggle={toggle}
              usageLabel={usageLabel}
              usageDetail={usageDetail}
            />
          </>
        ) : null}
        <View style={styles.actions}>
          <Button variant="secondary" size="sm" onPress={scanAgain}>
            {t("settings.host.factory.storage.scanAgain")}
          </Button>
          {measuring ? (
            <Button variant="secondary" size="sm" onPress={cancelUsage}>
              {t("settings.host.factory.storage.cancel")}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onPress={openReview}
            disabled={!reviewAvailability.enabled}
            accessibilityHint={reviewReason ?? undefined}
            aria-describedby={reviewReason ? reasonId : undefined}
          >
            {t("settings.host.factory.storage.review")}
          </Button>
        </View>
        <View style={styles.reviewReasonSlot}>
          {reviewReason ? (
            <Text nativeID={reasonId} style={styles.meta}>
              {reviewReason}
            </Text>
          ) : null}
        </View>
      </View>
      <AdaptiveModalSheet header={header} visible={reviewing} onClose={closeReview}>
        <StorageReviewCopy summary={reviewSummary} deleteArmed={deleteArmed} />
        {deleteArmed
          ? null
          : reviewLines.map((entry) => (
              <Text key={entry.factoryId} style={styles.name}>
                {entry.line}
              </Text>
            ))}
        {archiveMessage ? <Text style={styles.meta}>{archiveMessage}</Text> : null}
        <Button
          variant="secondary"
          size="sm"
          onPress={closeReview}
          disabled={archiving || deleting}
        >
          {t("settings.host.factory.storage.cancel")}
        </Button>
        {deleteArmed ? (
          <Button
            variant="destructive"
            size="sm"
            onPress={deleteFiles}
            disabled={deleting || reviewLines.length === 0}
            testID="factory-delete-files"
          >
            {deleting
              ? t("settings.host.factory.storage.deleting")
              : t("settings.host.factory.storage.deleteFiles")}
          </Button>
        ) : (
          <ArchiveActions
            archiving={archiving}
            disabled={reviewLines.length === 0}
            showDelete={reviewSummary.archived}
            onArchive={archiveRecords}
            onArmDelete={armDelete}
            archiveLabel={
              archiving
                ? t("settings.host.factory.storage.archiving")
                : t("settings.host.factory.storage.archiveRecords")
            }
            deleteLabel={t("settings.host.factory.storage.deleteFiles")}
          />
        )}
      </AdaptiveModalSheet>
    </SettingsSection>
  );
}

function reviewReasonKey(reason: StorageReviewUnavailableReason): string {
  switch (reason) {
    case "loading":
      return "settings.host.factory.storage.reviewReasonLoading";
    case "refreshing":
      return "settings.host.factory.storage.reviewReasonRefreshing";
    case "offline":
      return "settings.host.factory.storage.reviewReasonOffline";
    case "failed":
      return "settings.host.factory.storage.reviewReasonFailed";
    case "empty":
      return "settings.host.factory.storage.empty";
    case "noSelectable":
      return "settings.host.factory.storage.reviewReasonNoSelectable";
    case "noneSelected":
      return "settings.host.factory.storage.reviewReasonNoneSelected";
  }
}

function ArchiveActions({
  archiving,
  disabled,
  showDelete,
  onArchive,
  onArmDelete,
  archiveLabel,
  deleteLabel,
}: {
  archiving: boolean;
  disabled: boolean;
  showDelete: boolean;
  onArchive: () => void;
  onArmDelete: () => void;
  archiveLabel: string;
  deleteLabel: string;
}) {
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onPress={onArchive}
        disabled={archiving || disabled}
        testID="factory-archive-records"
      >
        {archiveLabel}
      </Button>
      {showDelete ? (
        <Button
          variant="secondary"
          size="sm"
          onPress={onArmDelete}
          disabled={archiving || disabled}
          testID="factory-delete-arm"
        >
          {deleteLabel}
        </Button>
      ) : null}
    </>
  );
}

function StorageReviewCopy({
  summary,
  deleteArmed,
}: {
  summary: StorageReviewSummary;
  deleteArmed: boolean;
}) {
  const { t } = useTranslation();
  if (deleteArmed) {
    return (
      <>
        {summary.directories.map((directory) => (
          <Text key={directory.factoryId} style={styles.name}>
            {directory.cwd}
          </Text>
        ))}
        <Text style={styles.meta}>{reviewSpaceLabel(t, summary, true)}</Text>
        <Text style={styles.meta}>{t("settings.host.factory.storage.deleteBody")}</Text>
      </>
    );
  }
  return (
    <>
      <Text style={styles.meta}>
        {t("settings.host.factory.storage.factoryCount", { count: summary.factoryCount })}
      </Text>
      <Text style={styles.meta}>{reviewRecordLabel(t, summary)}</Text>
      <Text style={styles.meta}>{reviewSpaceLabel(t, summary, false)}</Text>
      <Text style={styles.meta}>{t("settings.host.factory.storage.reviewBody")}</Text>
    </>
  );
}

function reviewRecordLabel(
  t: (key: string, values?: Record<string, string>) => string,
  summary: StorageReviewSummary,
): string {
  if (summary.agentCount === null || summary.workspaceCount === null) {
    return t("settings.host.factory.storage.estimateUnavailable");
  }
  return t("settings.host.factory.storage.recordCounts", {
    agents: String(summary.agentCount),
    workspaces: String(summary.workspaceCount),
  });
}

function reviewSpaceLabel(
  t: (key: string, values?: Record<string, string>) => string,
  summary: StorageReviewSummary,
  recovering: boolean,
): string {
  if (summary.bytes === null) return t("settings.host.factory.storage.estimateUnavailable");
  const size = formatDiskBytes(summary.bytes);
  if (recovering) return t("settings.host.factory.storage.recoverEstimate", { size });
  if (summary.bytesAreEstimate) return t("settings.host.factory.storage.estimated", { size });
  return t("settings.host.factory.storage.measured", { size });
}

function toggleRow(row: FactoryStorageRow, factoryId: string): FactoryStorageRow {
  if (row.factoryId !== factoryId || !row.selectable) return row;
  return { ...row, selected: !row.selected };
}

function StorageGroup({
  title,
  rows,
  onToggle,
  usageLabel,
  usageDetail,
}: {
  title: string;
  rows: readonly FactoryStorageRow[];
  onToggle: (factoryId: string) => void;
  usageLabel: (factoryId: string) => string;
  usageDetail: (factoryId: string) => string | null;
}) {
  if (rows.length === 0) return null;
  return (
    <View>
      <Text style={styles.group}>{title}</Text>
      {rows.map((row) => (
        <StorageRow
          key={row.factoryId}
          row={row}
          onToggle={onToggle}
          usageLabel={usageLabel(row.factoryId)}
          usageDetail={usageDetail(row.factoryId)}
        />
      ))}
    </View>
  );
}

function StorageRow({
  row,
  onToggle,
  usageLabel,
  usageDetail,
}: {
  row: FactoryStorageRow;
  onToggle: (factoryId: string) => void;
  usageLabel: string;
  usageDetail: string | null;
}) {
  const toggle = useCallback(() => onToggle(row.factoryId), [onToggle, row.factoryId]);
  let accessibilityState: typeof CHECKED | typeof UNCHECKED | undefined;
  if (row.selectable) accessibilityState = row.selected ? CHECKED : UNCHECKED;
  const rowRef = useRef<View>(null);
  useEffect(() => {
    if (!isWeb || !row.selectable) return;
    const element = rowRef.current as unknown as HTMLElement | null;
    if (!element) return;
    // RN Web Pressable activates Space for button roles, but not checkbox roles.
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.key !== " " && event.key !== "Spacebar") || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    };
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, [row.selectable, toggle]);
  return (
    <Pressable
      ref={rowRef}
      accessibilityRole={row.selectable ? "checkbox" : "text"}
      accessibilityState={accessibilityState}
      aria-checked={row.selectable ? row.selected : undefined}
      disabled={!row.selectable}
      onPress={toggle}
      style={styles.row}
    >
      {row.selectable ? (
        <View
          testID="factory-storage-selection-box"
          style={[styles.selectionBox, row.selected ? styles.selectionBoxChecked : null]}
        >
          {row.selected ? (
            <View testID="factory-storage-selection-check">
              <ThemedCheck size={14} uniProps={checkedIconMapping} />
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.selectionSpacer} />
      )}
      <View testID="factory-storage-row-content" style={styles.rowContent}>
        <Text style={styles.name}>{row.name}</Text>
        <Text style={styles.meta}>{row.status}</Text>
        <Text style={styles.meta}>{usageLabel}</Text>
        {usageDetail ? <Text style={styles.meta}>{usageDetail}</Text> : null}
      </View>
    </Pressable>
  );
}

function diskUnavailable(factoryId: string): FactoryDiskUsageView {
  return {
    factoryId,
    state: "unavailable",
    estimate: false,
    totalBytes: null,
    productBytes: null,
    worktreeBytes: null,
    evidenceBytes: null,
    otherBytes: null,
  };
}

function diskCancelled(factoryId: string): FactoryDiskUsageView {
  return {
    factoryId,
    state: "cancelled",
    estimate: true,
    totalBytes: null,
    productBytes: null,
    worktreeBytes: null,
    evidenceBytes: null,
    otherBytes: null,
  };
}

function diskCaption(
  t: (key: string, values?: { size: string }) => string,
  usage: FactoryDiskUsageView | "calculating" | undefined,
): string {
  if (!usage || usage === "calculating") return t("settings.host.factory.storage.calculating");
  if (usage.state === "unavailable") return t("settings.host.factory.storage.unknownSize");
  if (usage.state === "cancelled") return t("settings.host.factory.storage.cancelled");
  if (usage.state === "incomplete" || usage.totalBytes === null) {
    return t("settings.host.factory.storage.incomplete");
  }
  const size = formatDiskBytes(usage.totalBytes);
  if (usage.estimate) return t("settings.host.factory.storage.estimated", { size });
  return t("settings.host.factory.storage.measured", { size });
}

function diskDetail(
  t: (key: string, values?: { size: string }) => string,
  usage: FactoryDiskUsageView | "calculating" | undefined,
): string | null {
  if (!usage || usage === "calculating") return null;
  if (usage.state !== "ready" && usage.state !== "incomplete") return null;
  const size = (bytes: number | null) =>
    bytes === null ? t("settings.host.factory.storage.unknownSize") : formatDiskBytes(bytes);
  return [
    t("settings.host.factory.storage.product", { size: size(usage.productBytes) }),
    t("settings.host.factory.storage.worktree", { size: size(usage.worktreeBytes) }),
    t("settings.host.factory.storage.evidence", { size: size(usage.evidenceBytes) }),
    t("settings.host.factory.storage.other", { size: size(usage.otherBytes) }),
  ].join(" · ");
}

const styles = StyleSheet.create((theme) => ({
  section: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
  },
  group: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
  rowContent: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 0,
  },
  selectionSpacer: {
    width: 22,
    height: 22,
  },
  selectionBox: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.none,
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  selectionBoxChecked: {
    backgroundColor: theme.colors.foreground,
    borderColor: theme.colors.foreground,
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  reviewReasonSlot: {
    minHeight: theme.spacing[8],
  },
}));
