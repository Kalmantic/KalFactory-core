import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { loadConfig } from "./config.js";

const roots: string[] = [];

async function createopenKalsHome(config: unknown): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "openkals-config-browser-tools-"));
  roots.push(root);
  const openkalsHome = path.join(root, ".openkals");
  await mkdir(openkalsHome, { recursive: true });
  await writeFile(path.join(openkalsHome, "config.json"), JSON.stringify(config, null, 2));
  return openkalsHome;
}

describe("daemon browser tools config", () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("defaults browser tools on when config is absent", async () => {
    const home = await createopenKalsHome({ version: 1 });

    expect(loadConfig(home, { env: {} }).browserToolsEnabled).toBe(true);
  });

  test("keeps an explicit browser tools flag from persisted daemon config", async () => {
    const home = await createopenKalsHome({
      version: 1,
      daemon: { browserTools: { enabled: true } },
    });

    expect(loadConfig(home, { env: {} }).browserToolsEnabled).toBe(true);
  });

  test("stays off when persisted config says so", async () => {
    const home = await createopenKalsHome({
      version: 1,
      daemon: { browserTools: { enabled: false } },
    });

    expect(loadConfig(home, { env: {} }).browserToolsEnabled).toBe(false);
  });
});
