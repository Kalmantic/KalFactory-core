import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseManifest } from "../../rea-runtime/protocol.mjs";
import { fixture, hash } from "../../rea-runtime/test-fixture.mjs";
import { inspectPackagedReaInventory, type InventoryPorts } from "./rea-runtime.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

async function inventoryFixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rea-inventory-pool-test-")));
  roots.push(root);
  const { manifest: rawManifest, files } = fixture();
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  const manifest = parseManifest(Buffer.from(JSON.stringify(rawManifest)));
  const fileSystem = {
    readdir: async (directory: string) => (await readdir(directory)).sort(),
    lstat,
  };
  return { root, manifest, fileSystem };
}

it("hashes multiple inventory files concurrently but admits no more than four", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const release = gate();
  let admitted = 0;
  let active = 0;
  let peak = 0;
  const ports: InventoryPorts = {
    ...fileSystem,
    hashStable: async (file) => {
      admitted++;
      active++;
      peak = Math.max(peak, active);
      try {
        if (admitted === 4) release.open();
        await release.wait;
        return hash(await readFile(file));
      } finally {
        active--;
      }
    },
  };
  const watchdog = setTimeout(release.open, 2_000);
  try {
    const observed = await inspectPackagedReaInventory(root, manifest, ports);
    expect(observed).toEqual(manifest.inventory);
    expect(admitted).toBe(manifest.inventory.length);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(active).toBe(0);
  } finally {
    clearTimeout(watchdog);
    release.open();
  }
});

it("keeps a held admitted hash owned after another hash fails", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const secondStarted = gate();
  const firstFailed = gate();
  const releaseHeld = gate();
  let admitted = 0;
  let active = 0;
  let settled = false;
  let admittedAfterFailure = 0;
  const ports: InventoryPorts = {
    ...fileSystem,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      active++;
      try {
        if (ordinal === 1) {
          await secondStarted.wait;
          firstFailed.open();
          throw new Error("controlled-hash-failure");
        }
        if (ordinal === 2) {
          secondStarted.open();
          await releaseHeld.wait;
        }
        return hash(await readFile(file));
      } finally {
        active--;
      }
    },
  };
  const scan = inspectPackagedReaInventory(root, manifest, ports);
  void scan.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );
  const watchdog = setTimeout(secondStarted.open, 2_000);
  try {
    await firstFailed.wait;
    const premature = await Promise.race([
      scan.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(admitted).toBeGreaterThan(1);
    expect(active).toBeGreaterThan(0);
    expect(premature).toBe(false);
    expect(settled).toBe(false);
    admittedAfterFailure = admitted;
  } finally {
    clearTimeout(watchdog);
    secondStarted.open();
    releaseHeld.open();
    await scan.catch(() => {});
  }
  await expect(scan).rejects.toThrow("controlled-hash-failure");
  expect(active).toBe(0);
  expect(admitted).toBe(admittedAfterFailure);
});

it("returns walk-order rows after hashes finish out of order", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const secondFinished = gate();
  const completed: string[] = [];
  let admitted = 0;
  const ports: InventoryPorts = {
    ...fileSystem,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      if (ordinal === 1) await secondFinished.wait;
      const digest = hash(await readFile(file));
      completed.push(path.relative(root, file).split(path.sep).join("/"));
      if (ordinal === 2) secondFinished.open();
      return digest;
    },
  };
  // The watchdog only keeps a deadlock from hanging the run. At 2 seconds it fired under a full
  // parallel suite before the second hash finished, released the first one early, and the order
  // this test checks came out wrong.
  const watchdog = setTimeout(secondFinished.open, 20_000);
  try {
    const observed = await inspectPackagedReaInventory(root, manifest, ports);
    expect(completed[0]).toBe(manifest.inventory[1]?.path);
    expect(observed).toEqual(manifest.inventory);
  } finally {
    clearTimeout(watchdog);
    secondFinished.open();
  }
}, 30_000);

it("drains an admitted hash before reporting a later traversal failure", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const traversalFailed = gate();
  const releaseHeld = gate();
  let admitted = 0;
  let active = 0;
  const ports: InventoryPorts = {
    readdir: async (directory) => {
      if (path.basename(directory) === "native") {
        traversalFailed.open();
        throw new Error("controlled-traversal-failure");
      }
      return fileSystem.readdir(directory);
    },
    lstat: fileSystem.lstat,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      active++;
      try {
        if (ordinal === 1) await releaseHeld.wait;
        return hash(await readFile(file));
      } finally {
        active--;
      }
    },
  };
  const scan = inspectPackagedReaInventory(root, manifest, ports);
  const watchdog = setTimeout(releaseHeld.open, 2_000);
  try {
    await traversalFailed.wait;
    const premature = await Promise.race([
      scan.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(active).toBe(1);
    expect(premature).toBe(false);
  } finally {
    clearTimeout(watchdog);
    releaseHeld.open();
    await scan.catch(() => {});
  }
  await expect(scan).rejects.toThrow("controlled-traversal-failure");
  expect(active).toBe(0);
});

