import { useCallback, useRef, useState, type RefObject } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Lock } from "lucide-react-native";
import { z } from "zod";
import type { Person } from "@openkals/protocol/multiplayer/rpc-schemas";
import type { SteeringPolicy, SteeringSnapshot } from "@openkals/protocol/multiplayer/steering";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { useIsCompactFormFactor } from "@/constants/layout";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { personDeviceKind, steeringAccessCopyKey } from "./person-presentation";
import { useSteering } from "./use-steering";

const ThemedLock = withUnistyles(Lock);
const ThemedSpinner = withUnistyles(LoadingSpinner);
const muted = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const OTHER_RULES = ["ask", "block"] as const;
const SELECTED = { selected: true };
const UNSELECTED = { selected: false };

export function SteeringRequestRow({
  person,
  controller,
}: {
  person: Person;
  controller: ReturnType<typeof useSteering>;
}) {
  const { t } = useTranslation();
  const identity = person.identity;
  const name =
    identity?.emailVerified && identity.email
      ? identity.email
      : t("settings.host.steering.unverified");
  const device = t(`settings.host.people.device.${personDeviceKind(person)}`);
  const mutate = controller.change.mutate;
  const sessionId = person.sessionId;
  const allow = useCallback(
    () => mutate({ kind: "decision", sessionId, decision: "allow" }),
    [mutate, sessionId],
  );
  const block = useCallback(
    () => mutate({ kind: "decision", sessionId, decision: "block" }),
    [mutate, sessionId],
  );
  return (
    <View style={styles.row} testID={`steering-request-${person.sessionId}`}>
      <View style={styles.grow}>
        <Text style={styles.text}>{t("settings.host.steering.request", { name })}</Text>
        <Text style={styles.muted}>
          {device} · {person.sessionId.slice(-6)}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button
          size="sm"
          disabled={controller.change.isPending}
          loading={
            controller.change.isPending &&
            controller.change.variables?.kind === "decision" &&
            controller.change.variables.sessionId === sessionId &&
            controller.change.variables.decision === "allow"
          }
          onPress={allow}
        >
          {t("settings.host.steering.allow")}
        </Button>
        <Button size="sm" variant="ghost" disabled={controller.change.isPending} onPress={block}>
          {t("settings.host.steering.block")}
        </Button>
      </View>
    </View>
  );
}

export function SteeringChangeError({
  controller,
}: {
  controller: ReturnType<typeof useSteering>;
}) {
  const { t } = useTranslation();
  const refresh = controller.refresh;
  const retry = useCallback(() => {
    void refresh();
  }, [refresh]);
  if (!controller.change.error) return null;
  return (
    <View style={styles.errorRow} accessibilityRole="alert">
      <Text style={styles.error}>
        {t("settings.host.steering.changeFailed")}: {controller.change.error.message}
      </Text>
      <Button size="sm" variant="ghost" onPress={retry}>
        {t("settings.host.steering.reload")}
      </Button>
    </View>
  );
}

export function SteeringSection({ serverId }: { serverId: string }) {
  const controller = useSteering(serverId);
  return (
    <SteeringSectionContent key={`${serverId}:${controller.ownerKey}`} controller={controller} />
  );
}

function SteeringSectionContent({ controller }: { controller: ReturnType<typeof useSteering> }) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const [email, setEmail] = useState("");
  const input = useRef<EditingTextInputHandle>(null);
  const { state } = controller;
  const refresh = controller.refresh;
  const retry = useCallback(() => {
    void refresh();
  }, [refresh]);
  const prefix = "settings.host.steering";
  if (state.status !== "loaded") {
    return (
      <SettingsSection title={t(`${prefix}.title`)}>
        <View style={[settingsStyles.card, styles.card]}>
          <Text style={styles.muted}>
            {t(`${prefix}.${state.status === "error" ? "failed" : state.status}`)}
          </Text>
          {state.status === "error" ? (
            <Button size="sm" onPress={retry}>
              {t(`${prefix}.retry`)}
            </Button>
          ) : null}
        </View>
      </SettingsSection>
    );
  }
  const { snapshot } = state;
  return (
    <SettingsSection title={t(`${prefix}.title`)}>
      <View style={[settingsStyles.card, styles.card]} testID="steering-settings">
        {snapshot.owner ? (
          <View style={styles.row}>
            <ThemedLock size={ICON_SIZE.sm} uniProps={muted} />
            <View style={styles.grow}>
              <Text style={styles.text}>
                {snapshot.owner.uid.startsWith("local-desktop:")
                  ? t("settings.host.people.device.thisComputer")
                  : (snapshot.owner.email ?? snapshot.owner.uid)}
              </Text>
              <Text style={styles.muted}>{t(`${prefix}.owner`)}</Text>
            </View>
          </View>
        ) : (
          <Text style={styles.muted}>{t(`${prefix}.unmanaged`)}</Text>
        )}
        <SteeringChangeError controller={controller} />
        {controller.change.isPending ? <ThemedSpinner size="small" uniProps={muted} /> : null}
        {!snapshot.canManage ? (
          <Text style={styles.muted} testID="steering-access-state">
            {t(steeringAccessCopyKey(snapshot.access))}
          </Text>
        ) : (
          <SteeringControls
            snapshot={snapshot}
            controller={controller}
            email={email}
            setEmail={setEmail}
            input={input}
            compact={compact}
          />
        )}
      </View>
    </SettingsSection>
  );
}

