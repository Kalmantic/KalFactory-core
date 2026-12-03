import assert from "node:assert/strict";
export const RECEIPT_CAP = 32768;
export const CONTROL_LIMITS = Object.freeze({ identityFacts: 29, originals: 30, groupFacts: 10 });
/** @typedef {{schemaVersion:2,mode:'exact'|'empty',groupPid:number,state:'exact'|'empty'|'error',members?:number[],error?:string}} GroupView */
/** Supplied observation ports only. Original lifecycle/ownership is caller-owned.
 * @param {{baseline:import('./parser.mjs').Present[],now:()=>number,end:number,live:()=>boolean,aborted:()=>boolean,identity:()=>Promise<import('./parser.mjs').Present[]>,group:()=>Promise<GroupView>,expectation:'exact'|'refusal'}} ports */
export async function captureGroupFrame(ports) {
  function fence() {
    assert(!ports.aborted() && ports.now() < ports.end && ports.live());
  }
  fence();
  const before = await ports.identity();
  fence();
  assert.deepEqual(before, ports.baseline);
  const group = await ports.group();
  fence();
  assert.equal(group.groupPid, ports.baseline[0].pid);
  if (ports.expectation === "exact") {
    assert.equal(group.mode, "exact");
    assert.equal(group.state, "exact");
    assert.deepEqual(
      group.members,
      ports.baseline.map((row) => row.pid).sort((a, b) => a - b),
    );
  } else {
    assert.equal(group.state, "error");
    assert.equal(group.error, "unexpected_members");
    assert(!Object.hasOwn(group, "members"));
  }
  const after = await ports.identity();
  fence();
  assert.deepEqual(after, ports.baseline);
  return { before, group, after };
}
/** Terminal-ledger only, never signal authority. @param {{closed:boolean,code:number|null,signal:string|null,failed:boolean,captured:boolean}[]} originals @param {{pid:number,absent:boolean}[][]} frames @param {number[]} pids */
export function requireClosedKnownGroup(originals, frames, pids) {
  assert.equal(originals.length, 2);
  assert(
    originals.every(
      (r) => r.closed && r.captured && !r.failed && r.code === 0 && r.signal === null,
    ),
  );
  assert.equal(frames.length, 2);
  for (const frame of frames)
    assert.deepEqual(
      frame,
      [...pids].map((pid) => ({ pid, absent: true })),
    );
}
/** Maxima apply to partial failed receipts without inventing missing facts.
 * @param {number} identities @param {number} originals @param {number} groups */
export function requireBudgets(identities, originals, groups) {
  assert(
    identities <= CONTROL_LIMITS.identityFacts &&
      originals <= CONTROL_LIMITS.originals &&
      groups <= CONTROL_LIMITS.groupFacts,
  );
}
/** @param {unknown} receipt @returns {string} */
export function encodeReceipt(receipt) {
  const text = JSON.stringify(receipt) + "\n";
  assert(Buffer.byteLength(text) <= RECEIPT_CAP);
  return text;
}
