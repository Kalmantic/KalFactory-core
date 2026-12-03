import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { lstat, readFile, writeFile, chmod, symlink, rm } from "node:fs/promises";
import { createContextLoader, contextData } from "./context.mjs";
import { createRuntimeFactory } from "./runtime-binding.mjs";
import { createProfile } from "./profile.mjs";
import { observeOwnerChannel, waitUntil, monotonicNow } from "./entry.mjs";
import { PassThrough } from "node:stream";
import { ownedContext, cleanupFixtures } from "./controller-fixture.mjs";
afterEach(cleanupFixtures);
test("fixed context verifies readonly source and creates exact owned no-write native copies", async () => {
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap);
  assert.equal(context.dist, `${f.rea}/overlay-v1/runtime/node_modules/rea-agents/dist`);
  assert.equal(await readFile(context.native.identity.path, "utf8"), "identity");
  assert.equal((await lstat(context.native.identity.path)).mode & 0o222, 0);
  await context.verify(f.descriptor.endMonotonicMs);
  await context.joinIO(f.descriptor.endMonotonicMs);
  assert.equal(context.pendingIO(), 0);
  assert.equal(f.resolutions(), 2);
  assert.throws(() => contextData({}), /invalid-context/);
});
test("original end is fenced before descriptor IO and exact mismatch rejects before runtime resolution", async () => {
  const f = await ownedContext();
  for (const originalEnd of [NaN, -1, 1, 91001, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(
      f.loader.load({ ...f.input, jobRoot: "/owned/nonexistent-job", originalEnd }),
      /original-deadline/,
    );
  await assert.rejects(f.loader.load({ ...f.input, originalEnd: 91000.5 }), /original-deadline/);
  await assert.rejects(
    f.loader.load({ ...f.input, originalEnd: 90000 }),
    /descriptor-deadline-mismatch/,
  );
  assert.equal(f.resolutions(), 0);
});
test("default binding is unavailable; acquisition failure cannot manufacture a final receipt", async () => {
  const f = await ownedContext(),
    loader = createContextLoader({
      ...f.ports,
      runtimeFactory: createRuntimeFactory({
        now: f.ports.now,
        wait: f.ports.wait,
        cancelled: () => false,
        spawnOriginal: () => {
          throw Error("must-not-spawn");
        },
      }),
    });
  await assert.rejects(loader.load(f.input), /runtime-binding-unavailable/);
  await assert.rejects(readFile(`${f.jobRoot}/receipt.json`), { code: "ENOENT" });
  await assert.rejects(lstat(`${f.jobRoot}/observer`), { code: "ENOENT" });
});
test("snapshot mutation/symlink/extra inputs and owner cancellation refuse before analysis", async () => {
  const f = await ownedContext();
  await chmod(`${f.jobRoot}/snapshot/main.js`, 0o600);
  await writeFile(`${f.jobRoot}/snapshot/main.js`, "changed");
  await assert.rejects(f.loader.load(f.input), /snapshot-owner/);
  const g = await ownedContext();
  await chmod(`${g.jobRoot}/snapshot`, 0o700);
  await rm(`${g.jobRoot}/snapshot/main.js`);
  await symlink(g.helper, `${g.jobRoot}/snapshot/main.js`);
  await chmod(`${g.jobRoot}/snapshot`, 0o500);
  await assert.rejects(g.loader.load(g.input), /snapshot-owner/);
  const cancelled = createContextLoader({ ...g.ports, cancelled: () => true });
  await assert.rejects(cancelled.load(g.input), /owner-cancelled/);
});
test("context postverify catches native-copy drift without a process fallback", async () => {
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap);
  await chmod(context.native.group.path, 0o700);
  await writeFile(context.native.group.path, "changed");
  await assert.rejects(context.verify(f.descriptor.endMonotonicMs), /native-copy-drift/);
});
test("profile preserves sandbox boundaries and quoted owned paths cannot inject rules", () => {
  const profile = createProfile({
    jobRoot: '/private/owned"job',
    runtimeRoot: "/Applications/App.app/Contents/Resources/rea",
    frameworkRoot: "/Applications/App.app/Contents/Frameworks",
    helper: "/Applications/App.app/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper",
    userReadRoot: "/Users/owner",
  });
  assert.match(profile, /deny network\*/);
  assert.match(profile, /deny process-exec/);
  assert.match(profile, /target same-sandbox/);
  assert.match(profile, /SecurityServer/);
  assert.match(profile, /securityd/);
  assert.match(profile, /\/private\/owned\\"job/);
  assert.throws(() =>
    createProfile({
      jobRoot: "/tmp/../escape",
      runtimeRoot: "/runtime",
      frameworkRoot: "/framework",
      helper: "/framework/helper",
      userReadRoot: "/Users/owner",
    }),
  );
});
test("owner EOF during preparation is retained and expired waits still observe original promises", async () => {
  const stream = new PassThrough(),
    owner = observeOwnerChannel(stream);
  stream.emit("end");
  let calls = 0;
  const unsubscribe = owner.subscribe(() => calls++);
  assert.equal(calls, 1);
  assert.equal(owner.cancelled(), true);
  unsubscribe();
  owner.release();
  await assert.rejects(waitUntil(Promise.resolve("late"), monotonicNow() - 1), /deadline/);
});
test("failure after first native copy preserves acquisition uncertainty and emits no clean receipt", async () => {
  const f = await ownedContext();
  await rm(`${f.rea}/native/darwin-arm64/group-observer`);
  await assert.rejects(f.loader.load(f.input), { code: "ENOENT" });
  assert.equal(await readFile(`${f.jobRoot}/observer`, "utf8"), "identity");
  await assert.rejects(readFile(`${f.jobRoot}/receipt.json`), { code: "ENOENT" });
});
test("fixed artifact creation preserves existing bytes and rejects caller-selected names", async () => {
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap);
  await context.write("report.json", "{}", 91000);
  await assert.rejects(context.write("report.json", "changed", 91000), { code: "EEXIST" });
  assert.equal(await readFile(`${f.jobRoot}/report.json`, "utf8"), "{}");
  await assert.rejects(context.write("unexpected.json", "{}", 91000), /output-name/);
});

test("factory receives only validated immutable admission; IO join does not track itself", async () => {
  const f = await ownedContext();
  const originalFactory = f.ports.runtimeFactory;
  let captured,
    release,
    joins = 0;
  const retained = new Promise((resolve) => {
    release = resolve;
  });
  const factory = {
    create: async (admission) => {
      captured = admission;
      return originalFactory.create(admission);
    },
    join: () => {
      joins++;
      return retained;
    },
    receipt: () => null,
  };
  const loader = createContextLoader({ ...f.ports, runtimeFactory: factory });
  const cap = await loader.load(f.input),
    context = contextData(cap);
  assert(Object.isFrozen(captured) && Object.isFrozen(captured.owner));
  assert.equal(captured.jobId, f.descriptor.jobId);
  assert.equal(captured.resourceDigest, f.descriptor.resourceDigest);
  assert.equal(captured.originalEnd, f.descriptor.endMonotonicMs);
  assert.equal(captured.workEnd, captured.originalEnd - 10000);
  assert.equal(
    captured.descriptorSha256,
    (await import("node:crypto"))
      .createHash("sha256")
      .update(await readFile(`${f.jobRoot}/job.json`))
      .digest("hex"),
  );
  const actual = context.joinIO(captured.originalEnd);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(joins, 1);
  assert.equal(context.pendingIO(), 0);
  release({ joined: true, uncertain: false, pendingIO: 0, attestation: null });
  await actual;
});

test("context rejects contradictory private factory cleanup evidence", async () => {
  const f = await ownedContext();
  const factory = {
    ...f.ports.runtimeFactory,
    join: async () => ({ joined: true, uncertain: false, pendingIO: 1, attestation: null }),
  };
  const loader = createContextLoader({ ...f.ports, runtimeFactory: factory });
  const cap = await loader.load(f.input);
  await assert.rejects(contextData(cap).joinIO(f.input.originalEnd), /runtime-binding-io/);
});

test("actual controller drains scope before post verification, then final drain covers post generation (lifecycle only)", async () => {
  // Current B1 protocol cannot represent new binding inventory until B2. Keep
  // the real context manifest unchanged; this synthetic binding is a separate
  // lifecycle seam, not same-manifest authentication or vendor analysis proof.
  const f = await ownedContext(),
    cap = await f.loader.load(f.input),
    context = contextData(cap);
  const { createHash } = await import("node:crypto");
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  const binding = Buffer.from("inert synthetic binding"),
    build = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        bindingVersion: "runtime-binding-v1",
        profileVersion: "owned-static-attestation-v2",
        budgetPolicy: "parent39-child39-v1",
        parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
      }),
    );
  const manifest = Buffer.from(
    JSON.stringify({
      inventory: [
        { path: "runtime-binding-v1/binding.mjs", bytes: binding.length, sha256: hash(binding) },
        {
          path: "runtime-binding-v1/build-expectations.json",
          bytes: build.length,
          sha256: hash(build),
        },
      ],
    }),
  );
  let resolves = 0,
    drains = 0;
  const events = [];
  const factory = createRuntimeFactory(
    {
      now: f.ports.now,
      wait: f.ports.wait,
      cancelled: () => false,
      spawnOriginal: () => {
        throw Error("no-process");
      },
    },
    {
      canonical: async () => {},
      readStable: async (file) => {
        if (file.endsWith("runtime-manifest.json")) return manifest;
        if (file.endsWith("build-expectations.json")) return build;
        return binding;
      },
      importModule: async () => ({
        bindingVersion: "runtime-binding-v1",
        createParentSession: () => {
          throw Error("child-must-not-call-parent");
        },
        createSession: () => ({
          resolve: async () => {
            resolves++;
            events.push(`resolve${resolves}`);
            return {
              resourceDigest: hash(manifest),
              version: "6.5.0",
              adapterVersion: "owned-static-v1",
            };
          },
          join: async () => {
            drains++;
            events.push(`drain${drains}`);
            return { joined: true, uncertain: false, pendingIO: 0, attestation: null };
          },
          receipt: () => null,
        }),
      }),
    },
  );
  const admission = {
    schemaVersion: 1,
    jobRoot: f.jobRoot,
    descriptorSha256: hash(await readFile(`${f.jobRoot}/job.json`)),
    jobId: f.descriptor.jobId,
    nonce: f.descriptor.nonce,
    owner: f.descriptor.owner,
    resourceDigest: hash(manifest),
    originalEnd: f.input.originalEnd,
    workEnd: f.input.originalEnd - 10000,
    uid: f.input.uid,
    resourcesPath: f.rea.slice(0, -4),
    nodeExecPath: f.helper,
    platform: "darwin",
    arch: "arm64",
  };
  const session = await factory.create(admission),
    trust = {
      resourcesPath: admission.resourcesPath,
      nodeExecPath: f.helper,
      platform: "darwin",
      arch: "arm64",
    };
  await session.resolve(trust);
  const verify = context.verify,
    join = context.joinIO;
  context.verify = async (end) => {
    await verify(end);
    await session.resolve(trust);
  };
  context.joinIO = async (end) => {
    await join(end);
    const result = await session.join(end);
    assert(result.joined && !result.uncertain && result.pendingIO === 0);
  };
  const { createController } = await import("./controller.mjs");
  const result = await createController({
    now: f.ports.now,
    wait: f.ports.wait,
    sleep: async () => {},
    uid: f.input.uid,
    pid: process.pid,
    spawn: () => {
      throw Error("no-worker");
    },
    spawnNative: () => {
      throw Error("no-native");
    },
    signal: () => {
      throw Error("no-signal");
    },
    onCancel: () => () => {},
    authorityFactory: () => ({
      prepare: async () => {},
      launch: async () => {
        throw Error("no-launch");
      },
      recoverAcquisition: async () => ({ cleaned: false }),
      dispose: async () => ({ cleaned: true }),
      receipt: () => ({ workerAttempts: [], workerFailures: [], runs: [] }),
    }),
    importModule: async (url) => {
      if (url.endsWith("/JavaScriptApplicationService.js"))
        return {
          analyzeJavaScriptApplication: async () => ({
            ok: false,
            error: { _tag: "OwnedFixtureError" },
          }),
        };
      if (url.endsWith("/ArtifactResourceScope.js"))
        return {
          ArtifactResourceScope: class {
            close() {
              events.push("scope-close");
            }
          },
        };
      if (url.endsWith("/evidence.js")) return { parseEvidence: (value) => value };
      if (url.endsWith("/javascriptApplicationAnalysis.js"))
        return { javascriptApplicationAnalysisResultSchema: { parse: (value) => value } };
      if (url.endsWith("/analysisErrorProjection.js"))
        return { projectAnalysisError: () => ({ code: "invalid_request" }) };
      throw Error("unexpected-module");
    },
  }).run(cap);
  assert.equal(result.receipt.result, "error");
  assert.equal(result.receipt.failure.code, "invalid_request");
  assert.equal(result.receipt.scopeClosed, true);
  assert.equal((await factory.join(f.input.originalEnd)).joined, true);
  assert.equal(resolves, 3);
  assert.equal(drains, 2);
  assert(events.indexOf("drain1") < events.indexOf("scope-close"));
  assert(events.indexOf("scope-close") < events.indexOf("resolve3"));
  assert(events.indexOf("resolve3") < events.indexOf("drain2"));
});

