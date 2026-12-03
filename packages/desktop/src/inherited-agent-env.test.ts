import { describe, expect, test } from "vitest";
import { dropInheritedAgentEnv } from "./inherited-agent-env";

function agentEnv(): NodeJS.ProcessEnv {
  return {
    HOME: "/Users/k",
    PATH: "/usr/bin",
    OPENKALS_AGENT_ID: "d14d4d4c",
    OPENKALS_AGENT_CWD: "/tmp/worktree",
    OPENKALS_HOME: "/repo/.dev/openkals-home",
    OPENKALS_LISTEN: "127.0.0.1:6768",
    OPENKALS_DEV_MANAGED_HOME: "1",
  };
}

describe("a packaged app opened by an agent", () => {
  test("starts from none of the agent's openKals settings", () => {
    const env = agentEnv();
    const dropped = dropInheritedAgentEnv({ env, isPackaged: true, cliPassthrough: false });
    expect(dropped.sort()).toEqual([
      "OPENKALS_AGENT_CWD",
      "OPENKALS_AGENT_ID",
      "OPENKALS_DEV_MANAGED_HOME",
      "OPENKALS_HOME",
      "OPENKALS_LISTEN",
    ]);
    expect(env).toEqual({ HOME: "/Users/k", PATH: "/usr/bin" });
  });

  test("opened with only the repo's dev home also starts clean", () => {
    const env: NodeJS.ProcessEnv = {
      OPENKALS_HOME: "/repo/.dev/openkals-home",
      OPENKALS_DEV_MANAGED_HOME: "1",
    };
    dropInheritedAgentEnv({ env, isPackaged: true, cliPassthrough: false });
    expect(env).toEqual({});
  });

  test("keeps a home the user chose when no agent opened it", () => {
    const env: NodeJS.ProcessEnv = { OPENKALS_HOME: "/Users/k/other-home" };
    expect(dropInheritedAgentEnv({ env, isPackaged: true, cliPassthrough: false })).toEqual([]);
    expect(env.OPENKALS_HOME).toBe("/Users/k/other-home");
  });

  test("a development build keeps its dev home", () => {
    const env = agentEnv();
    expect(dropInheritedAgentEnv({ env, isPackaged: false, cliPassthrough: false })).toEqual([]);
    expect(env.OPENKALS_HOME).toBe("/repo/.dev/openkals-home");
  });

  test("the bundled CLI keeps the settings of the agent that called it", () => {
    const env = agentEnv();
    expect(dropInheritedAgentEnv({ env, isPackaged: true, cliPassthrough: true })).toEqual([]);
    expect(env.OPENKALS_LISTEN).toBe("127.0.0.1:6768");
  });
});
