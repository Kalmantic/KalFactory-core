import { useCallback, useMemo, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Globe,
  Monitor,
  MonitorSmartphone,
  MoreHorizontal,
  Smartphone,
  SquareTerminal,
  UserX,
  type LucideIcon,
} from "lucide-react-native";
import type { BlockedPerson, Person } from "@openkals/protocol/multiplayer/rpc-schemas";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { describeCompactTimeAgo } from "@/utils/time";
import {
  canRemovePerson,
  personDeviceKind,
  personEmail,
  personInitial,
  sortPeople,
  type PersonDeviceKind,
} from "./person-presentation";
import { usePeople, type PeopleList } from "./use-people";
import { useSteering } from "./use-steering";
import { SteeringChangeError } from "./steering-section";

const DEVICE_ICONS: Record<PersonDeviceKind, LucideIcon> = {
  cli: SquareTerminal,
  phone: Smartphone,
  thisComputer: Monitor,
  browser: Globe,
  unknown: MonitorSmartphone,
};

function Glyph({
  icon: Icon,
  size = ICON_SIZE.md,
  color,
}: {
  icon: ComponentType<{ size: number; color?: string }>;
  size?: number;
  color?: string;
}) {
  return <Icon size={size} color={color} />;
}
const ThemedGlyph = withUnistyles(Glyph);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const dangerMapping = (theme: Theme) => ({ color: theme.colors.sendbackText });

function Spinner({ color = "" }: { color?: string }) {
  return <LoadingSpinner size="small" color={color} />;
}
const ThemedSpinner = withUnistyles(Spinner);

const STATE_MESSAGE_KEYS = {
  offline: "settings.host.people.unavailable",
  unsupported: "settings.host.people.updateHost",
  loading: "settings.host.people.loading",
} as const;

export function HostPeoplePage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const people = usePeople(serverId);
  const steering = useSteering(serverId);
  const { state } = people;

  if (state.status !== "loaded") {
    const message =
      state.status === "error"
        ? t("settings.host.people.loadFailed")
        : t(STATE_MESSAGE_KEYS[state.status]);
    return (
      <View style={[settingsStyles.card, styles.stateCard]} testID="people-page-state">
        {state.status === "loading" ? <ThemedSpinner uniProps={mutedMapping} /> : null}
        <Text style={styles.stateText}>{message}</Text>
        {state.status === "error" ? (
          <Button variant="ghost" size="sm" onPress={people.refresh}>
            {t("settings.host.people.retry")}
          </Button>
        ) : null}
      </View>
    );
  }
  return <LoadedPeoplePage people={people} list={state.list} steering={steering} />;
}

