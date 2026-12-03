import { describe, expect, it } from "vitest";
import { createRunFolder, runFolderNames, type RunFolderClient } from "./run-folder";

function client(responses: Record<string, { errorCode: string } | "ok">): RunFolderClient & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async createProjectDirectory({ parentPath, name }) {
      const key = `${parentPath}/${name}`;
      calls.push(key);
      const response = responses[key] ?? responses[parentPath] ?? "ok";
      if (response === "ok") {
        return {
          directoryPath: `/home/u/${key.replace("~/", "")}`,
          project: { projectId: `prj_${name}` },
          error: null,
          errorCode: null,
        };
      }
      return { directoryPath: null, project: null, error: "no", errorCode: response.errorCode };
    },
  };
}

describe("the folder Build Something New makes", () => {
  it("is named from the goal and numbered when taken, within 16 characters", () => {
    expect(runFolderNames("Build me a tool: a click counter", 3)).toEqual([
      "click-counter",
      "click-counter-2",
      "click-counter-3",
    ]);
    for (const name of runFolderNames("Build a recipe planner for busy families", 9)) {
      expect(name.length).toBeLessThanOrEqual(16);
    }
  });

  it("is made in ~/Projects, the next free name when one is taken", async () => {
    const fake = client({ "~/Projects/click-counter": { errorCode: "directory_exists" } });
    const result = await createRunFolder({ goal: "build me a click counter", client: fake });
    expect(result).toMatchObject({ ok: true, cwd: "/home/u/Projects/click-counter-2" });
    expect(fake.calls).toEqual(["~/Projects/click-counter", "~/Projects/click-counter-2"]);
  });

  it("falls back to the home folder when there is no ~/Projects", async () => {
    const fake = client({ "~/Projects": { errorCode: "parent_directory_not_found" } });
    const result = await createRunFolder({ goal: "build me a click counter", client: fake });
    expect(result).toMatchObject({ ok: true });
    expect(fake.calls).toEqual(["~/Projects/click-counter", "~/click-counter"]);
  });

  it("says so when the folder cannot be made", async () => {
    const fake = client({ "~/Projects": { errorCode: "permission_denied" } });
    await expect(
      createRunFolder({ goal: "build me a click counter", client: fake }),
    ).resolves.toEqual({ ok: false, message: "no" });
  });
});