test("same-manifest real context loader and actual factory compose with inert test binding, without signature/tool proof", async () => {
  const f = await ownedContext({ binding: true });
  let spawns = 0;
  const factory = createRuntimeFactory({
    now: f.ports.now,
    wait: f.ports.wait,
    cancelled: () => false,
    spawnOriginal: () => {
      spawns++;
      throw Error("no-tools");
    },
  });
  const loader = createContextLoader({ ...f.ports, runtimeFactory: factory }),
    cap = await loader.load(f.input),
    context = contextData(cap);
  assert.equal(factory.receipt().resourceDigest, f.descriptor.resourceDigest);
  assert.equal(context.descriptor.resourceDigest, f.descriptor.resourceDigest);
  assert(context.manifest.inventory.some((row) => row.path === "runtime-binding-v1/binding.mjs"));
  await context.verify(f.descriptor.workEndMonotonicMs);
  await context.joinIO(f.input.originalEnd);
  await context.verify(f.input.originalEnd);
  await context.joinIO(f.input.originalEnd);
  const joined = await factory.join(f.input.originalEnd);
  assert.equal(joined.joined, true);
  assert.equal(joined.pendingIO, 0);
  assert.equal(factory.receipt().incomplete, false);
  assert.equal(context.pendingIO(), 0);
  assert.equal(spawns, 0);
  assert.equal(await readFile(context.native.identity.path, "utf8"), "identity");
  assert.equal(await readFile(context.native.group.path, "utf8"), "group");
  await assert.rejects(context.verify(f.input.originalEnd), /runtime-binding-unavailable/);
});
