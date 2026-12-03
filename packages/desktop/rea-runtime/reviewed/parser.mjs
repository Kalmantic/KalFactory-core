import assert from "node:assert/strict";
/** @typedef {{pid:number,state:'present',ppid:number,pgid:number,sid:number,startSeconds:string,startMicroseconds:string,pathHex:string}} Present */
/** @typedef {{pid:number,state:'absent'}} Absent */
/** @typedef {{pid:number,state:'error',error:'denied'|'changed'|'incomplete'|'other'}} ObservationError */
/** @typedef {Present|Absent|ObservationError} Row */
/** @param {unknown} value @returns {Record<string,unknown>} */
function object(value) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return /** @type {Record<string,unknown>} */ (value);
}
/** @param {Record<string,unknown>} value @param {string[]} keys */
function exact(value, keys) {
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort());
}
/** @param {unknown} value @param {number} [minimum] */
function integer(value, minimum = 1) {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= minimum &&
      value <= 2147483647,
  );
}
/** @param {unknown} value @returns {bigint} */
function uint64(value) {
  assert(typeof value === "string" && /^(0|[1-9][0-9]*)$/u.test(value) && value.length <= 20);
  const parsed = BigInt(value);
  assert(parsed <= 18446744073709551615n);
  return parsed;
}
/** Validates supplied output only; rows never establish ownership.
 * @param {string} text @param {number[]} pids @returns {Row[]} */
export function parseRows(text, pids) {
  assert(pids.length >= 1 && pids.length <= 2 && new Set(pids).size === pids.length);
  for (const pid of pids) integer(pid, 2);
  assert(Buffer.byteLength(text) <= 24576);
  const envelope = object(JSON.parse(text));
  assert.equal(text, JSON.stringify(envelope) + "\n");
  exact(envelope, ["schemaVersion", "results"]);
  assert.equal(envelope.schemaVersion, 2);
  assert(Array.isArray(envelope.results) && envelope.results.length === pids.length);
  return envelope.results.map((value, index) => {
    const row = object(value);
    assert.equal(row.pid, pids[index]);
    if (row.state === "absent") exact(row, ["pid", "state"]);
    else if (row.state === "error") {
      exact(row, ["pid", "state", "error"]);
      assert(
        typeof row.error === "string" &&
          ["denied", "changed", "incomplete", "other"].includes(row.error),
      );
    } else {
      assert.equal(row.state, "present");
      exact(row, [
        "pid",
        "state",
        "ppid",
        "pgid",
        "sid",
        "startSeconds",
        "startMicroseconds",
        "pathHex",
      ]);
      integer(row.ppid, 0);
      integer(row.pgid);
      integer(row.sid);
      uint64(row.startSeconds);
      assert(uint64(row.startMicroseconds) < 1000000n);
      assert(
        typeof row.pathHex === "string" &&
          row.pathHex.length >= 2 &&
          row.pathHex.length <= 8190 &&
          /^(?:[0-9a-f]{2})+$/u.test(row.pathHex),
      );
      const bytes = Buffer.from(row.pathHex, "hex");
      assert(bytes[0] === 47 && !bytes.includes(0));
    }
    return /** @type {Row} */ (/** @type {unknown} */ (row));
  });
}
/** @param {string} text @param {number[]} pids @returns {Present[]} */
export function requirePresent(text, pids) {
  const rows = parseRows(text, pids);
  assert(rows.every((row) => row.state === "present"));
  return /** @type {Present[]} */ (rows);
}
/** @param {string} text @param {number[]} pids */
export function requireAbsent(text, pids) {
  const rows = parseRows(text, pids);
  assert(rows.every((row) => row.state === "absent"));
}
/** Compare observed tuple without creating target ownership.
 * @param {Present} actual @param {Present} expected */
export function requireSameIdentity(actual, expected) {
  assert.deepEqual(actual, expected);
}