it("drains an admitted hash before reporting a missing inventory row", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const reachedLastDirectory = gate();
  const releaseHeld = gate();
  let admitted = 0;
  let active = 0;
  const ports: InventoryPorts = {
    readdir: async (directory) => {
      const names = await fileSystem.readdir(directory);
      if (path.basename(directory) === "runner-v1") {
        reachedLastDirectory.open();
        return names.filter((name) => name !== "entry.mjs");
      }
      return names;
    },
    lstat: fileSystem.lstat,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      active++;
      try {
        if (ordinal === 1) await releaseHeld.wait;
        return hash(await readFile(file));
      } finally {
        active--;
      }
    },
  };
  const scan = inspectPackagedReaInventory(root, manifest, ports);
  const watchdog = setTimeout(releaseHeld.open, 2_000);
  try {
    await reachedLastDirectory.wait;
    const premature = await Promise.race([
      scan.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(active).toBe(1);
    expect(premature).toBe(false);
  } finally {
    clearTimeout(watchdog);
    releaseHeld.open();
    await scan.catch(() => {});
  }
  await expect(scan).rejects.toThrow("missing");
  expect(active).toBe(0);
});

it("open file handles held before close occupy all four hash slots", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const fourAtClose = gate();
  const releaseClose = gate();
  const heldFiles: Awaited<ReturnType<typeof openFile>>[] = [];
  let admitted = 0;
  let active = 0;
  let peak = 0;
  const ports: InventoryPorts = {
    ...fileSystem,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      active++;
      peak = Math.max(peak, active);
      const fd = await openFile(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        return hash(await fd.readFile());
      } finally {
        if (ordinal <= 4) {
          heldFiles.push(fd);
          if (heldFiles.length === 4) fourAtClose.open();
          await releaseClose.wait;
        }
        await fd.close();
        active--;
      }
    },
  };
  const scan = inspectPackagedReaInventory(root, manifest, ports);
  const watchdog = setTimeout(() => {
    fourAtClose.open();
    releaseClose.open();
  }, 2_000);
  try {
    await fourAtClose.wait;
    for (const fd of heldFiles) expect((await fd.stat()).isFile()).toBe(true);
    const premature = await Promise.race([
      scan.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(heldFiles).toHaveLength(4);
    expect(admitted).toBe(4);
    expect(active).toBe(4);
    expect(premature).toBe(false);
  } finally {
    clearTimeout(watchdog);
    releaseClose.open();
    await scan.catch(() => {});
  }
  await expect(scan).resolves.toEqual(manifest.inventory);
  expect(admitted).toBe(manifest.inventory.length);
  expect(peak).toBe(4);
  expect(active).toBe(0);
});

it("open file handles finish closing before a hash failure returns", async () => {
  const { root, manifest, fileSystem } = await inventoryFixture();
  const secondAtClose = gate();
  const firstFailed = gate();
  const releaseClose = gate();
  let admitted = 0;
  let active = 0;
  let heldFile: Awaited<ReturnType<typeof openFile>> | undefined;
  const ports: InventoryPorts = {
    ...fileSystem,
    hashStable: async (file) => {
      const ordinal = ++admitted;
      active++;
      const fd = await openFile(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const digest = hash(await fd.readFile());
        if (ordinal === 1) {
          await secondAtClose.wait;
          firstFailed.open();
          throw new Error("controlled-open-fd-hash-failure");
        }
        return digest;
      } finally {
        if (ordinal === 2) {
          heldFile = fd;
          secondAtClose.open();
          await releaseClose.wait;
        }
        await fd.close();
        active--;
      }
    },
  };
  const scan = inspectPackagedReaInventory(root, manifest, ports);
  const watchdog = setTimeout(() => {
    secondAtClose.open();
    releaseClose.open();
  }, 2_000);
  try {
    await firstFailed.wait;
    if (!heldFile) throw new Error("second-file-handle-missing");
    expect((await heldFile.stat()).isFile()).toBe(true);
    const premature = await Promise.race([
      scan.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(active).toBeGreaterThan(0);
    expect(premature).toBe(false);
  } finally {
    clearTimeout(watchdog);
    secondAtClose.open();
    releaseClose.open();
    await scan.catch(() => {});
  }
  await expect(scan).rejects.toThrow("controlled-open-fd-hash-failure");
  expect(active).toBe(0);
});
