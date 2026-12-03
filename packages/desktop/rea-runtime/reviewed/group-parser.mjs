import assert from "node:assert/strict";
/** @param {number} pid */ function requirePid(pid) {
  assert(Number.isSafeInteger(pid) && pid > 1 && pid <= 2147483647);
}
/** Closed supplied evidence only. No row establishes original ownership or signal authority.
 * @param {string} text @param {'exact'|'empty'} mode @param {number} groupPid @param {number[]} [expected] */
export function parseGroupObservation(text, mode, groupPid, expected = []) {
  requirePid(groupPid);
  assert(mode === "exact" || mode === "empty");
  if (mode === "exact") {
    assert(
      expected.length >= 1 && expected.length <= 2 && new Set(expected).size === expected.length,
    );
    expected.forEach(requirePid);
    assert.equal(expected[0], groupPid);
  } else assert.equal(expected.length, 0);
  assert(Buffer.byteLength(text) <= 1024);
  const value = JSON.parse(text);
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  assert.equal(text, JSON.stringify(value) + "\n");
  assert.equal(value.schemaVersion, 2);
  assert.equal(value.mode, mode);
  assert.equal(value.groupPid, groupPid);
  if (value.state === "error") {
    assert.deepEqual(Object.keys(value).sort(), [
      "error",
      "groupPid",
      "mode",
      "schemaVersion",
      "state",
    ]);
    assert(
      ["denied", "capacity", "unexpected_members", "incomplete", "other"].includes(value.error),
    );
  } else if (value.state === "empty") {
    assert.equal(mode, "empty");
    assert.deepEqual(Object.keys(value).sort(), ["groupPid", "mode", "schemaVersion", "state"]);
  } else {
    assert.equal(mode, "exact");
    assert.equal(value.state, "exact");
    assert.deepEqual(Object.keys(value).sort(), [
      "groupPid",
      "members",
      "mode",
      "schemaVersion",
      "state",
    ]);
    assert.deepEqual(
      value.members,
      [...expected].sort((a, b) => a - b),
    );
  }
  return value;
}
/** Present exact membership only; empty can never grant signal admission.
 * @param {string} text @param {number[]} expected */
export function requireExactGroup(text, expected) {
  const value = parseGroupObservation(text, "exact", expected[0], expected);
  assert.equal(value.state, "exact");
  return Object.freeze({ groupPid: value.groupPid, members: Object.freeze([...value.members]) });
}
/** Observation only. Caller must already retain captured original group and closed handles.
 * @param {string} text @param {number} groupPid */
export function requireEmptyGroup(text, groupPid) {
  const value = parseGroupObservation(text, "empty", groupPid);
  assert.equal(value.state, "empty");
  return Object.freeze({ groupPid, state: "empty" });
}
