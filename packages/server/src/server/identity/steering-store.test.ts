import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PeopleStore, PEOPLE_FILE_NAME } from "./people-store.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "steering-store-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("legacy owner records default to Ask me and saved steering survives restart", async () => {
  await writeFile(
    path.join(home, PEOPLE_FILE_NAME),
    JSON.stringify({
      version: 1,
      owner: { uid: "owner", email: "owner@example.test", setAt: "2026-11-18" },
      blocked: [],
    }),
  );
  const store = new PeopleStore({ openkalsHome: home });
  await store.load();
  const initial = store.getSteeringPolicy();
  expect(initial).toMatchObject({ allow: [], others: "ask", deniedUids: [] });
  const saved = await store.setSteeringPolicy({
    expectedRevision: initial.revision,
    allow: ["Bob@Example.test", "bob@example.test"],
    others: "block",
  });
  expect(saved.allow).toEqual(["bob@example.test"]);
  const cold = new PeopleStore({ openkalsHome: home });
  await cold.load();
  expect(cold.getSteeringPolicy()).toEqual(saved);
  expect(cold.getOwner()?.uid).toBe("owner");
});

test("concurrent policy edits reject a stale revision rather than overwrite an owner edit", async () => {
  const store = new PeopleStore({ openkalsHome: home });
  const expectedRevision = store.getSteeringPolicy().revision;
  const first = store.setSteeringPolicy({
    expectedRevision,
    allow: ["first@example.test"],
    others: "ask",
  });
  const stale = store.setSteeringPolicy({
    expectedRevision,
    allow: ["second@example.test"],
    others: "block",
  });
  await expect(first).resolves.toMatchObject({ allow: ["first@example.test"] });
  await expect(stale).rejects.toMatchObject({ code: "conflict" });
  expect(store.getSteeringPolicy()).toMatchObject({ allow: ["first@example.test"], others: "ask" });
});

test("a failed durable grant never becomes an in-memory permission and can be retried", async () => {
  const store = new PeopleStore({ openkalsHome: home });
  await store.setOwner({ uid: "owner", email: null });
  const initial = store.getSteeringPolicy();
  await rm(path.join(home, PEOPLE_FILE_NAME));
  await mkdir(path.join(home, PEOPLE_FILE_NAME));
  await expect(
    store.setSteeringPolicy({
      expectedRevision: initial.revision,
      allow: ["bob@example.test"],
      others: "ask",
    }),
  ).rejects.toThrow();
  expect(store.getSteeringPolicy()).toEqual(initial);
  await rm(path.join(home, PEOPLE_FILE_NAME), { recursive: true });
  await store.setSteeringPolicy({
    expectedRevision: initial.revision,
    allow: ["bob@example.test"],
    others: "ask",
  });
  expect(
    JSON.parse(await readFile(path.join(home, PEOPLE_FILE_NAME), "utf8")).steering.allow,
  ).toEqual(["bob@example.test"]);
});

test("account decisions persist and allowing an account clears its earlier steering denial", async () => {
  const store = new PeopleStore({ openkalsHome: home });
  await store.blockSteeringAccount({ uid: "bob", email: null, expectedOwnerUid: null });
  expect(store.getSteeringPolicy().deniedUids).toEqual(["bob"]);
  await store.allowSteeringAccount({
    uid: "bob",
    email: "BOB@example.test",
    expectedOwnerUid: null,
  });
  expect(store.getSteeringPolicy()).toMatchObject({ deniedUids: [], allow: ["bob@example.test"] });
});

test("damaged authority data stays present and fails closed on every load", async () => {
  const file = path.join(home, PEOPLE_FILE_NAME);
  await writeFile(file, "{not json");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(new PeopleStore({ openkalsHome: home }).load()).rejects.toMatchObject({
      code: "people_store_corrupt",
    });
    expect(await readFile(file, "utf8")).toBe("{not json");
  }
});
