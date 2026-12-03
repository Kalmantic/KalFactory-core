import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import {
  Accessibility,
  Blocks,
  Bot,
  ClipboardCheck,
  Code,
  Database,
  GitMerge,
  PackageCheck,
  PenTool,
  Route,
  Search,
  ShieldCheck,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Alert } from "@/components/ui/alert";
import { SOFT_CONTROL_RADIUS } from "@/components/ui/control-geometry";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  filteredRoleProfiles,
  openRolePromptsModel,
  ROLE_GROUPS,
  ROLE_ICONS,
  STATION_ROLES,
  type RoleDraft,
  type RoleProfile,
  type RolePromptsModel,
  type RolePromptsState,
} from "./role-prompts-model";

const icons = {
  Accessibility,
  Blocks,
  Bot,
  ClipboardCheck,
  Code,
  Database,
  GitMerge,
  PackageCheck,
  PenTool,
  Route,
  Search,
  ShieldCheck,
};
function RoleIcon({ name, color }: { name: RoleDraft["icon"]; color?: string }) {
  const Icon = icons[name];
  return <Icon size={ICON_SIZE.sm} color={color} />;
}
const ThemedRoleIcon = withUnistyles(RoleIcon);
const iconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function RolePromptsSection({ serverId }: { serverId: string }) {
  const connected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);
  if (!connected || !client) return null;
  return <ConnectedRolePrompts key={serverId} serverId={serverId} />;
}

