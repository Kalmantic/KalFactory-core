import { describe, expect, it } from "vitest";
import {
  COWORKER_RUN_LABEL,
  collectFactoryOwnedAgentIds,
  factoryDirectoryKey,
  factoryIdForWorkspace,
  factoryWorkspaceHomeKind,
  FACTORY_INTAKE_LABEL,
  isFactoryExecutionAgent,
  isFactoryInternalPath,
  isFactoryOwnedAgent,
  isFactorySlugName,
  isFactoryWorkspaceHome,
  isFactoryWorkspacePath,
} from "./factory-owned-agent";

const FACTORY_DIR = "/Users/k/Factories/factory-20260823-0252-8b66";

describe("isFactoryWorkspacePath", () => {
  it("matches New Factory directory names", () => {
    expect(isFactoryWorkspacePath(FACTORY_DIR)).toBe(true);
    expect(isFactoryWorkspacePath(`${FACTORY_DIR}/`)).toBe(true);
    expect(factoryDirectoryKey(FACTORY_DIR)).toBe(FACTORY_DIR);
    expect(isFactorySlugName("factory-20260823-0252-8b66")).toBe(true);
    expect(isFactorySlugName("HealthApp")).toBe(false);
  });

  it("rejects ordinary checkouts", () => {
    expect(isFactoryWorkspacePath("/Users/k/work/Software-Factory-Core")).toBe(false);
    expect(isFactoryWorkspacePath("/Users/k/Factories/todo-app")).toBe(false);
    expect(isFactoryWorkspacePath(null)).toBe(false);
  });
});

describe("isFactoryOwnedAgent", () => {
  it("is true when the Factory id label is present", () => {
    expect(isFactoryOwnedAgent({ labels: { "openkals.factory.id": "factory_1" } })).toBe(true);
  });

  it("is true for unlabeled stations on a Factory directory", () => {
    expect(isFactoryOwnedAgent({ cwd: FACTORY_DIR, labels: {} })).toBe(true);
  });

  it("keeps an intake planner Factory-owned without treating its intake id as a Factory id", () => {
    const planner = {
      workspaceId: "wks_a",
      cwd: "/repo/app",
      labels: { [FACTORY_INTAKE_LABEL]: "intake_1" },
    };

    expect(isFactoryOwnedAgent(planner)).toBe(true);
    expect(isFactoryExecutionAgent(planner)).toBe(false);
    expect(
      factoryIdForWorkspace({
        agents: [planner],
        workspaceId: "wks_a",
        workspaceDirectory: "/repo/app",
      }),
    ).toBeNull();
  });

  it("is false for ordinary agents", () => {
    expect(isFactoryOwnedAgent({ labels: {} })).toBe(false);
    expect(isFactoryOwnedAgent({ labels: { "openkals.factory.id": "  " } })).toBe(false);
    expect(isFactoryOwnedAgent({ labels: null })).toBe(false);
    expect(isFactoryOwnedAgent({ cwd: "/repo/app", labels: {} })).toBe(false);
    expect(isFactoryOwnedAgent(null)).toBe(false);
  });
});

describe("isFactoryWorkspaceHome", () => {
  it("opens Floor for an empty New Factory directory", () => {
    expect(isFactoryWorkspaceHome({ agents: [], workspaceDirectory: FACTORY_DIR })).toBe(true);
  });

  it("opens Floor when labeled agents exist in an ordinary directory", () => {
    expect(
      isFactoryWorkspaceHome({
        agents: [{ labels: { "openkals.factory.id": "factory_1" }, cwd: "/repo/app" }],
        workspaceDirectory: "/repo/app",
      }),
    ).toBe(true);
  });

  it("keeps an intake-only workspace on its explicit planning tab", () => {
    expect(
      isFactoryWorkspaceHome({
        agents: [{ labels: { [FACTORY_INTAKE_LABEL]: "intake_1" }, cwd: FACTORY_DIR }],
        workspaceDirectory: FACTORY_DIR,
      }),
    ).toBe(false);
    expect(
      factoryWorkspaceHomeKind({
        agents: [{ labels: { [FACTORY_INTAKE_LABEL]: "intake_1" }, cwd: FACTORY_DIR }],
        workspaceDirectory: FACTORY_DIR,
      }),
    ).toBe("intake");
  });

  it("opens Floor once an execution agent joins an intake workspace", () => {
    expect(
      isFactoryWorkspaceHome({
        agents: [
          { labels: { [FACTORY_INTAKE_LABEL]: "intake_1" }, cwd: "/repo/app" },
          { labels: { "openkals.factory.id": "factory_1" }, cwd: "/repo/app" },
        ],
        workspaceDirectory: "/repo/app",
      }),
    ).toBe(true);
    expect(
      factoryWorkspaceHomeKind({
        agents: [
          { labels: { [FACTORY_INTAKE_LABEL]: "intake_1" }, cwd: "/repo/app" },
          { labels: { "openkals.factory.id": "factory_1" }, cwd: "/repo/app" },
        ],
        workspaceDirectory: "/repo/app",
      }),
    ).toBe("execution");
  });

  it("does not let an execution agent in another workspace replace an intake tab", () => {
    expect(
      isFactoryWorkspaceHome({
        workspaceId: "wks_intake",
        agents: [
          {
            workspaceId: "wks_intake",
            labels: { [FACTORY_INTAKE_LABEL]: "intake_1" },
            cwd: "/repo/app",
          },
          {
            workspaceId: "wks_execution",
            labels: { "openkals.factory.id": "factory_1" },
            cwd: "/repo/other",
          },
        ],
        workspaceDirectory: "/repo/app",
      }),
    ).toBe(false);
  });

  it("stays off for ordinary workspaces", () => {
    expect(
      isFactoryWorkspaceHome({
        agents: [{ cwd: "/repo/app", labels: {} }],
        workspaceDirectory: "/repo/app",
      }),
    ).toBe(false);
  });
});

