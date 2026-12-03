export type AgentDateSectionKey = "today" | "yesterday" | "thisWeek" | "thisMonth" | "older";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A local calendar day represented without elapsed-hour or DST arithmetic. */
export function localCalendarDayOrdinal(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

export function currentLocalDayOrdinal(): number {
  return localCalendarDayOrdinal(new Date());
}

export function agentDateSectionKey(
  lastActivityAt: Date,
  todayOrdinal: number,
): AgentDateSectionKey {
  if (!Number.isFinite(lastActivityAt.getTime())) return "older";
  const diffDays = todayOrdinal - localCalendarDayOrdinal(lastActivityAt);

  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays <= 7) return "thisWeek";
  if (diffDays <= 30) return "thisMonth";
  return "older";
}
