import { describe, expect, it } from "vitest";

import type { CloneRun, TeamRole } from "./model.js";
import { stageNote } from "./notes.js";

const researcher: TeamRole = {
  id: "researcher",
  name: "April Dunford",
  role: "Researcher",
  prompt: "Research",
};

function run(): CloneRun {
  return {
    id: "note",
    url: "https://example.test/prospecting",
    stage: "design",
    status: "paused",
    checkpoint: "design",
    pause: null,
    pages: [
      {
        name: "out-0",
        url: "https://example.test/prospecting",
        title: "Prospecting",
        headings: [
          "Find the companies with a reason to buy.",
          "Teach what you sell",
          "Tell who your ideal prospects are",
          "Get your prospects",
          "Who it is for",
          "Research the fit",
          "Questions about the fit",
        ],
        buttons: ["Request a demo"],
        loggedIn: false,
        screenshot: null,
        text: "Compare vs Clay and vs Apollo.",
      },
    ],
    design: null,
    team: [researcher],
    projectPath: "/tmp/note",
    attempt: 0,
    repair: null,
    report: null,
    bugUrl: null,
    compares: [],
    error: null,
    localUrl: null,
  };
}

describe("clone stage notes", () => {
  it("keeps the research card short and names alternatives from the page", () => {
    const note = stageNote(researcher, run());
    expect(note.split("\n").length).toBeLessThanOrEqual(4);
    expect(note).toContain("Clay");
    expect(note).toContain("Apollo");
    expect(note).not.toContain("Questions about the fit");
  });
});
