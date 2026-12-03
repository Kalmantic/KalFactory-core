import assert from "node:assert/strict";
import test from "node:test";
import { admitEnvironment } from "./entry.mjs";

test("entry removes validated OS metadata before vendor forwards worker environment", () => {
  const expected = { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" };
  for (const metadata of [undefined, "0x1F5:0x0:0x0"]) {
    const actual = { ...expected };
    if (metadata !== undefined) actual.__CF_USER_TEXT_ENCODING = metadata;
    admitEnvironment(actual, expected);
    // The real vendor adds this one value before the authority's exact comparison.
    assert.deepEqual(
      { ...actual, UV_THREADPOOL_SIZE: "1" },
      { ...expected, UV_THREADPOOL_SIZE: "1" },
    );
  }
});

test("entry refuses malformed metadata and unknown or changed environment before mutation", () => {
  const expected = { PATH: "/usr/bin:/bin" };
  for (const actual of [
    { ...expected, __CF_USER_TEXT_ENCODING: "invalid" },
    { ...expected, UNKNOWN: "1", __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0" },
    { PATH: "/unexpected" },
  ]) {
    const before = { ...actual };
    assert.throws(() => admitEnvironment(actual, expected));
    assert.deepEqual(actual, before);
  }
});

test("actual entry proof clock remains admitted after owner EOF without losing owner state", async () => {
  const { PassThrough } = await import("node:stream");
  const { once } = await import("node:events");
  const { runEntry, observeOwnerChannel, monotonicNow } = await import("./entry.mjs");
  const input = new PassThrough();
  const ended = once(input, "end");
  input.resume();
  input.end();
  await ended;
  const owner = observeOwnerChannel(input);
  assert.equal(owner.cancelled(), true);
  owner.release();
  const prior = Object.getOwnPropertyDescriptor(process, "stdin");
  const stop = new Error("stop-before-context-io");
  let observed = false;
  try {
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    await assert.rejects(
      runEntry(["/not-read", String(monotonicNow() + 90000)], (ports) => {
        observed = true;
        assert.equal(ports.cancelled(), false);
        throw stop;
      }),
      (error) => error === stop,
    );
    assert.equal(observed, true);
    assert.equal(input.readableEnded, true);
  } finally {
    Object.defineProperty(process, "stdin", prior);
  }
});
