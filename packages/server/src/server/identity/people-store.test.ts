import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PEOPLE_FILE_NAME, PeopleStore } from "./people-store.js";

describe("PeopleStore", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "people-store-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("a fresh home has no owner and nobody blocked", async () => {
    const store = new PeopleStore({ openkalsHome: home });
    await store.load();
    expect(store.getOwner()).toBeNull();
    expect(store.listBlocked()).toEqual([]);
  });

  test("the owner and the block list survive a restart", async () => {
    const store = new PeopleStore({ openkalsHome: home });
    await store.load();
    expect(await store.setOwner({ uid: "uid-owner", email: "owner@example.com" })).toBe(true);
    expect(await store.setOwner({ uid: "uid-owner", email: "owner@example.com" })).toBe(false);
    const blocked = await store.block({ clientId: "cid-1", uid: "uid-x", email: "x@example.com" });

    const reloaded = new PeopleStore({ openkalsHome: home });
    await reloaded.load();
    expect(reloaded.getOwner()).toMatchObject({ uid: "uid-owner", email: "owner@example.com" });
    expect(reloaded.isBlocked({ clientId: "cid-1" })).toBe(true);
    expect(reloaded.isBlocked({ uid: "uid-x" })).toBe(true);
    expect(reloaded.isBlocked({ clientId: "cid-2", uid: "uid-y" })).toBe(false);

    expect(await reloaded.unblock(blocked.id)).toBe(true);
    expect(await reloaded.unblock(blocked.id)).toBe(false);
    expect(reloaded.isBlocked({ clientId: "cid-1" })).toBe(false);
  });

  test("signing out clears the owner", async () => {
    const store = new PeopleStore({ openkalsHome: home });
    await store.load();
    await store.setOwner({ uid: "uid-owner", email: null });
    await store.setOwner(null);
    const reloaded = new PeopleStore({ openkalsHome: home });
    await reloaded.load();
    expect(reloaded.getOwner()).toBeNull();
  });

  test("a damaged authority file is retained and never opens an unowned daemon", async () => {
    await writeFile(path.join(home, PEOPLE_FILE_NAME), "{not json");
    const store = new PeopleStore({ openkalsHome: home, now: () => new Date(1000) });
    await expect(store.load()).rejects.toMatchObject({ code: "people_store_corrupt" });
    expect(await readFile(path.join(home, PEOPLE_FILE_NAME), "utf8")).toBe("{not json");
  });
});