describe("factoryIdForWorkspace", () => {
  it("reads the Factory id from a same-cwd station", () => {
    expect(
      factoryIdForWorkspace({
        agents: [
          {
            workspaceId: "wks_a",
            cwd: FACTORY_DIR,
            labels: { "openkals.factory.id": "factory_1" },
          },
        ],
        workspaceId: "wks_b",
        workspaceDirectory: FACTORY_DIR,
      }),
    ).toBe("factory_1");
  });
});

describe("collectFactoryOwnedAgentIds", () => {
  it("includes same-cwd Factory stations from a clone workspace", () => {
    expect(
      collectFactoryOwnedAgentIds(
        [
          {
            id: "design",
            workspaceId: "wks_a",
            cwd: FACTORY_DIR,
            labels: {},
          },
        ],
        "wks_b",
        FACTORY_DIR,
      ),
    ).toEqual(new Set(["design"]));
  });

  it("keeps labeled stations on the current workspace", () => {
    expect(
      collectFactoryOwnedAgentIds(
        [
          {
            id: "gov",
            workspaceId: "wks_a",
            cwd: "/repo/app",
            labels: { "openkals.factory.id": "factory_1" },
          },
        ],
        "wks_a",
        "/repo/app",
      ),
    ).toEqual(new Set(["gov"]));
  });
});

describe("folders Factory made for itself", () => {
  it("are review worktrees, run folders and timestamped throwaways", () => {
    expect(
      isFactoryInternalPath("/Users/k/Factories/owned-review-workspaces/016a4f2c3ece/tree"),
    ).toBe(true);
    expect(isFactoryInternalPath("/Users/k/Factories/factory-20260829-0646-5e8d")).toBe(true);
    expect(isFactoryInternalPath("/Users/k/Projects/complex-intake-ui-1788706746555")).toBe(true);
  });

  it("are not the user's own projects, including ones Factory built", () => {
    expect(isFactoryInternalPath("/Users/k/Projects/AstroApp")).toBe(false);
    expect(isFactoryInternalPath("/Users/k/work/Software-Factory-Core")).toBe(false);
    expect(isFactoryInternalPath("/Users/k/Projects/click-counter")).toBe(false);
    expect(isFactoryInternalPath(null)).toBe(false);
  });
});

it("coworker ownership preserves conversation lifecycle and opens its own workspace panel", () => {
  const agent = {
    workspaceId: "coworker-workspace",
    cwd: "/same/path",
    labels: { [COWORKER_RUN_LABEL]: "run_1" },
  };
  expect(isFactoryOwnedAgent(agent)).toBe(true);
  expect(isFactoryExecutionAgent(agent)).toBe(false);
  expect(factoryWorkspaceHomeKind({ agents: [agent], workspaceId: "coworker-workspace" })).toBe(
    "coworker",
  );
  expect(
    factoryWorkspaceHomeKind({
      agents: [agent],
      workspaceId: "other",
      workspaceDirectory: "/same/path",
    }),
  ).toBeNull();
  expect(
    factoryWorkspaceHomeKind({
      agents: [
        agent,
        { workspaceId: "coworker-workspace", labels: { "openkals.factory.id": "factory_1" } },
      ],
      workspaceId: "coworker-workspace",
    }),
  ).toBe("execution");
});
