import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createContextLoader } from "./context.mjs";
import { createRuntimeFactory } from "./runtime-binding.mjs";
import { createController } from "./controller.mjs";
import { validOptionalCfMetadata } from "./reviewed/cf-metadata.mjs";
/** Admit the OS metadata exception before handing the curated environment to vendor code.
 * @param {Record<string,string|undefined>} actual
 * @param {Record<string,string>} expected */
export function admitEnvironment(actual, expected) {
  assert(validOptionalCfMetadata(actual.__CF_USER_TEXT_ENCODING), "cf-metadata");
  for (const [key, value] of Object.entries(expected)) assert(actual[key] === value, "environment");
  assert(
    JSON.stringify(
      Object.keys(actual)
        .filter((key) => key !== "__CF_USER_TEXT_ENCODING")
        .sort(),
    ) === JSON.stringify(Object.keys(expected).sort()),
    "environment-keys",
  );
  delete actual.__CF_USER_TEXT_ENCODING;
}
/** The parent transfers one original system-monotonic lease; never performance.now(). */
export const monotonicNow = () => Number(process.hrtime.bigint() / 1000000n);
/** Attach handlers before racing so an expired view never orphans the original.
 * @template T @param {Promise<T>} promise @param {number} end
 */
export async function waitUntil(promise, end) {
  const admitted = monotonicNow() < end;
  /** @type {NodeJS.Timeout|undefined} */ let timer;
  try {
    const result = await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("deadline")), Math.max(0, end - monotonicNow()));
      }),
    ]);
    assert(admitted && monotonicNow() < end, "deadline");
    return /** @type {T} */ (result);
  } finally {
    clearTimeout(timer);
  }
}
/** Observe the original owner channel before any context acquisition; EOF that
 * arrives during preparation remains cancellation when the controller binds.
 * @param {import('node:stream').Readable} input */
export function observeOwnerChannel(input) {
  let ended = input.readableEnded || input.destroyed;
  /** @type {Set<()=>void>} */ const listeners = new Set();
  const cancel = () => {
    if (ended) return;
    ended = true;
    for (const listener of listeners) listener();
  };
  input.once("end", cancel);
  input.once("error", cancel);
  input.once("close", cancel);
  input.resume();
  return {
    cancelled: () => ended,
    subscribe: (/** @type {()=>void} */ listener) => {
      listeners.add(listener);
      if (ended) listener();
      return () => {
        listeners.delete(listener);
      };
    },
    release: () => {
      input.removeListener("end", cancel);
      input.removeListener("error", cancel);
      input.removeListener("close", cancel);
      input.pause();
      listeners.clear();
    },
  };
}
/** Source-only default is intentionally unavailable. Future fixed build-owned
 * composition must supply actual 2A resource+subtree+signature verification;
 * neither environment nor descriptor may substitute for that binding.
 * @param {string[]} argv
 * @param {(ports:import('./runtime-binding.mjs').ClockPorts)=>import('./runtime-binding.mjs').RuntimeFactory} [factoryBuilder]
 */
export async function runEntry(argv, factoryBuilder = createRuntimeFactory) {
  assert(argv.length === 2 && /^(?:0|[1-9][0-9]*)$/u.test(argv[1] ?? ""), "argv");
  const originalEnd = Number(argv[1]);
  assert(
    Number.isSafeInteger(originalEnd) &&
      originalEnd >= 0 &&
      originalEnd - monotonicNow() <= 90000 &&
      monotonicNow() < originalEnd - 10000,
    "original-deadline",
  );
  const owner = observeOwnerChannel(process.stdin);
  /** @type {import('./runtime-binding.mjs').RuntimeFactory|null} */ let runtimeFactory = null;
  try {
    runtimeFactory = factoryBuilder({
      now: monotonicNow,
      wait: waitUntil,
      // Authentication observations establish cleanup proof even after work EOF.
      // The controller separately receives the remembered owner cancellation.
      cancelled: () => false,
      spawnOriginal: (spec) => {
        assert(
          spec.command === "/usr/bin/codesign" && spec.shell === false && spec.detached === false,
          "attestation-command",
        );
        return spawn(spec.command, spec.args, {
          cwd: spec.cwd,
          env: spec.env,
          stdio: [...spec.stdio],
          shell: false,
          detached: false,
        });
      },
    });
    const loader = createContextLoader({
      runtimeFactory,
      now: monotonicNow,
      wait: waitUntil,
      // Authentication observations establish cleanup proof even after work EOF.
      // The controller separately receives the remembered owner cancellation.
      cancelled: () => false,
    });
    const capability = await loader.load({
      entryUrl: import.meta.url,
      jobRoot: argv[0],
      originalEnd,
      execPath: process.execPath,
      uid: process.getuid?.() ?? -1,
      platform: process.platform,
      arch: process.arch,
    });
    const { contextData } = await import("./context.mjs");
    const context = contextData(capability);
    admitEnvironment(process.env, context.environment);
    const controller = createController({
      now: monotonicNow,
      wait: waitUntil,
      sleep: (ms, end) => waitUntil(new Promise((resolve) => setTimeout(resolve, ms)), end),
      uid: process.getuid?.() ?? -1,
      pid: process.pid,
      spawn: (spec) =>
        spawn(spec.command, spec.arguments, {
          cwd: spec.cwd,
          env: spec.hostEnvironment,
          detached: spec.detached,
          shell: spec.shell,
          windowsHide: spec.windowsHide,
          stdio: spec.stdio,
        }),
      spawnNative: (spec) =>
        spawn(spec.command, spec.args, {
          cwd: spec.cwd,
          env: spec.env,
          detached: false,
          shell: false,
          stdio: spec.stdio,
        }),
      signal: (capturedGroup, signal) => {
        process.kill(capturedGroup, signal);
      },
      importModule: async (url) => import(url),
      onCancel: owner.subscribe,
    });
    const result = await controller.run(capability);
    process.stdout.write(`${result.summary}\n`);
    return result.receipt.result === "cleanup_incomplete" ? 1 : 0;
  } finally {
    try {
      if (runtimeFactory) {
        const join = runtimeFactory.join(originalEnd);
        void join.catch(() => undefined);
        const result = await waitUntil(join, originalEnd);
        assert(
          result.joined && !result.uncertain && result.pendingIO === 0,
          "runtime-binding-cleanup-incomplete",
        );
      }
    } finally {
      owner.release();
    }
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = await runEntry(process.argv.slice(2));
  } catch {
    process.stderr.write('{"kind":"runner-startup-failed"}\n');
    process.exitCode = 1;
  }
}
