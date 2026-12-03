import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { contextData } from "./context.mjs";
import { parseReceipt } from "./protocol.mjs";
import { createWorkerAuthority } from "./reviewed/worker-authority.mjs";
import { createNativeBoundary } from "./reviewed/native-boundary.mjs";
import { createSemanticSignalCapability } from "./reviewed/semantic-signal-cap.mjs";
import {
  record,
  encodeBoundedJson,
  validateBoundEvidence,
  runRetainedAnalysis,
} from "./reviewed/binding.mjs";
/** @typedef {ReturnType<typeof createWorkerAuthority>} Authority */
/** @typedef {{operation:'identity'|'exact-group'|'empty-group',status:'present'|'absent'|'exact'|'empty'|'refused'}} NativeFact */
/** @typedef {{now:()=>number,wait:<T>(promise:Promise<T>,end:number)=>Promise<T>,sleep:(ms:number,end:number)=>Promise<void>,uid:number,pid:number,spawn:(spec:import('./reviewed/worker-authority.mjs').WorkerSpec)=>import('./reviewed/worker-authority.mjs').Child,spawnNative:(spec:import('./reviewed/native-boundary.mjs').SpawnSpec)=>import('./reviewed/worker-authority.mjs').Child,signal:(group:number,signal:'SIGTERM'|'SIGKILL')=>void,importModule:(url:string)=>Promise<unknown>,onCancel:(callback:()=>void)=>()=>void,authorityFactory?:typeof createWorkerAuthority}} ControllerPorts */
const hash = (/** @type {string} */ value) => createHash("sha256").update(value).digest("hex");
/** No new process ownership system: project only the existing original ledgers.
 * Unreturned native attempts are conservatively ambiguous because their closed
 * receipt does not expose the admission-vs-spawn failure stage.
 * @param {ReturnType<Authority['receipt']>|undefined} worker
 * @param {ReturnType<ReturnType<typeof createNativeBoundary>['receipt']>[]} lanes
 */
