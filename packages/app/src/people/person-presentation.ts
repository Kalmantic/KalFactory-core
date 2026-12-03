import type { Person } from "@openkals/protocol/multiplayer/rpc-schemas";
import type { SteeringAccess } from "@openkals/protocol/multiplayer/steering";

export type PersonDeviceKind = "cli" | "phone" | "thisComputer" | "browser" | "unknown";

/** What kind of device a session is, from its hello and heartbeat. */
export function personDeviceKind(person: Person): PersonDeviceKind {
  if (person.clientType === "cli" || person.clientType === "mcp") return "cli";
  if (person.deviceType === "mobile") return "phone";
  if (person.deviceType === "web") return person.local ? "thisComputer" : "browser";
  return "unknown";
}

/** The verified email, or null for an unverified device. */
export function personEmail(person: Person): string | null {
  if (person.identity?.emailVerified !== true) return null;
  const email = person.identity?.email?.trim();
  return email ? email : null;
}

export function steeringAccessCopyKey(access: SteeringAccess) {
  if (access.canSteer) return "settings.host.steering.approvedAccess";
  if (access.status === "identity_expired") return "settings.host.steering.expired";
  if (access.status === "pending") return "settings.host.steering.pendingViewer";
  return "settings.host.steering.viewer";
}

/** The avatar letter: the email's first character, uppercased. */
export function personInitial(email: string): string {
  return (Array.from(email)[0] ?? "?").toLocaleUpperCase();
}

/** The owner first, then you, then everyone else by when they connected. */
export function sortPeople(people: readonly Person[]): Person[] {
  const rank = (person: Person) => {
    if (person.isOwner) return 0;
    if (person.isYou) return 1;
    return 2;
  };
  return [...people].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      (left.connectedAt ?? "").localeCompare(right.connectedAt ?? "") ||
      left.sessionId.localeCompare(right.sessionId),
  );
}

/** Remove actions show on someone else's row when the caller manages people. */
export function canRemovePerson(person: Person, canManage: boolean): boolean {
  return (
    canManage &&
    person.isYou !== true &&
    person.isOwner !== true &&
    person.steeringStatus !== "owner"
  );
}
