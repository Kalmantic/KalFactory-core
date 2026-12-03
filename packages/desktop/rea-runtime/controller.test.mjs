import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { readFile } from "node:fs/promises";
import { createController } from "./controller.mjs";
import { contextData } from "./context.mjs";
import { ownedContext, cleanupFixtures } from "./controller-fixture.mjs";
afterEach(cleanupFixtures);
function evidence(input, parseFailures = 0) {
  const { input_path, ...parameters } = input;
  return {
    operation: "analyze_javascript_application",
    predicate_type: "rea.javascript-application-analysis",
    subject: { local_path: input_path, format: "directory", digest: { sha256: "a".repeat(64) } },
    parameters,
    normalized_result: {
      input_path,
      format: "directory",
      root_artifact_sha256: "a".repeat(64),
      statistics: {
        parsed_javascript_files: parseFailures ? 0 : 1,
        visited_ast_nodes: parseFailures ? 0 : 4,
        parse_failures: parseFailures,
      },
      summary: { ipc: { main_handlers: 0 } },
      semantic_graph: { nodes: [] },
    },
  };
}
async function driver(options = {}) {
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap),
    events = [];
  let cancel = () => {},
    parses = 0,
    active = false,
    clock = 1000,
    spawnCalls = 0;
  const verify = context.verify;
  let proofCalls = 0;
  context.verify = async (end) => {
    proofCalls++;
    if (proofCalls === 1 && options.cancelDuringProof) cancel();
    if (options.badProof) throw Error("untrusted-proof");
    if (proofCalls === 1 && options.proofDeadline) clock = 81000;
    await verify(end);
  };
  const failure = Object.freeze({ _tag: "OwnedTestError" });
  let workerReceipt = { workerAttempts: [], workerFailures: [], runs: [] };
  if (options.ambiguous)
    workerReceipt = {
      workerAttempts: [{ originalReturned: false, stage: "failed" }],
      workerFailures: [{ stage: "spawn-call" }],
      runs: [],
    };
  const ports = {
    now: () => clock,
    wait: async (promise, end) => {
      const value = await promise;
      if (clock >= end) throw new Error("deadline");
      return value;
    },
    sleep: async () => {},
    uid: process.getuid?.() ?? -1,
    pid: process.pid,
    spawn: () => {
      spawnCalls++;
      throw new Error("unexpected-child");
    },
    spawnNative: () => {
      spawnCalls++;
      throw new Error("unexpected-native");
    },
    signal: () => {
      throw new Error("unexpected-signal");
    },
    onCancel: (fn) => {
      cancel = fn;
      if (options.preCancelled) fn();
      return () => {
        events.push("unsubscribe");
      };
    },
    authorityFactory: (input) => {
      assert.equal(input.helper.path, context.helper);
      assert.equal(input.nativeResources[0].path, `${f.jobRoot}/observer`);
      assert.equal(input.jobEnd, 91000);
      assert.equal(input.workEnd, 81000);
      assert.deepEqual(input.phaseWindows, { eofMs: 1000, termMs: 2000, killMs: 2000 });
      return {
        prepare: async () => {},
        launch: async () => {
          throw new Error("unused");
        },
        recoverAcquisition: async () => ({ cleaned: false }),
        dispose: async () => {
          events.push("dispose");
          return { cleaned: options.clean !== false };
        },
        receipt: () => workerReceipt,
      };
    },
    importModule: async (url) => {
      assert(url.startsWith(`file://${context.dist}/`));
      events.push(`import:${url.split("/").at(-1)}`);
      if (options.cancelDuringImport) cancel();
      if (options.importFailure) throw new Error("injected-import-failure");
      if (url.endsWith("/JavaScriptApplicationService.js"))
        return {
          analyzeJavaScriptApplication: (input, _scope, control) => {
            active = true;
            events.push("analyze");
            assert.equal(typeof control.staticWorkerAuthority.dispose, "function");
            if (options.cancel)
              return new Promise((resolve) => {
                control.signal.addEventListener(
                  "abort",
                  () => resolve({ ok: false, error: failure }),
                  { once: true },
                );
                queueMicrotask(cancel);
              });
            if (options.lateOk)
              return Promise.resolve().then(() => {
                cancel();
                return { ok: true, value: evidence(input) };
              });
            if (options.deadline)
              return Promise.resolve().then(() => {
                clock = 82000;
                return { ok: true, value: evidence(input) };
              });
            return Promise.resolve({ ok: true, value: evidence(input, options.invalidJS ? 1 : 0) });
          },
        };
      if (url.endsWith("/ArtifactResourceScope.js"))
        return {
          ArtifactResourceScope: class {
            close() {
              events.push("scope-close");
            }
          },
        };
      if (url.endsWith("/evidence.js"))
        return {
          parseEvidence: (v) => {
            parses++;
            return v;
          },
        };
      if (url.endsWith("/javascriptApplicationAnalysis.js"))
        return {
          javascriptApplicationAnalysisResultSchema: {
            parse: (v) => {
              parses++;
              return v;
            },
          },
        };
      if (url.endsWith("/analysisErrorProjection.js"))
        return {
          projectAnalysisError: (actual) => {
            assert.equal(actual, failure);
            return { code: "cancelled" };
          },
        };
      throw new Error("unexpected-module");
    },
  };
  const result = await createController(ports).run(cap);
  return { f, context, result, events, active, parses, spawnCalls };
}
test("actual retained lifecycle accepts canonical-bound non-IPC JS and writes bounded private report", async () => {
  const d = await driver();
  assert.equal(d.result.receipt.result, "ready");
  assert.equal(d.result.receipt.failure.code, "none");
  assert.equal(d.result.receipt.failure.phase, "complete");
  assert.equal(d.parses, 2);
  assert.equal(d.spawnCalls, 0);
  assert(d.events.indexOf("dispose") < d.events.indexOf("scope-close"));
  const report = JSON.parse(await readFile(`${d.f.jobRoot}/report.json`, "utf8"));
  assert.equal(report.counts.mainHandlers, 0);
  assert.equal(report.counts.semanticNodes, 0);
  assert.equal(d.result.receipt.analysisJoined, true);
  assert.equal(d.result.receipt.scopeClosed, true);
  assert.equal(Buffer.byteLength(d.result.summary) <= 8192, true);
});
test("invalid JS observations are partial and parsedFiles is not a whole-job success count", async () => {
  const d = await driver({ invalidJS: true });
  assert.equal(d.result.receipt.result, "partial");
  const report = JSON.parse(await readFile(`${d.f.jobRoot}/report.json`, "utf8"));
  assert.equal(report.counts.parseFailures, 1);
  assert.equal(report.counts.parsedFiles, 0);
  assert.equal(d.spawnCalls, 0);
});
test("pending cancellation uses actual service promise and canonical original error projection", async () => {
  const d = await driver({ cancel: true });
  assert.equal(d.active, true);
  assert.equal(d.result.receipt.result, "cancelled");
  assert.equal(d.result.receipt.failure.code, "cancelled");
  assert.equal(d.result.receipt.analysisJoined, true);
  assert.equal(d.result.receipt.authorityClosed, true);
  assert.equal(d.result.receipt.scopeClosed, true);
  assert.equal(d.spawnCalls, 0);
});
test("late ok after cancellation or failed work view cannot become ready", async () => {
  const late = await driver({ lateOk: true });
  assert.equal(late.result.receipt.result, "error");
  assert.equal(late.result.receipt.failure.code, "cancelled");
  const deadline = await driver({ deadline: true });
  assert.equal(deadline.result.receipt.result, "error");
  assert.equal(deadline.result.receipt.failure.code, "deadline");
  assert.equal(deadline.result.receipt.analysisJoined, true);
});
test("cleanup false retains scope; ambiguous acquisition remains cleanup_incomplete despite useful evidence", async () => {
  const retained = await driver({ clean: false });
  assert.equal(retained.result.receipt.result, "cleanup_incomplete");
  assert(!retained.events.includes("scope-close"));
  assert.equal(retained.result.receipt.scopeClosed, false);
  const ambiguous = await driver({ ambiguous: true });
  assert.equal(ambiguous.result.receipt.result, "cleanup_incomplete");
  assert.equal(ambiguous.result.receipt.originals.ambiguous, 1);
  assert.equal(ambiguous.spawnCalls, 0);
});
test("pre-analysis import failure reports joined only because no analysis or scope acquisition occurred", async () => {
  const d = await driver({ importFailure: true });
  assert.equal(d.active, false);
  assert.equal(d.result.receipt.result, "error");
  assert.equal(d.result.receipt.analysisJoined, true);
  assert.equal(d.result.receipt.scopeClosed, true);
  assert.equal(d.spawnCalls, 0);
});
test("forged context cannot reach imports, cancellation binding or child ports", async () => {
  await assert.rejects(createController({}).run({}), /invalid-context/);
});
test("timed-out import view retains and joins original import before any clean error outcome", async () => {
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap);
  let resolveImport;
  const original = new Promise((resolve) => {
    resolveImport = resolve;
  });
  let observedPending = false,
    analyzed = false;
  const verify = context.verify;
  context.verify = async (end) => {
    const result = await verify(end);
    if (f.resolutions() >= 3) {
      observedPending = context.pendingIO() > 0;
      resolveImport({
        analyzeJavaScriptApplication: () => {
          analyzed = true;
        },
      });
    }
    return result;
  };
  const controller = createController({
    now: () => 1000,
    wait: async (promise, _end) => {
      if (promise === original) throw new Error("injected-view-timeout");
      return promise;
    },
    sleep: async () => {},
    uid: process.getuid?.() ?? -1,
    pid: process.pid,
    spawn: () => {
      throw new Error("unexpected-child");
    },
    spawnNative: () => {
      throw new Error("unexpected-native");
    },
    signal: () => {
      throw new Error("unexpected-signal");
    },
    onCancel: () => () => {},
    authorityFactory: () => ({
      dispose: async () => ({ cleaned: true }),
      receipt: () => ({ workerAttempts: [], workerFailures: [], runs: [] }),
    }),
    importModule: () => original,
  });
  const result = await controller.run(cap);
  assert.equal(observedPending, true);
  assert.equal(analyzed, false);
  assert.equal(result.receipt.result, "error");
  assert.equal(context.pendingIO(), 0);
  assert.equal(result.receipt.analysisJoined, true);
});

