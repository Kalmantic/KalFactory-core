import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const reviewedPins = {
  "binding.mjs": "93bd61acdfe129e0e29621f53ab39b94d42b6500cdcfb7712f1150f4c71f4e6f",
  "cf-metadata.mjs": "46b6bfcaa8493bf179c93de6f22a5c367474556a2b5c79d7272f6c6e27f3d87e",
  "group-parser.mjs": "76d45eb7da6373487d9d98faf6a5e015ce8a9a808b8d73ca7dba474ae0cce8ed",
  "lifecycle.mjs": "e1223baabfcee4ac48a34af3b4fbfabbb951136d771029abff594da5dec5d194",
  "native-boundary.mjs": "eac714c35c00259c09ce1fc8ae85adb9be9ea94124b6b1848eaeb7eab10e3019",
  "owned-launch.mjs": "b0f4b1090690a4bdd1f92d67f8eea19f02be65f37d0a5332112a4386e0353cc8",
  "parity.mjs": "8b58a885a9ea7452a9837d9497ceb08310aeebfca19b72e85b48b72e95c3765f",
  "parser.mjs": "185882ea72c5b34f02d4664cca789f375584e4cf8a9547c923618621bbdfa638",
  "semantic-signal-cap.mjs": "f1cd5fdba0283b0f88ce6f004f08d50cfef0a12bcc7cc52eddc1352443056a4d",
  "worker-authority.mjs": "de4fdf68e9904150bf6f143bdb4c641ad71674f396202e9c72cfcce234684766",
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("reviewed originals and maintained authority match current pins without publishing development metadata", async () => {
  const inventory = JSON.parse(
    await readFile(new URL("./source-inventory.json", import.meta.url), "utf8"),
  );
  assert.equal(inventory.schemaVersion, 1);
  assert.equal(inventory.kind, "openkals-rea-runner-source");
  assert.equal(inventory.published.length, 17);
  assert.deepEqual(inventory.reviewedCopies.maintenance, [
    {
      path: "worker-authority.mjs",
      originalSha256: "b5e0974cf25b401c3215dfd8f9c731548071c427098c60f3c925df8d7810b991",
      review: "sequential-live-prepare-20261019",
      reason:
        "Revalidate the same sole live worker between sources without granting another launch, budget or deadline; refuse ended streams and asynchronous lifecycle changes.",
    },
  ]);
  assert.deepEqual(
    inventory.reviewedCopies.files,
    Object.entries(reviewedPins).map(([path, sha256]) => ({ path, sha256 })),
  );
  assert.deepEqual(
    inventory.published.map((r) => r.path),
    [
      "context.mjs",
      "controller.mjs",
      "entry.mjs",
      "package.json",
      "profile.mjs",
      "protocol.mjs",
      "runtime-binding.mjs",
      ...Object.keys(reviewedPins).map((name) => `reviewed/${name}`),
    ].sort(),
  );
  for (const row of inventory.published) {
    const bytes = await readFile(new URL(row.path, import.meta.url));
    assert.equal(bytes.length, row.bytes);
    assert.equal(digest(bytes), row.sha256);
  }
  assert.equal(digest(JSON.stringify(inventory.published)), inventory.runtimeTreeSha256);
  for (const [name, sha256] of Object.entries(reviewedPins)) {
    assert.equal(digest(await readFile(new URL(`./reviewed/${name}`, import.meta.url))), sha256);
  }
});
