import assert from "node:assert/strict";
/** @typedef {import('./parser.mjs').Present} Present */
/** @typedef {import('./native-boundary.mjs').Owner} Owner */
/** @typedef {import('./parity.mjs').GroupView} GroupView */
/** @typedef {'refused'|'deadline'|'cancelled'|'already-spent'|'phase'|'signal-failed'|'busy'} Reason */
/** @typedef {{baseline:Present,termSpent:boolean,termReturned:boolean,killSpent:boolean,failed:boolean,busy:boolean,termEnd:number|null,brackets:{before:Present,group:GroupView,after:Present}[],operations:{signal:'SIGTERM'|'SIGKILL',result:'attempted'|'returned'|'failed'}[]}} State */
/** Private trusted composition. No public number/PGID input; rows never create leases.
 * @param {{resolveCleanup:(lease:object)=>Owner|undefined,baseline:(lease:object)=>Present|undefined,observeIdentity:(lease:object)=>Promise<Present>,observeExactGroup:(lease:object)=>Promise<GroupView>,now:()=>number,jobEnd:number,cleanupAborted:()=>boolean,signal:(negativeCapturedPgid:number,signal:'SIGTERM'|'SIGKILL')=>void}} ports */
export function createSemanticSignalCapability(ports) {
  /** @type {WeakMap<object,State>} */ const states = new WeakMap();
  /** @type {State[]} */ const ledger = [];
  /** @param {Reason} code */ const failure = (code) => ({ sent: false, reason: code });
  /** @param {object} lease @param {State} state @param {number} phaseEnd */ function fence(
    lease,
    state,
    phaseEnd,
  ) {
    assert(!ports.cleanupAborted());
    assert(
      Number.isSafeInteger(phaseEnd) &&
        phaseEnd <= ports.jobEnd &&
        ports.now() < phaseEnd &&
        ports.now() < ports.jobEnd,
    );
    const original = ports.resolveCleanup(lease);
    assert(
      original &&
        original.role === "semantic-worker" &&
        original.captured &&
        original.live &&
        !original.failed &&
        !original.exited &&
        !original.closed,
    );
    assert(
      original.pid === state.baseline.pid &&
        original.groupPid === state.baseline.pid &&
        state.baseline.pgid === original.pid &&
        state.baseline.sid === original.pid &&
        state.baseline.pathHex === Buffer.from(original.command).toString("hex"),
    );
    assert.deepEqual(ports.baseline(lease), state.baseline);
  }
  /** @param {object} lease @param {'SIGTERM'|'SIGKILL'} signal @param {number} phaseEnd */ async function send(
    lease,
    signal,
    phaseEnd,
  ) {
    let state = states.get(lease);
    if (!state) {
      let baseline;
      try {
        baseline = ports.baseline(lease);
      } catch {
        return failure("refused");
      }
      if (!baseline) return failure("refused");
      state = {
        baseline: structuredClone(baseline),
        termSpent: false,
        termReturned: false,
        killSpent: false,
        failed: false,
        busy: false,
        termEnd: null,
        brackets: [],
        operations: [],
      };
      states.set(lease, state);
      ledger.push(state);
    }
    if (state.busy) return failure("busy");
    if (state.failed) return failure("refused");
    if ((signal === "SIGTERM" && state.termSpent) || (signal === "SIGKILL" && state.killSpent))
      return failure("already-spent");
    if (
      signal === "SIGKILL" &&
      (!state.termReturned || state.termEnd === null || ports.now() < state.termEnd)
    )
      return failure("phase");
    state.busy = true;
    try {
      fence(lease, state, phaseEnd);
      const before = await ports.observeIdentity(lease);
      fence(lease, state, phaseEnd);
      assert.deepEqual(before, state.baseline);
      const group = await ports.observeExactGroup(lease);
      fence(lease, state, phaseEnd);
      assert(
        group.mode === "exact" && group.state === "exact" && group.groupPid === state.baseline.pid,
      );
      assert.deepEqual(group.members, [state.baseline.pid]);
      const after = await ports.observeIdentity(lease);
      fence(lease, state, phaseEnd);
      assert.deepEqual(after, state.baseline);
      state.brackets.push({ before, group, after });
      assert(state.brackets.length <= 2);
      const operation = {
        signal,
        result: /** @type {'attempted'|'returned'|'failed'} */ ("attempted"),
      };
      state.operations.push(operation);
      // Final fence -> immutable permit spend -> only private negative-captured-PGID port.
      fence(lease, state, phaseEnd);
      if (signal === "SIGTERM") {
        assert(!state.termSpent);
        state.termSpent = true;
        state.termEnd = phaseEnd;
      } else {
        assert(
          !state.killSpent &&
            state.termReturned &&
            state.termEnd !== null &&
            ports.now() >= state.termEnd,
        );
        state.killSpent = true;
      }
      try {
        ports.signal(-state.baseline.pgid, signal);
        operation.result = "returned";
        if (signal === "SIGTERM") state.termReturned = true;
        return { sent: true, reason: null };
      } catch {
        operation.result = "failed";
        state.failed = true;
        return failure("signal-failed");
      }
    } catch {
      state.failed = true;
      return failure(
        ports.cleanupAborted()
          ? "cancelled"
          : ports.now() >= phaseEnd || ports.now() >= ports.jobEnd
            ? "deadline"
            : "refused",
      );
    } finally {
      state.busy = false;
    }
  }
  return Object.freeze({
    enabled: /** @type {const} */ (true),
    term: (/** @type {object} */ lease, /** @type {number} */ end) => send(lease, "SIGTERM", end),
    kill: (/** @type {object} */ lease, /** @type {number} */ end) => send(lease, "SIGKILL", end),
    facts: () =>
      ledger.map((s) => ({
        baseline: structuredClone(s.baseline),
        termSpent: s.termSpent,
        termReturned: s.termReturned,
        killSpent: s.killSpent,
        failed: s.failed,
        termEnd: s.termEnd,
        brackets: structuredClone(s.brackets),
        operations: structuredClone(s.operations),
      })),
  });
}
