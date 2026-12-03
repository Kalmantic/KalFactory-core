import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agentDateSectionKey,
  currentLocalDayOrdinal,
  localCalendarDayOrdinal,
} from "./agent-date-section";

const originalTimeZone = process.env.TZ;

function localDate(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day, 12);
}

beforeAll(() => {
  process.env.TZ = "America/Los_Angeles";
});

afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
  vi.useRealTimers();
});

describe("History local date sections", () => {
  it("uses local calendar days across spring DST and the seven- and thirty-day boundaries", () => {
    const today = localDate(2026, 3, 8);
    const yesterday = localDate(2026, 3, 7);
    const ordinal = localCalendarDayOrdinal(today);
    expect((today.getTime() - yesterday.getTime()) / 3_600_000).toBe(23);
    expect(ordinal - localCalendarDayOrdinal(yesterday)).toBe(1);

    expect(agentDateSectionKey(today, ordinal)).toBe("today");
    expect(agentDateSectionKey(yesterday, ordinal)).toBe("yesterday");
    expect(agentDateSectionKey(localDate(2026, 3, 1), ordinal)).toBe("thisWeek");
    expect(agentDateSectionKey(localDate(2026, 2, 28), ordinal)).toBe("thisMonth");
    expect(agentDateSectionKey(localDate(2026, 2, 6), ordinal)).toBe("thisMonth");
    expect(agentDateSectionKey(localDate(2026, 2, 5), ordinal)).toBe("older");

    const afterSpringOrdinal = localCalendarDayOrdinal(localDate(2026, 3, 15));
    expect(afterSpringOrdinal - localCalendarDayOrdinal(yesterday)).toBe(8);
    expect(agentDateSectionKey(yesterday, afterSpringOrdinal)).toBe("thisMonth");
  });

  it("keeps a fall-DST yesterday, future activity, and invalid activity in stable sections", () => {
    const ordinal = localCalendarDayOrdinal(localDate(2026, 11, 1));
    const yesterday = localDate(2026, 10, 31);
    const today = localDate(2026, 11, 1);
    expect((today.getTime() - yesterday.getTime()) / 3_600_000).toBe(25);
    expect(ordinal - localCalendarDayOrdinal(yesterday)).toBe(1);
    expect(agentDateSectionKey(yesterday, ordinal)).toBe("yesterday");
    expect(agentDateSectionKey(localDate(2026, 11, 2), ordinal)).toBe("today");
    expect(agentDateSectionKey(new Date("not-a-date"), ordinal)).toBe("older");

    const afterFallOrdinal = localCalendarDayOrdinal(localDate(2026, 11, 2));
    expect(agentDateSectionKey(new Date(2026, 10, 1, 0, 30), afterFallOrdinal)).toBe("yesterday");
  });

  it("reads the current local calendar day at snapshot time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(localDate(2026, 3, 7));
    const first = currentLocalDayOrdinal();
    vi.setSystemTime(localDate(2026, 3, 8));
    expect(currentLocalDayOrdinal()).toBe(first + 1);
    vi.useRealTimers();
  });
});