function SteeringControls({
  snapshot,
  controller,
  email,
  setEmail,
  input,
  compact,
}: {
  snapshot: SteeringSnapshot;
  controller: ReturnType<typeof useSteering>;
  email: string;
  setEmail: (value: string) => void;
  input: RefObject<EditingTextInputHandle | null>;
  compact: boolean;
}) {
  const { t } = useTranslation();
  const mutate = controller.change.mutate;
  const setPolicy = useCallback(
    (policy: SteeringPolicy) =>
      mutate({ kind: "policy", policy, expectedRevision: snapshot.revision }),
    [mutate, snapshot.revision],
  );
  const normalizedEmail = email.trim().toLowerCase();
  const validEmail = z.email().safeParse(normalizedEmail).success;
  const clear = useCallback(() => {
    input.current?.replaceText("");
    setEmail("");
  }, [input, setEmail]);
  const add = useCallback(
    () =>
      mutate(
        {
          kind: "policy",
          expectedRevision: snapshot.revision,
          policy: { ...snapshot.policy, allow: [...snapshot.policy.allow, normalizedEmail] },
        },
        { onSuccess: clear },
      ),
    [mutate, snapshot, normalizedEmail, clear],
  );
  return (
    <>
      <Text style={styles.label}>{t("settings.host.steering.approved")}</Text>
      {snapshot.policy.allow.map((entry) => (
        <ApprovedEmail
          key={entry}
          email={entry}
          policy={snapshot.policy}
          setPolicy={setPolicy}
          pending={controller.change.isPending}
        />
      ))}
      <Field label={t("settings.host.steering.email")}>
        <View style={styles.row}>
          <View style={styles.input}>
            <FormTextInput
              ref={input}
              initialValue={email}
              size={compact ? "md" : "sm"}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="teammate@example.com"
              accessibilityLabel={t("settings.host.steering.email")}
              testID="steering-email"
            />
          </View>
          <Button
            size={compact ? "md" : "sm"}
            disabled={
              !validEmail ||
              controller.change.isPending ||
              snapshot.policy.allow.includes(normalizedEmail) ||
              normalizedEmail === snapshot.owner?.email?.toLowerCase() ||
              snapshot.policy.allow.length >= 100
            }
            onPress={add}
          >
            {t("settings.host.steering.add")}
          </Button>
        </View>
      </Field>
      {email.length > 0 && !validEmail ? (
        <Text style={styles.error}>{t("settings.host.steering.invalidEmail")}</Text>
      ) : null}
      <Text style={styles.label}>{t("settings.host.steering.others")}</Text>
      <View style={styles.actions}>
        {OTHER_RULES.map((value) => (
          <SteeringRule
            key={value}
            value={value}
            policy={snapshot.policy}
            setPolicy={setPolicy}
            compact={compact}
            pending={controller.change.isPending}
          />
        ))}
      </View>
      {snapshot.pending.map((person) => (
        <SteeringRequestRow key={person.sessionId} person={person} controller={controller} />
      ))}
    </>
  );
}

function ApprovedEmail({
  email,
  policy,
  setPolicy,
  pending,
}: {
  email: string;
  policy: SteeringPolicy;
  setPolicy: (value: SteeringPolicy) => void;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const remove = useCallback(
    () => setPolicy({ ...policy, allow: policy.allow.filter((value) => value !== email) }),
    [email, policy, setPolicy],
  );
  return (
    <View style={styles.row}>
      <Text style={[styles.text, styles.grow]}>{email}</Text>
      <Button
        size="sm"
        variant="ghost"
        accessibilityLabel={t("settings.host.steering.remove", { email })}
        disabled={pending}
        onPress={remove}
      >
        {t("settings.host.people.remove")}
      </Button>
    </View>
  );
}

function SteeringRule({
  value,
  policy,
  setPolicy,
  compact,
  pending,
}: {
  value: SteeringPolicy["others"];
  policy: SteeringPolicy;
  setPolicy: (value: SteeringPolicy) => void;
  compact: boolean;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const select = useCallback(
    () => setPolicy({ ...policy, others: value }),
    [value, policy, setPolicy],
  );
  const selected = policy.others === value;
  return (
    <Button
      size={compact ? "md" : "sm"}
      variant={selected ? "secondary" : "ghost"}
      accessibilityState={selected ? SELECTED : UNSELECTED}
      disabled={pending}
      onPress={select}
    >
      {t(`settings.host.steering.${value}`)}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { padding: theme.spacing[3], gap: theme.spacing[3] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 120 },
  input: { flex: 1, minWidth: 160 },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], flexWrap: "wrap" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.sendbackText, fontSize: theme.fontSize.sm, flexShrink: 1 },
  errorRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], flexWrap: "wrap" },
}));