function LoadedPeoplePage({
  people,
  list,
  steering,
}: {
  people: ReturnType<typeof usePeople>;
  list: PeopleList;
  steering: ReturnType<typeof useSteering>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const sorted = useMemo(() => sortPeople(list.people), [list.people]);
  const blocked = list.blocked;
  const canManage = list.canManage;
  const removePerson = people.remove;
  const unblockPerson = people.unblock;
  const mutateSteering = steering.change.mutate;
  const changeSteering = useCallback(
    (person: Person) =>
      mutateSteering({
        kind: "decision",
        sessionId: person.sessionId,
        decision: person.canSteer ? "block" : "allow",
      }),
    [mutateSteering],
  );
  const steeringAvailable = steering.state.status === "loaded" && steering.state.snapshot.canManage;

  const remove = useCallback(
    async (person: Person, block: boolean) => {
      const name = personEmail(person) ?? t("settings.host.people.unverified");
      const confirmed = await confirmDialog({
        title: t(block ? "settings.host.people.blockTitle" : "settings.host.people.removeTitle", {
          name,
        }),
        message: t(
          block ? "settings.host.people.blockMessage" : "settings.host.people.removeMessage",
        ),
        confirmLabel: t(
          block ? "settings.host.people.removeAndBlock" : "settings.host.people.remove",
        ),
        destructive: true,
      });
      if (!confirmed) return;
      try {
        await removePerson({ sessionId: person.sessionId, block });
      } catch {
        toast.error(t("settings.host.people.removeFailed"));
      }
    },
    [removePerson, t, toast],
  );
  const unblock = useCallback(
    async (entry: BlockedPerson) => {
      try {
        await unblockPerson(entry.id);
      } catch {
        toast.error(t("settings.host.people.unblockFailed"));
      }
    },
    [t, toast, unblockPerson],
  );

  return (
    <View testID="people-page">
      <SettingsSection title={t("settings.host.people.onThisComputer")}>
        <View style={settingsStyles.card}>
          {sorted.length === 0 ? (
            <View style={styles.stateCard}>
              <Text style={styles.stateText}>{t("settings.host.people.empty")}</Text>
            </View>
          ) : (
            sorted.map((person, index) => (
              <PersonRow
                key={person.sessionId}
                person={person}
                first={index === 0}
                removable={canRemovePerson(person, canManage)}
                removing={people.removingSessionId === person.sessionId}
                onRemove={remove}
                onSteering={steeringAvailable ? changeSteering : null}
                steeringPending={steering.change.isPending}
              />
            ))
          )}
        </View>
      </SettingsSection>
      <SteeringChangeError controller={steering} />
      {canManage && blocked.length > 0 ? (
        <SettingsSection title={t("settings.host.people.blocked")}>
          <View style={settingsStyles.card}>
            {blocked.map((entry, index) => (
              <BlockedRow
                key={entry.id}
                entry={entry}
                first={index === 0}
                unblocking={people.unblockingId === entry.id}
                onUnblock={unblock}
              />
            ))}
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}

function PersonAvatar({ email, kind }: { email: string | null; kind: PersonDeviceKind }) {
  return (
    <View style={styles.avatar}>
      {email ? (
        <Text style={styles.avatarLetter}>{personInitial(email)}</Text>
      ) : (
        <ThemedGlyph icon={DEVICE_ICONS[kind]} size={ICON_SIZE.sm} uniProps={mutedMapping} />
      )}
    </View>
  );
}

function PersonRow({
  person,
  first,
  removable,
  removing,
  onRemove,
  onSteering,
  steeringPending,
}: {
  person: Person;
  first: boolean;
  removable: boolean;
  removing: boolean;
  onRemove: (person: Person, block: boolean) => void;
  onSteering: ((person: Person) => void) | null;
  steeringPending: boolean;
}) {
  const { t } = useTranslation();
  const email = personEmail(person);
  const kind = personDeviceKind(person);
  const name = email ?? t("settings.host.people.unverified");
  const details = [
    t(`settings.host.people.device.${kind}`),
    person.transport === "relay" || person.transport === "direct"
      ? t(`settings.host.people.transport.${person.transport}`)
      : null,
    person.connectedAt ? describeCompactTimeAgo(new Date(person.connectedAt)).label : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  const badges = [
    person.isOwner ? t("settings.host.people.owner") : null,
    person.isYou ? t("settings.host.people.you") : null,
  ].filter((badge): badge is string => badge !== null);
  if (!person.isOwner && person.canSteer !== undefined) {
    const role = person.canSteer ? "approvedAccess" : "viewer";
    badges.push(t(`settings.host.steering.${role}`));
  }

  return (
    <View
      style={[settingsStyles.row, !first && settingsStyles.rowBorder]}
      testID={`people-row-${person.sessionId}`}
    >
      <PersonAvatar email={email} kind={kind} />
      <View style={styles.rowText}>
        <View style={styles.nameLine}>
          <Text style={[settingsStyles.rowTitle, styles.name]} numberOfLines={1}>
            {name}
          </Text>
          {badges.map((badge) => (
            <Text key={badge} style={styles.badge}>
              {badge}
            </Text>
          ))}
        </View>
        <Text style={settingsStyles.rowHint} numberOfLines={1}>
          {details}
        </Text>
      </View>
      {removable ? (
        <PersonActionsMenu
          person={person}
          name={name}
          removing={removing}
          onRemove={onRemove}
          onSteering={onSteering}
          steeringPending={steeringPending}
        />
      ) : null}
    </View>
  );
}

function PersonActionsMenu({
  person,
  name,
  removing,
  onRemove,
  onSteering,
  steeringPending,
}: {
  person: Person;
  name: string;
  removing: boolean;
  onRemove: (person: Person, block: boolean) => void;
  onSteering: ((person: Person) => void) | null;
  steeringPending: boolean;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const handleRemove = useCallback(() => onRemove(person, false), [onRemove, person]);
  const handleBlock = useCallback(() => onRemove(person, true), [onRemove, person]);
  const handleSteering = useCallback(() => onSteering?.(person), [onSteering, person]);
  const triggerStyle = useCallback(
    ({
      pressed,
      hovered,
      open,
    }: PressableStateCallbackType & { hovered?: boolean; open?: boolean }) => [
      styles.menuButton,
      (hovered || open) && styles.menuButtonHovered,
      pressed && styles.menuButtonPressed,
    ],
    [],
  );
  const removeLeading = useMemo(
    () => <ThemedGlyph icon={UserX} size={ICON_SIZE.md} uniProps={dangerMapping} />,
    [],
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={removing || steeringPending}
        hitSlop={8}
        style={triggerStyle}
        accessibilityRole="button"
        accessibilityLabel={t("settings.host.people.actionsFor", { name })}
        testID={`people-actions-${person.sessionId}`}
      >
        <ThemedGlyph
          icon={MoreHorizontal}
          size={compact ? ICON_SIZE.lg : ICON_SIZE.md}
          uniProps={mutedMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={220}>
        {onSteering ? (
          <DropdownMenuItem
            onSelect={handleSteering}
            status={steeringPending ? "pending" : "idle"}
            testID={`people-steering-${person.sessionId}`}
          >
            {t(`settings.host.steering.${person.canSteer ? "blockSteering" : "allowSteering"}`)}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          onSelect={handleRemove}
          status={removing ? "pending" : "idle"}
          testID={`people-remove-${person.sessionId}`}
        >
          {t("settings.host.people.remove")}
        </DropdownMenuItem>
        <DropdownMenuItem
          destructive
          leading={removeLeading}
          onSelect={handleBlock}
          status={removing ? "pending" : "idle"}
          testID={`people-block-${person.sessionId}`}
        >
          {t("settings.host.people.removeAndBlock")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BlockedRow({
  entry,
  first,
  unblocking,
  onUnblock,
}: {
  entry: BlockedPerson;
  first: boolean;
  unblocking: boolean;
  onUnblock: (entry: BlockedPerson) => void;
}) {
  const { t } = useTranslation();
  const email = entry.email?.trim() || null;
  const handleUnblock = useCallback(() => onUnblock(entry), [entry, onUnblock]);
  const blockedAt = entry.blockedAt ? new Date(entry.blockedAt) : null;
  return (
    <View
      style={[settingsStyles.row, !first && settingsStyles.rowBorder]}
      testID={`people-blocked-${entry.id}`}
    >
      <PersonAvatar email={email} kind="unknown" />
      <View style={styles.rowText}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {email ?? t("settings.host.people.blockedDevice")}
        </Text>
        {blockedAt ? (
          <Text style={settingsStyles.rowHint} numberOfLines={1}>
            {t("settings.host.people.blockedOn", { date: blockedAt.toLocaleDateString() })}
          </Text>
        ) : null}
      </View>
      <Button
        variant="outline"
        size="sm"
        onPress={handleUnblock}
        disabled={unblocking}
        testID={`people-unblock-${entry.id}`}
      >
        {t("settings.host.people.unblock")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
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
  avatar: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
    justifyContent: "center",
    marginRight: theme.spacing[3],
  },
  avatarLetter: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    marginRight: theme.spacing[2],
  },
  nameLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  name: {
    flexShrink: 1,
  },
  badge: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  menuButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  menuButtonHovered: {
    backgroundColor: theme.colors.surface3,
  },
  menuButtonPressed: {
    backgroundColor: theme.colors.surface3,
  },
}));