function ConnectedRolePrompts({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [model] = useState(() =>
    openRolePromptsModel({
      invoke: (method, input) => {
        if (!client) return Promise.reject(new Error(t("settings.host.rolePrompts.unavailable")));
        return client.invokePluginRpc("software-factory", method, input);
      },
    }),
  );
  useEffect(() => {
    void model.load();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const compact = useIsCompactFormFactor();
  const size = compact ? "md" : "sm";
  const tags = [...new Set(state.config?.profiles.flatMap((profile) => profile.tags) ?? [])].sort();
  const visible = filteredRoleProfiles(state);
  const add = useCallback(() => model.add(), [model]);
  const retry = useCallback(() => void model.load(), [model]);
  const groupChange = useCallback(
    (value: string) => model.filter(value, state.tagFilter),
    [model, state.tagFilter],
  );
  const tagChange = useCallback(
    (value: string) => model.filter(state.groupFilter, value),
    [model, state.groupFilter],
  );
  const groupDisplay = useMemo(
    () => ({
      label: state.groupFilter
        ? t(`settings.host.rolePrompts.groups.${state.groupFilter}`)
        : t("settings.host.rolePrompts.allGroups"),
    }),
    [state.groupFilter, t],
  );
  const tagDisplay = useMemo(
    () => ({ label: state.tagFilter || t("settings.host.rolePrompts.allTags") }),
    [state.tagFilter, t],
  );
  const addButton = useMemo(
    () => (
      <Button
        size={size}
        variant="outline"
        style={styles.softButton}
        disabled={state.pending || state.status !== "loaded"}
        onPress={add}
        testID="role-prompts-add"
      >
        {t("settings.host.rolePrompts.add")}
      </Button>
    ),
    [add, size, state.pending, state.status, t],
  );
  return (
    <SettingsSection
      title={t("settings.host.rolePrompts.title")}
      trailing={addButton}
      testID="role-prompts-section"
    >
      <Text style={settingsStyles.rowHint}>{t("settings.host.rolePrompts.futureRuns")}</Text>
      {state.status !== "loaded" ? (
        <View style={settingsStyles.card}>
          <Text style={styles.note}>
            {t(
              state.status === "loading"
                ? "settings.host.rolePrompts.loading"
                : "settings.host.rolePrompts.unavailable",
            )}
          </Text>
          {state.status === "unavailable" ? (
            <Button variant="ghost" size={size} onPress={retry}>
              {t("settings.host.rolePrompts.reload")}
            </Button>
          ) : null}
        </View>
      ) : (
        <>
          <View style={styles.filters}>
            <View style={styles.filter}>
              <SelectField
                label={t("settings.host.rolePrompts.group")}
                value={state.groupFilter}
                selectedDisplay={groupDisplay}
                options={[
                  { id: "all", value: "", label: t("settings.host.rolePrompts.allGroups") },
                  ...ROLE_GROUPS.map((group) => ({
                    id: group,
                    value: group,
                    label: t(`settings.host.rolePrompts.groups.${group}`),
                  })),
                ]}
                onChange={groupChange}
                placeholder=""
                emptyText=""
                size={size}
                appearance="soft"
                disabled={state.pending}
                searchable={false}
                testID="role-prompts-group-filter"
              />
            </View>
            <View style={styles.filter}>
              <SelectField
                label={t("settings.host.rolePrompts.tag")}
                value={state.tagFilter}
                selectedDisplay={tagDisplay}
                options={[
                  { id: "all", value: "", label: t("settings.host.rolePrompts.allTags") },
                  ...tags.map((tag) => ({ id: tag, value: tag, label: tag })),
                ]}
                onChange={tagChange}
                placeholder=""
                emptyText=""
                size={size}
                appearance="soft"
                disabled={state.pending}
                testID="role-prompts-tag-filter"
              />
            </View>
          </View>
          <View style={compact ? styles.stack : styles.workspace}>
            <View
              style={compact ? styles.compactList : styles.list}
              accessibilityRole="tablist"
              accessibilityLabel={t("settings.host.rolePrompts.title")}
            >
              {ROLE_GROUPS.map((group) => {
                const profiles = visible.filter((profile) => profile.group === group);
                return profiles.length ? (
                  <View style={styles.listGroup} key={group}>
                    <Text style={styles.groupLabel}>
                      {t(`settings.host.rolePrompts.groups.${group}`)}
                    </Text>
                    {profiles.map((profile) => (
                      <RoleProfileButton
                        key={profile.id}
                        size={size}
                        disabled={state.pending}
                        selected={state.draft?.id === profile.id}
                        profile={profile}
                        model={model}
                      />
                    ))}
                  </View>
                ) : null;
              })}
              {!visible.length ? (
                <Text style={styles.note}>{t("settings.host.rolePrompts.noMatches")}</Text>
              ) : null}
            </View>
            <View style={styles.editor}>
              {state.draft &&
              (state.draft.id === null ||
                visible.some((profile) => profile.id === state.draft?.id)) ? (
                <RoleEditor
                  key={state.editorVersion}
                  model={model}
                  state={state}
                  draft={state.draft}
                />
              ) : null}
            </View>
          </View>
        </>
      )}
    </SettingsSection>
  );
}

function RoleProfileButton({
  profile,
  model,
  selected,
  disabled,
  size,
}: {
  profile: RoleProfile;
  model: RolePromptsModel;
  selected: boolean;
  disabled: boolean;
  size: "sm" | "md";
}) {
  const { t } = useTranslation();
  const select = useCallback(() => model.select(profile.id), [model, profile.id]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const icon = useMemo(
    () => <ThemedRoleIcon name={profile.icon} uniProps={iconMapping} />,
    [profile.icon],
  );
  return (
    <Button
      variant={selected ? "secondary" : "ghost"}
      disabled={disabled}
      size={size}
      onPress={select}
      leftIcon={icon}
      style={styles.roleButton}
      accessibilityRole="tab"
      accessibilityState={accessibilityState}
      aria-selected={selected}
      testID={`role-profile-${profile.id}`}
    >
      {profile.builtin ? t(`settings.host.rolePrompts.roles.${profile.role}`) : profile.name}
    </Button>
  );
}

function RoleEditor({
  model,
  state,
  draft,
}: {
  model: RolePromptsModel;
  state: RolePromptsState;
  draft: RoleDraft;
}) {
  const { t } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const builtin =
    state.config?.profiles.find((profile) => profile.id === draft.id)?.builtin ?? false;
  const save = useCallback(() => void model.save(), [model]);
  const reset = useCallback(() => void model.reset(), [model]);
  const cancel = useCallback(() => model.cancel(), [model]);
  const reload = useCallback(() => void model.load(), [model]);
  const changeName = useCallback((value: string) => model.edit("name", value), [model]);
  const changeTags = useCallback((value: string) => model.edit("tags", value), [model]);
  const changeInspiration = useCallback(
    (value: string) => model.edit("inspiration", value),
    [model],
  );
  const changePrompt = useCallback((value: string) => model.edit("prompt", value), [model]);
  const changeRole = useCallback((value: RoleDraft["role"]) => model.edit("role", value), [model]);
  const changeIcon = useCallback((value: RoleDraft["icon"]) => model.edit("icon", value), [model]);
  const suggestIcon = useCallback(() => model.suggestIcon(), [model]);
  const changeGroup = useCallback(
    (value: RoleDraft["group"]) => model.edit("group", value),
    [model],
  );
  const changeActivate = useCallback((value: boolean) => model.edit("activate", value), [model]);
  const roleDisplay = useMemo(
    () => ({ label: t(`settings.host.rolePrompts.roles.${draft.role}`) }),
    [draft.role, t],
  );
  const iconDisplay = useMemo(
    () => ({ label: t(`settings.host.rolePrompts.icons.${draft.icon}`) }),
    [draft.icon, t],
  );
  const groupDisplay = useMemo(
    () => ({ label: t(`settings.host.rolePrompts.groups.${draft.group}`) }),
    [draft.group, t],
  );
  const triggerIcon = useMemo(
    () => <ThemedRoleIcon name={draft.icon} uniProps={iconMapping} />,
    [draft.icon],
  );
  const activeLabel = t("settings.host.rolePrompts.activate", {
    role: t(`settings.host.rolePrompts.roles.${draft.role}`),
  });
  return (
    <View style={styles.form} testID="role-prompts-editor">
      {!builtin ? (
        <Field label={t("settings.host.rolePrompts.name")}>
          <FormTextInput
            initialValue={draft.name}
            onChangeText={changeName}
            maxLength={80}
            editable={!state.pending}
            size={size}
            appearance="soft"
            testID="role-prompts-name"
          />
        </Field>
      ) : (
        <Text style={styles.editorTitle}>{t(`settings.host.rolePrompts.roles.${draft.role}`)}</Text>
      )}
      {!builtin ? (
        <SelectField
          label={t("settings.host.rolePrompts.stationType")}
          value={draft.role}
          selectedDisplay={roleDisplay}
          options={STATION_ROLES.map((role) => ({
            id: role,
            value: role,
            label: t(`settings.host.rolePrompts.roles.${role}`),
          }))}
          onChange={changeRole}
          placeholder=""
          emptyText=""
          size={size}
          appearance="soft"
          disabled={state.pending}
          testID="role-prompts-station-type"
        />
      ) : null}
      <View style={styles.filters}>
        <View style={styles.filter}>
          <SelectField
            label={t("settings.host.rolePrompts.icon")}
            value={draft.icon}
            selectedDisplay={iconDisplay}
            options={ROLE_ICONS.map((icon) => ({
              id: icon,
              value: icon,
              label: t(`settings.host.rolePrompts.icons.${icon}`),
            }))}
            onChange={changeIcon}
            triggerLeading={triggerIcon}
            placeholder=""
            emptyText=""
            size={size}
            appearance="soft"
            disabled={state.pending}
            testID="role-prompts-icon"
          />
          <Button
            size={size}
            variant="ghost"
            style={styles.softButton}
            disabled={state.pending}
            onPress={suggestIcon}
            testID="role-prompts-suggest-icon"
          >
            {t("settings.host.rolePrompts.suggestIcon")}
          </Button>
        </View>
        <View style={styles.filter}>
          <SelectField
            label={t("settings.host.rolePrompts.group")}
            value={draft.group}
            selectedDisplay={groupDisplay}
            options={ROLE_GROUPS.map((group) => ({
              id: group,
              value: group,
              label: t(`settings.host.rolePrompts.groups.${group}`),
            }))}
            onChange={changeGroup}
            placeholder=""
            emptyText=""
            size={size}
            appearance="soft"
            disabled={state.pending}
            searchable={false}
            testID="role-prompts-group"
          />
        </View>
      </View>
      <Field
        label={t("settings.host.rolePrompts.tags")}
        hint={t("settings.host.rolePrompts.tagsHint")}
      >
        <FormTextInput
          initialValue={draft.tags}
          onChangeText={changeTags}
          maxLength={190}
          editable={!state.pending}
          size={size}
          appearance="soft"
          testID="role-prompts-tags"
        />
      </Field>
      <Field label={t("settings.host.rolePrompts.inspiration")}>
        <FormTextInput
          initialValue={draft.inspiration}
          onChangeText={changeInspiration}
          maxLength={120}
          editable={!state.pending}
          size={size}
          appearance="soft"
          testID="role-prompts-inspiration"
        />
      </Field>
      <Field
        label={t("settings.host.rolePrompts.prompt")}
        hint={t("settings.host.rolePrompts.contractHint")}
      >
        <FormTextInput
          initialValue={draft.prompt}
          onChangeText={changePrompt}
          maxLength={600}
          multiline
          minimumRows={8}
          editable={!state.pending}
          size={size}
          appearance="soft"
          testID="role-prompts-prompt"
        />
      </Field>
      <View style={styles.activation}>
        <Text style={styles.activationLabel}>{activeLabel}</Text>
        <Switch
          value={draft.activate}
          onValueChange={changeActivate}
          disabled={
            state.pending ||
            (builtin && state.config?.activeByRole.some((entry) => entry.profileId === draft.id))
          }
          accessibilityLabel={activeLabel}
          testID="role-prompts-activate"
        />
      </View>
      {state.error ? (
        <Alert
          variant="error"
          title={t(`settings.host.rolePrompts.errors.${state.error}`)}
          description={state.detail ?? undefined}
          testID="role-prompts-error"
        >
          {state.error === "stale" ? (
            <Button size={size} variant="outline" style={styles.softButton} onPress={reload}>
              {t("settings.host.rolePrompts.reload")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      {state.saved ? (
        <Text style={styles.note} testID="role-prompts-saved">
          {t("settings.host.rolePrompts.saved")}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {builtin ? (
          <Button
            size={size}
            variant="ghost"
            style={styles.softButton}
            disabled={state.pending}
            onPress={reset}
            testID="role-prompts-reset"
          >
            {t("settings.host.rolePrompts.reset")}
          </Button>
        ) : null}
        <Button
          size={size}
          variant="ghost"
          style={styles.softButton}
          disabled={state.pending}
          onPress={cancel}
          testID="role-prompts-cancel"
        >
          {t("settings.host.rolePrompts.cancel")}
        </Button>
        <Button
          size={size}
          variant="secondary"
          style={styles.softButton}
          disabled={state.pending}
          onPress={save}
          testID="role-prompts-save"
        >
          {t(state.pending ? "settings.host.rolePrompts.saving" : "settings.host.rolePrompts.save")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  workspace: { flexDirection: "row", gap: theme.spacing[6], alignItems: "flex-start" },
  stack: { gap: theme.spacing[4] },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  filter: { flexGrow: 1, flexBasis: 140, minWidth: 0 },
  list: { width: 192, gap: theme.spacing[6] },
  compactList: { gap: theme.spacing[4] },
  listGroup: { gap: theme.spacing[2] },
  roleButton: {
    justifyContent: "flex-start",
    borderRadius: SOFT_CONTROL_RADIUS,
    outlineColor: theme.colors.foregroundExtraMuted,
  },
  softButton: {
    borderRadius: SOFT_CONTROL_RADIUS,
    outlineColor: theme.colors.foregroundExtraMuted,
  },
  editor: { flex: 1, minWidth: 0 },
  form: {
    gap: theme.spacing[4],
    padding: theme.spacing[6],
    borderRadius: SOFT_CONTROL_RADIUS,
    backgroundColor: theme.colors.surface0,
    // RN Web cannot apply shadowOpacity to Unistyles CSS-variable colors.
    ...(isWeb
      ? { boxShadow: `0 2px 12px color-mix(in srgb, ${theme.colors.foreground} 4%, transparent)` }
      : {
          shadowColor: theme.colors.foreground,
          shadowOpacity: 0.04,
          shadowOffset: { width: 0, height: 2 },
          shadowRadius: 12,
          elevation: 1,
        }),
  },
  groupLabel: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.ui,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[3],
  },
  editorTitle: {
    fontSize: theme.fontSize.base,
    fontFamily: theme.fontFamily.ui,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  note: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.ui,
    color: theme.colors.foregroundMuted,
    padding: theme.spacing[2],
  },
  activation: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  activationLabel: {
    flex: 1,
    fontSize: theme.fontSize.base,
    fontFamily: theme.fontFamily.ui,
    color: theme.colors.foreground,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
