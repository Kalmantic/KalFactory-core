import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runOwnedStaticJob } from "./lifecycle.mjs";
export const REPORT_CAP = 2097152;
/** @param {unknown} value @returns {Record<string,unknown>} */ export function record(value) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return /** @type {Record<string,unknown>} */ (value);
}
/** Admit bounded JSON data without invoking getters/toJSON or serializing an unbounded graph.
 * @param {unknown} value @param {number} [cap] */
export function encodeBoundedJson(value, cap = REPORT_CAP) {
  let bytes = 0,
    nodes = 0;
  /** @type {string[]} */ const chunks = [];
  const ancestors = new WeakSet();
  /** @param {string} part */ function append(part) {
    bytes += Buffer.byteLength(part);
    assert(bytes <= cap);
    chunks.push(part);
  }
  /** @param {unknown} item @param {number} depth */ function visit(item, depth) {
    assert(depth <= 128 && ++nodes <= 100000);
    if (item === null) {
      append("null");
      return;
    }
    if (typeof item === "string") {
      assert(Buffer.byteLength(item) <= cap);
      append(JSON.stringify(item));
      return;
    }
    if (typeof item === "number") {
      assert(Number.isFinite(item));
      append(JSON.stringify(item));
      return;
    }
    if (typeof item === "boolean") {
      append(item ? "true" : "false");
      return;
    }
    assert(typeof item === "object");
    assert(!ancestors.has(item));
    ancestors.add(item);
    if (Array.isArray(item)) {
      assert(item.length <= 100000);
      append("[");
      for (let i = 0; i < item.length; i++) {
        if (i) append(",");
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
        assert(descriptor && "value" in descriptor);
        visit(descriptor.value, depth + 1);
      }
      append("]");
    } else {
      assert(
        Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null,
      );
      assert(Object.getOwnPropertySymbols(item).length === 0);
      const keys = Object.keys(item);
      assert(keys.length <= 100000);
      append("{");
      for (const [i, key] of keys.entries()) {
        if (i) append(",");
        assert(Buffer.byteLength(key) <= cap);
        append(JSON.stringify(key));
        append(":");
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        assert(descriptor && "value" in descriptor);
        visit(descriptor.value, depth + 1);
      }
      append("}");
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  return chunks.join("");
}
/** @param {unknown} raw @param {{parseEvidence:(value:unknown)=>unknown,parseResult:(value:unknown)=>unknown}} validators @param {{input_path:string,format:string,integrity_policy:string,max_heap_mb:number,analysis_timeout_ms:number,max_semantic_nodes:number,max_semantic_nodes_per_file:number}} input @param {boolean} [requireSuccess] */
export function validateBoundEvidence(raw, validators, input, requireSuccess = true) {
  const text = encodeBoundedJson(raw);
  const evidence = record(validators.parseEvidence(JSON.parse(text)));
  const normalized = record(validators.parseResult(evidence.normalized_result));
  const subject = record(evidence.subject);
  const digest = record(subject.digest);
  assert.equal(evidence.operation, "analyze_javascript_application");
  assert.equal(evidence.predicate_type, "rea.javascript-application-analysis");
  assert.equal(subject.local_path, input.input_path);
  assert.equal(subject.format, input.format);
  assert.equal(normalized.input_path, input.input_path);
  assert.equal(normalized.format, input.format);
  assert.equal(digest.sha256, normalized.root_artifact_sha256);
  const { input_path: _, ...parameters } = input;
  assert.deepEqual(evidence.parameters, parameters);
  const statistics = record(normalized.statistics),
    summary = record(normalized.summary),
    ipc = record(summary.ipc),
    graph = record(normalized.semantic_graph);
  assert(Array.isArray(graph.nodes));
  assert(
    typeof statistics.parsed_javascript_files === "number" &&
      typeof statistics.visited_ast_nodes === "number" &&
      typeof statistics.parse_failures === "number" &&
      typeof ipc.main_handlers === "number",
  );
  if (requireSuccess) {
    assert(
      typeof statistics.parsed_javascript_files === "number" &&
        statistics.parsed_javascript_files >= 1,
    );
    assert(typeof statistics.visited_ast_nodes === "number" && statistics.visited_ast_nodes > 0);
    assert.equal(statistics.parse_failures, 0);
    assert(graph.nodes.length > 0);
    assert(typeof ipc.main_handlers === "number" && ipc.main_handlers >= 1);
  }
  return {
    text,
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
    counts: {
      parsedFiles: statistics.parsed_javascript_files,
      visitedAstNodes: statistics.visited_ast_nodes,
      parseFailures: statistics.parse_failures,
      semanticNodes: graph.nodes.length,
      mainHandlers: ipc.main_handlers,
    },
  };
}
/** Original analysis is retained independently of a deadline-raced view.
 * @param {{analyze:()=>Promise<unknown>,workWait:(promise:Promise<unknown>)=>Promise<unknown>,jobWait:(promise:Promise<unknown>)=>Promise<unknown>,authority:{dispose:()=>Promise<{cleaned:boolean}>},scope:{close:()=>Promise<void>}}} ports */
export async function runRetainedAnalysis(ports) {
  let settled = false,
    rejected = false;
  /** @type {unknown} */ let actualResult;
  const original = Promise.resolve().then(ports.analyze);
  const settlement = original.then(
    (value) => {
      settled = true;
      actualResult = value;
    },
    () => {
      settled = true;
      rejected = true;
    },
  );
  const lifecycle = await runOwnedStaticJob({
    analyze: () => ports.workWait(original),
    authority: ports.authority,
    scope: {
      close: async () => {
        await ports.jobWait(settlement);
        assert(settled);
        await ports.scope.close();
      },
    },
  });
  return { lifecycle, analysisSettled: settled, analysisRejected: rejected, actualResult };
}
