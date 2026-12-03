import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MutableRefObject } from "react";
import type { GestureType } from "react-native-gesture-handler";
import { Button } from "@/components/ui/button";
import type { SidebarWorkspacePlacement } from "@/hooks/sidebar-workspaces-view-model";
import { DraggableList, type DraggableRenderItemInfo } from "@/components/draggable-list";
import {
  canSelectForCleanup,
  flattenDirectorySections,
  groupWorkspacesByDirectory,
  reorderDirectorySection,
  type WorkspaceUsageFacts,
} from "@/components/sidebar/workspace-directory-groups";

const workspaceKeyExtractor = (workspace: SidebarWorkspacePlacement) => workspace.workspaceKey;

export function ProjectWorkspaceDirectoryList({
  workspaces,
  renderItem,
  onReorder,
  extraData,
  useNestable,
  parentGestureRef,
  dragGestureHostPresented,
  containerStyle,
  testID,
  activeWorkspaceId,
  factsFor,
}: {
  workspaces: SidebarWorkspacePlacement[];
  renderItem: (info: DraggableRenderItemInfo<SidebarWorkspacePlacement>) => ReactElement;
  onReorder: (workspaces: SidebarWorkspacePlacement[]) => void;
  extraData: unknown;
  useNestable: boolean;
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
  dragGestureHostPresented?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  testID: string;
  activeWorkspaceId: string | null;
  factsFor: (workspace: SidebarWorkspacePlacement) => WorkspaceUsageFacts;
}) {
  const sections = useMemo(
    () =>
      groupWorkspacesByDirectory(
        workspaces,
        (workspace) => workspace.workspaceDirectory ?? workspace.projectRootPath ?? "",
      ),
    [workspaces],
  );
  const grouped = sections.some((section) => section.kind === "group");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [reviewId, setReviewId] = useState<string | null>(null);
  const reorderSection = useCallback(
    (key: string, next: SidebarWorkspacePlacement[]) => {
      onReorder(reorderDirectorySection(sections, key, next));
    },
    [onReorder, sections],
  );
  const keepOrder = useCallback(() => {
    onReorder(flattenDirectorySections(sections));
  }, [onReorder, sections]);
  const toggle = useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  if (!grouped) {
    return (
      <DraggableList
        testID={testID}
        data={workspaces}
        keyExtractor={workspaceKeyExtractor}
        renderItem={renderItem}
        onDragEnd={onReorder}
        extraData={extraData}
        scrollEnabled={false}
        useDragHandle
        nestable={useNestable}
        simultaneousGestureRef={parentGestureRef}
        gestureHostPresented={dragGestureHostPresented}
        containerStyle={containerStyle}
      />
    );
  }

  return (
    <View testID={testID}>
      {sections.map((section) => {
        if (section.kind === "single") {
          return (
            <DraggableList
              key={section.workspace.workspaceKey}
              data={[section.workspace]}
              keyExtractor={workspaceKeyExtractor}
              renderItem={renderItem}
              onDragEnd={keepOrder}
              extraData={extraData}
              scrollEnabled={false}
              useDragHandle
              nestable={useNestable}
              simultaneousGestureRef={parentGestureRef}
              gestureHostPresented={dragGestureHostPresented}
            />
          );
        }
        const isCollapsed = collapsed.has(section.key);
        return (
          <DirectoryGroup
            key={section.key}
            directory={section.directory}
            count={section.workspaces.length}
            collapsed={isCollapsed}
            onToggle={toggle}
            workspaces={section.workspaces}
            renderItem={renderItem}
            extraData={extraData}
            useNestable={useNestable}
            parentGestureRef={parentGestureRef}
            dragGestureHostPresented={dragGestureHostPresented}
            activeWorkspaceId={activeWorkspaceId}
            factsFor={factsFor}
            reviewId={reviewId}
            onReview={setReviewId}
            onReorderSection={reorderSection}
          />
        );
      })}
    </View>
  );
}

function DirectoryGroup({
  directory,
  count,
  collapsed,
  onToggle,
  workspaces,
  renderItem,
  extraData,
  useNestable,
  parentGestureRef,
  dragGestureHostPresented,
  activeWorkspaceId,
  factsFor,
  reviewId,
  onReview,
  onReorderSection,
}: {
  directory: string;
  count: number;
  collapsed: boolean;
  onToggle: (key: string) => void;
  workspaces: SidebarWorkspacePlacement[];
  renderItem: (info: DraggableRenderItemInfo<SidebarWorkspacePlacement>) => ReactElement;
  extraData: unknown;
  useNestable: boolean;
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
  dragGestureHostPresented?: boolean;
  activeWorkspaceId: string | null;
  factsFor: (workspace: SidebarWorkspacePlacement) => WorkspaceUsageFacts;
  reviewId: string | null;
  onReview: (workspaceId: string) => void;
  onReorderSection: (key: string, workspaces: SidebarWorkspacePlacement[]) => void;
}) {
  const { t } = useTranslation();
  const toggle = useCallback(() => onToggle(directory), [directory, onToggle]);
  const reorder = useCallback(
    (next: SidebarWorkspacePlacement[]) => onReorderSection(directory, next),
    [directory, onReorderSection],
  );
  const candidates = workspaces.filter((workspace) =>
    canSelectForCleanup({
      active: workspace.workspaceId === activeWorkspaceId,
      facts: factsFor(workspace),
    }),
  );

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={collapsed ? COLLAPSED : EXPANDED}
        onPress={toggle}
        style={styles.header}
        testID="workspace-directory-group"
      >
        <Text style={styles.path} numberOfLines={1}>
          {directory}
        </Text>
        <Text style={styles.count}>{t("sidebar.directoryGroup.count", { count })}</Text>
      </Pressable>
      {collapsed ? null : (
        <DraggableList
          data={workspaces}
          keyExtractor={workspaceKeyExtractor}
          renderItem={renderItem}
          onDragEnd={reorder}
          extraData={extraData}
          scrollEnabled={false}
          useDragHandle
          nestable={useNestable}
          simultaneousGestureRef={parentGestureRef}
          gestureHostPresented={dragGestureHostPresented}
        />
      )}
      {candidates.map((workspace) => (
        <CleanupCandidate
          key={workspace.workspaceId}
          workspaceId={workspace.workspaceId}
          reviewing={reviewId === workspace.workspaceId}
          onReview={onReview}
        />
      ))}
    </View>
  );
}

const COLLAPSED = { expanded: false } as const;
const EXPANDED = { expanded: true } as const;

function CleanupCandidate({
  workspaceId,
  reviewing,
  onReview,
}: {
  workspaceId: string;
  reviewing: boolean;
  onReview: (workspaceId: string) => void;
}) {
  const { t } = useTranslation();
  const review = useCallback(() => onReview(workspaceId), [onReview, workspaceId]);
  return (
    <View style={styles.review}>
      <Text style={styles.count}>{t("sidebar.directoryGroup.possiblyUnused")}</Text>
      <Button variant="secondary" size="sm" onPress={review}>
        {t("sidebar.directoryGroup.reviewCleanup")}
      </Button>
      {reviewing ? (
        <Text style={styles.count}>{t("sidebar.directoryGroup.reviewDetail")}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    gap: theme.spacing[1],
  },
  path: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  review: {
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
    gap: theme.spacing[1],
    alignItems: "flex-start",
  },
}));
