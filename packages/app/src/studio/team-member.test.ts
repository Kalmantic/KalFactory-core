import { describe, expect, it } from "vitest";

import { FALLBACK_TEAM, initials, readSavedPersona, readTeam, who } from "./team-member";

describe("team members", () => {
  it("keeps the nine roles in pipeline order", () => {
    expect(FALLBACK_TEAM.map((member) => member.persona)).toEqual([
      "April Dunford",
      "Rob Fitzpatrick",
      "Jason Cohen",
      "Julie Zhuo",
      "Martin Fowler",
      "Boris Cherny",
      "Boris Cherny",
      "Kent Beck",
      "Margaret Hamilton",
    ]);
    expect(initials("April Dunford")).toBe("AD");
    expect(who({ id: "frontend", role: "Frontend", name: "Boris Cherny" })).toBe("Boris Cherny");
    expect(who({ id: "frontend", role: "Frontend", name: "Frontend" })).toBe("Boris Cherny");
    expect(FALLBACK_TEAM).toHaveLength(9);
  });

  it("reads a saved team and ignores a broken payload", () => {
    const team = readTeam({
      team: [
        {
          id: "pm",
          role: "PM",
          persona: "Jason Cohen",
          principle: "Cut the rest.",
          model: "default",
          prompt: "Write the brief.",
        },
        { id: "broken" },
      ],
    });
    expect(team).toHaveLength(1);
    expect(team[0]?.persona).toBe("Jason Cohen");
    expect(readTeam({ error: "no" })).toEqual([]);
    expect(
      readSavedPersona({
        persona: {
          id: "pm",
          role: "PM",
          persona: "Jason Cohen",
          principle: "Cut the rest.",
          model: "default",
          prompt: "Write the brief.",
        },
      })?.id,
    ).toBe("pm");
  });
});
