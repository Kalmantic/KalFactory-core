import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { claimMedicLock } from "./lock.js";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "medic-lock-"));
  file = path.join(dir, "medic.lock");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("the first Medic on a home holds the lock", async () => {
  const claim = await claimMedicLock(file, 101, () => true);
  expect(claim.ok).toBe(true);
  expect((await readFile(file, "utf8")).trim()).toBe("101");
});

test("a second Medic on the same home leaves while the first is alive", async () => {
  await claimMedicLock(file, 101, () => true);
  const second = await claimMedicLock(file, 202, (pid) => pid === 101);
  expect(second).toEqual({ ok: false, holder: 101 });
  expect((await readFile(file, "utf8")).trim()).toBe("101");
});

test("a lock left by a Medic that died is taken over", async () => {
  await writeFile(file, "101\n");
  const claim = await claimMedicLock(file, 202, () => false);
  expect(claim.ok).toBe(true);
  expect((await readFile(file, "utf8")).trim()).toBe("202");
});

test("releasing frees the home for the next Medic", async () => {
  const first = await claimMedicLock(file, 101, () => true);
  if (!first.ok) throw new Error("first claim failed");
  await first.release();
  const next = await claimMedicLock(file, 202, () => true);
  expect(next.ok).toBe(true);
});

test("a release does not remove a lock another Medic took over", async () => {
  const first = await claimMedicLock(file, 101, () => true);
  if (!first.ok) throw new Error("first claim failed");
  await claimMedicLock(file, 202, () => false);
  await first.release();
  expect((await readFile(file, "utf8")).trim()).toBe("202");
});