test("pre-analysis cancellation waits for proof then emits genuine cancelled with no vendor work", async () => {
  for (const options of [{ preCancelled: true }, { cancelDuringProof: true }]) {
    const d = await driver(options);
    assert.equal(d.result.receipt.result, "cancelled");
    assert.equal(d.result.receipt.failure.code, "cancelled");
    assert.equal(d.active, false);
    assert.equal(
      d.events.some((e) => e.startsWith("import:")),
      false,
    );
    assert.equal(d.spawnCalls, 0);
    assert.equal(d.result.receipt.analysisJoined, true);
    assert.equal(d.result.receipt.scopeClosed, true);
    assert.equal(d.result.receipt.authorityClosed, true);
  }
});
test("cancellation never launders invalid proof or deadline into clean cancelled", async () => {
  for (const options of [
    { preCancelled: true, badProof: true },
    { cancelDuringProof: true, proofDeadline: true },
  ]) {
    const d = await driver(options);
    assert.notEqual(d.result.receipt.result, "cancelled");
    assert.equal(d.active, false);
    assert.equal(d.spawnCalls, 0);
  }
});

test("cancel during first import prevents later scope and analysis acquisition", async () => {
  const d = await driver({ cancelDuringImport: true });
  assert.equal(d.result.receipt.result, "cancelled");
  assert.equal(d.active, false);
  assert.equal(d.spawnCalls, 0);
  assert.equal(d.events.filter((e) => e.startsWith("import:")).length, 1);
  assert.equal(d.result.receipt.scopeClosed, true);
});