export function originalCounts(worker, lanes) {
  const attempts = [...(worker?.workerAttempts ?? []), ...lanes.flatMap((lane) => lane.attempts)];
  const returned = attempts.filter((a) => a.originalReturned).length;
  const knownReject = Math.min(
    (worker?.workerFailures ?? []).filter((f) => f.stage === "admission").length,
    (worker?.workerAttempts ?? []).filter((a) => !a.originalReturned).length,
  );
  const runs = (worker?.runs ?? []).filter(
      (r) => r.captured || r.pid !== null || r.closed || r.exited,
    ),
    resources = lanes.flatMap((lane) => lane.resources);
  const registered = runs.length + resources.length;
  return {
    attempts: attempts.length,
    returned,
    rejectedBeforeSpawn: knownReject,
    ambiguous: attempts.length - returned - knownReject,
    registered,
    closed: runs.filter((r) => r.closed).length + resources.filter((r) => r.closed).length,
    drained:
      runs.filter((r) => r.stdoutEnded && r.stderrEnded && !r.streamFailed).length +
      resources.filter((r) => r.stdoutEnded && r.stderrEnded).length,
    failed:
      Number(
        (worker?.workerFailures ?? []).some(
          (f) => f.stage !== "original-close" && f.stage !== "admission",
        ),
      ) + resources.filter((r) => r.failed).length,
  };
}
/** @param {'exactGroup'|'emptyGroup'} value */ function groupOperation(value) {
  return value === "exactGroup" ? "exact-group" : "empty-group";
}
/** @param {ReturnType<typeof contextData>} context @param {ControllerPorts} ports @param {ReturnType<typeof createNativeBoundary>[]} lanes @param {NativeFact[]} facts */
function authorityFor(context, ports, lanes, facts) {
  const resources = context.manifest.inventory,
    worker = resources.find((r) => `${context.reaRoot}/${r.path}` === context.worker);
  assert(worker, "worker-binding");
  return (ports.authorityFactory ?? createWorkerAuthority)({
    helper: { path: context.helper, sha256: context.manifest.helper.sha256 },
    workerModule: { path: context.worker, sha256: worker.sha256 },
    nativeResources: [context.native.identity, context.native.group],
    wrapperEnv: context.environment,
    privateTmpRoot: `${context.jobRoot}/tmp`,
    uid: ports.uid,
    parentPid: ports.pid,
    jobEnd: context.descriptor.endMonotonicMs,
    workEnd: context.descriptor.workEndMonotonicMs,
    phaseWindows: { eofMs: 1000, termMs: 2000, killMs: 2000 },
    now: () => ports.now(),
    wait: (promise, end) => ports.wait(promise, end),
    sleep: (ms, end) => ports.sleep(ms, end),
    filesystem: {
      realpath: (file) => context.realpath(file),
      lstat: async (file) => {
        const s = await context.lstat(file);
        return {
          directory: s.isDirectory(),
          symlink: s.isSymbolicLink(),
          uid: s.uid,
          mode: s.mode,
        };
      },
      hash: context.hash,
    },
    spawn: (spec) => ports.spawn(spec),
    nativeFactory: (input) => {
      const lane = createNativeBoundary({
        resources: context.native,
        cwd: context.jobRoot,
        env: context.environment,
        end: input.end,
        now: () => ports.now(),
        aborted: input.aborted,
        resolve: input.resolve,
        hash: (file) => context.hash(file),
        wait: (promise, end) => ports.wait(promise, end),
        spawn: (spec) => {
          input.spawnAdmission();
          return ports.spawnNative(spec);
        },
      });
      lanes.push(lane);
      /** @param {'identity'|'exactGroup'|'emptyGroup'} operation @param {object} lease */
      async function observe(operation, lease) {
        const result = await lane[operation](lease);
        assert(facts.length < 32, "native-fact-bound");
        let status = /** @type {NativeFact['status']} */ ("refused");
        if (result.ok) {
          const state = result.value.state;
          if (state === "present" || state === "absent" || state === "exact" || state === "empty")
            status = state;
        }
        facts.push({
          operation: operation === "identity" ? "identity" : groupOperation(operation),
          status,
        });
        return result;
      }
      return {
        identity: (lease) => observe("identity", lease),
        exactGroup: (lease) => observe("exactGroup", lease),
        emptyGroup: (lease) => observe("emptyGroup", lease),
        dispose: () => lane.dispose(),
      };
    },
    signalPolicyFactory: (input) =>
      createSemanticSignalCapability({
        ...input,
        signal: (group, kind) => ports.signal(group, kind),
      }),
  });
}
/** @typedef {{outcome:'ready'|'partial'|'error'|'cancelled'|'cleanup_incomplete',phase:'startup'|'input'|'resource'|'analysis'|'cleanup'|'complete',code:'none'|'invalid_request'|'cancelled'|'deadline'|'resource_mismatch'|'analysis_failed'|'cleanup_incomplete'|'evidence_invalid',evidence:{bytes:number,sha256:string,counts:{parsedFiles:number,visitedAstNodes:number,parseFailures:number,semanticNodes:number,mainHandlers:number}}|null}} Projected */
/** @param {ReturnType<typeof contextData>} context @param {ControllerPorts} ports @param {Record<string,unknown>} result @param {Parameters<typeof validateBoundEvidence>[2]} input @param {()=>boolean} wasCancelled @param {boolean} analysisFailed @returns {Promise<Projected>} */
async function projectResult(context, ports, result, input, wasCancelled, analysisFailed) {
  const end = context.descriptor.endMonotonicMs,
    workEnd = context.descriptor.workEndMonotonicMs;
  let phase = /** @type {Projected['phase']} */ ("analysis"),
    code = /** @type {Projected['code']} */ ("evidence_invalid"),
    outcome = /** @type {Projected['outcome']} */ ("error");
  /** @type {Projected['evidence']} */ let evidence = null;
  const evidenceModule = record(
    await ports.wait(
      context.track(ports.importModule(pathToFileURL(`${context.dist}/domain/evidence.js`).href)),
      end,
    ),
  );
  const resultModule = record(
    await ports.wait(
      context.track(
        ports.importModule(
          pathToFileURL(`${context.dist}/domain/javascript/javascriptApplicationAnalysis.js`).href,
        ),
      ),
      end,
    ),
  );
  const parseEvidence = evidenceModule.parseEvidence,
    schema = record(resultModule.javascriptApplicationAnalysisResultSchema),
    parse = schema.parse;
  assert(typeof parseEvidence === "function" && typeof parse === "function", "canonical-schema");
  const validators = {
    parseEvidence: (/** @type {unknown} */ value) =>
      Reflect.apply(parseEvidence, undefined, [value]),
    parseResult: (/** @type {unknown} */ value) => Reflect.apply(parse, schema, [value]),
  };
  const raw = result.ok === true ? result.value : record(result.error).partialObservation;
  if (raw !== undefined) {
    const value = validateBoundEvidence(raw, validators, input, false);
    await context.write(
      result.ok === true ? "evidence.json" : "partial-evidence.json",
      value.text,
      end,
    );
    evidence = { bytes: value.bytes, sha256: value.sha256, counts: value.counts };
  }
  if (result.ok === true) {
    assert(evidence, "evidence-missing");
    if (wasCancelled()) {
      outcome = "error";
      code = "cancelled";
    } else if (analysisFailed) {
      outcome = "error";
      code = ports.now() >= workEnd ? "deadline" : "analysis_failed";
    } else {
      outcome = evidence.counts.parseFailures > 0 ? "partial" : "ready";
      code = "none";
      phase = "complete";
    }
  } else {
    const projectorModule = record(
      await ports.wait(
        context.track(
          ports.importModule(
            pathToFileURL(`${context.dist}/domain/analysisErrorProjection.js`).href,
          ),
        ),
        end,
      ),
    );
    const project = projectorModule.projectAnalysisError;
    assert(typeof project === "function", "projector");
    const canonical = record(Reflect.apply(project, undefined, [result.error])).code;
    if (canonical === "cleanup_incomplete") {
      outcome = "cleanup_incomplete";
      code = "cleanup_incomplete";
      phase = "cleanup";
    } else if (canonical === "cancelled" && wasCancelled()) {
      outcome = "cancelled";
      code = "cancelled";
    } else {
      outcome = "error";
      if (canonical === "invalid_request") {
        code = "invalid_request";
        phase = "input";
      } else if (ports.now() >= workEnd) {
        code = "deadline";
      } else {
        code = "analysis_failed";
      }
    }
  }
  return { outcome, phase, code, evidence };
}
/** Cleanup truth is distinct from analysis success. @param {{authorityClosed:boolean,scopeClosed:boolean,analysisJoined:boolean,pending:number,now:number,end:number,originals:ReturnType<typeof originalCounts>}} value */
function cleanupComplete(value) {
  const o = value.originals;
  return (
    value.authorityClosed &&
    value.scopeClosed &&
    value.analysisJoined &&
    value.pending === 0 &&
    value.now < value.end &&
    o.ambiguous === 0 &&
    o.returned === o.registered &&
    o.returned === o.closed &&
    o.returned === o.drained &&
    o.failed === 0
  );
}
/** @param {ControllerPorts} ports */
function validateOwner(ports) {
  assert(
    Number.isSafeInteger(ports.uid) &&
      ports.uid >= 0 &&
      Number.isSafeInteger(ports.pid) &&
      ports.pid > 1,
    "owner",
  );
}
/** @param {boolean} requested @param {Projected['outcome']} outcome */
function lateCancellation(requested, outcome) {
  return requested && (outcome === "ready" || outcome === "partial");
}
/** @param {ControllerPorts} ports */
export function createController(ports) {
  /** Only a local context loader capability admits execution. @param {object} capability */
  async function run(capability) {
    const context = contextData(capability),
      descriptor = context.descriptor,
      end = descriptor.endMonotonicMs,
      workEnd = descriptor.workEndMonotonicMs;
    validateOwner(ports);
    assert(ports.now() < workEnd, "deadline");
    const input = Object.freeze({
      input_path: context.snapshot,
      format: "directory",
      integrity_policy: "fail",
      max_heap_mb: 1024,
      analysis_timeout_ms: 300000,
      max_semantic_nodes: 1000,
      max_semantic_nodes_per_file: 1000,
    });
    const abort = new AbortController();
    let requestedCancel = false;
    const preAnalysisCancellation = Symbol("verified-pre-analysis-cancellation");
    function stopBeforeAnalysis() {
      if (requestedCancel) throw preAnalysisCancellation;
    }
    const unsubscribe = ports.onCancel(() => {
      requestedCancel = true;
      abort.abort();
    });
    const timer = setTimeout(() => abort.abort(), Math.max(1, workEnd - ports.now()));
    /** @type {ReturnType<typeof createNativeBoundary>[]} */ const lanes = [];
    /** @type {NativeFact[]} */ const nativeFacts = [];
    /** @type {Authority|undefined} */ let authority;
    /** @type {Awaited<ReturnType<typeof runRetainedAnalysis>>|undefined} */ let analysis;
    /** @type {'ready'|'partial'|'error'|'cancelled'|'cleanup_incomplete'} */ let outcome = "error";
    /** @type {'startup'|'input'|'resource'|'analysis'|'cleanup'|'complete'} */ let phase =
      "resource";
    /** @type {'none'|'invalid_request'|'cancelled'|'deadline'|'resource_mismatch'|'analysis_failed'|'cleanup_incomplete'|'evidence_invalid'} */ let code =
      "resource_mismatch";
    const cancelledAnalysis = () => requestedCancel && analysisInvoked;
    let authorityClosed = false,
      scopeClosed = false,
      scopeAcquisitionAttempted = false,
      analysisInvoked = false;
    /** @type {{bytes:number,sha256:string,counts:{parsedFiles:number,visitedAstNodes:number,parseFailures:number,semanticNodes:number,mainHandlers:number}}|null} */ let evidence =
      null;
    try {
      await context.verify(workEnd);
      assert(ports.now() < workEnd, "deadline");
      stopBeforeAnalysis();
      assert(!abort.signal.aborted, "cancelled");
      phase = "analysis";
      code = "analysis_failed";
      authority = authorityFor(context, ports, lanes, nativeFacts);
      const service = record(
        await ports.wait(
          context.track(
            ports.importModule(
              pathToFileURL(
                `${context.dist}/application/javascript/JavaScriptApplicationService.js`,
              ).href,
            ),
          ),
          workEnd,
        ),
      );
      stopBeforeAnalysis();
      const scopeModule = record(
        await ports.wait(
          context.track(
            ports.importModule(
              pathToFileURL(`${context.dist}/artifacts/ArtifactResourceScope.js`).href,
            ),
          ),
          workEnd,
        ),
      );
      stopBeforeAnalysis();
      const analyze = service.analyzeJavaScriptApplication,
        Scope = scopeModule.ArtifactResourceScope;
      assert(typeof analyze === "function" && typeof Scope === "function", "vendor-contract");
      scopeAcquisitionAttempted = true;
      const scope = record(Reflect.construct(Scope, [])),
        close = scope.close ?? Reflect.get(Object.getPrototypeOf(scope), "close");
      assert(typeof close === "function", "scope-contract");
      const owned = authority;
      analysis = await runRetainedAnalysis({
        analyze: () => {
          analysisInvoked = true;
          const original = Reflect.apply(analyze, undefined, [
            input,
            scope,
            { signal: abort.signal, staticWorkerAuthority: owned },
          ]);
          assert(original instanceof Promise, "original-promise");
          return original;
        },
        workWait: (promise) => ports.wait(promise, workEnd),
        jobWait: (promise) => ports.wait(promise, end),
        authority: owned,
        scope: {
          close: async () => {
            await context.joinIO(end);
            await ports.wait(Promise.resolve(Reflect.apply(close, scope, [])), end);
            scopeClosed = true;
          },
        },
      });
      const result = record(analysis.actualResult);
      ({ outcome, phase, code, evidence } = await projectResult(
        context,
        ports,
        result,
        input,
        () => requestedCancel,
        analysis.lifecycle.analysisFailed || analysis.analysisRejected,
      ));
    } catch (error) {
      if (error === preAnalysisCancellation) {
        outcome = "cancelled";
        phase = "startup";
        code = "cancelled";
      } else if (ports.now() >= workEnd) code = "deadline";
      else if (cancelledAnalysis()) code = "cancelled";
    } finally {
      abort.abort();
      if (authority) {
        try {
          authorityClosed = (await ports.wait(authority.dispose(), end)).cleaned === true;
        } catch {
          authorityClosed = false;
        }
      } else authorityClosed = true;
      // A scope never acquired before import failure has no resources to delete.
      if (!scopeAcquisitionAttempted) scopeClosed = true;
      try {
        await context.verify(end);
        await context.joinIO(end);
      } catch {
        authorityClosed = false;
      }
      clearTimeout(timer);
      unsubscribe();
    }
    const originals = originalCounts(authority?.receipt(), lanes.map((lane) => lane.receipt()));
    const analysisJoined = analysis?.analysisSettled ?? !analysisInvoked;
    if (lateCancellation(requestedCancel, outcome)) {
      outcome = "error";
      phase = "analysis";
      code = "cancelled";
    }
    if (
      !cleanupComplete({
        authorityClosed,
        scopeClosed,
        analysisJoined,
        pending: context.pendingIO(),
        now: ports.now(),
        end,
        originals,
      })
    ) {
      outcome = "cleanup_incomplete";
      code = "cleanup_incomplete";
      phase = "cleanup";
    }
    const safeReport = encodeBoundedJson(
      { schemaVersion: 1, state: outcome, code, counts: evidence?.counts ?? null },
      65536,
    );
    await context.write("report.json", safeReport, end);
    const receipt = {
      schemaVersion: 1,
      kind: "static-directory-final-v1",
      jobId: descriptor.jobId,
      nonce: descriptor.nonce,
      owner: descriptor.owner,
      snapshot: descriptor.snapshot,
      resourceDigest: descriptor.resourceDigest,
      endMonotonicMs: end,
      workEndMonotonicMs: workEnd,
      result: outcome,
      evidence: evidence
        ? { bytes: evidence.bytes, sha256: evidence.sha256 }
        : { bytes: 0, sha256: hash("") },
      report: { bytes: Buffer.byteLength(safeReport), sha256: hash(safeReport) },
      analysisJoined,
      authorityClosed,
      scopeClosed,
      failure: { phase, code },
      originals,
      nativeFacts,
    };
    const bytes = encodeBoundedJson(receipt, 196608);
    parseReceipt(
      bytes,
      /** @type {Record<string,unknown>} */ (/** @type {unknown} */ (descriptor)),
    );
    await context.write("receipt.json", bytes, end);
    return Object.freeze({
      receipt,
      summary: encodeBoundedJson(
        {
          schemaVersion: 1,
          kind: "static-directory-summary-v1",
          jobId: descriptor.jobId,
          result: outcome,
          receiptSha256: hash(bytes),
        },
        8192,
      ),
    });
  }
  return Object.freeze({ run });
}
