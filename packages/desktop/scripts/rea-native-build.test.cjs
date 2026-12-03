const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  createNativeBuildPlan,
  executeNativeBuild,
  inspectNativeArtifacts,
} = require("./rea-native-build.cjs");
const availableSDK = fs.existsSync(
  "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
);
const source = path.resolve(__dirname, "../native/rea");
const toolchain = {
  clang:
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
  swiftc:
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
  sdkRoot:
    "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
};
test(
  "native plan pins the reviewed six sources and exact macOS12 compiler targets",
  { skip: !availableSDK },
  () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-native-test-"));
    try {
      const plan = createNativeBuildPlan({
        trustedSourceRoot: source,
        freshBuildRoot: path.join(scratch, "build"),
        reviewedToolchain: toolchain,
      });
      assert.equal(plan.steps.length, 3);
      const sdk = toolchain.sdkRoot;
      const build = path.join(scratch, "build");
      const cFlags = [
        "-target",
        "arm64-apple-macos12.0",
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-O2",
        "-isysroot",
        sdk,
      ];
      assert.deepEqual(
        plan.steps.map((step) => ({ command: step.command, args: step.args })),
        [
          {
            command: toolchain.clang,
            args: [
              ...cFlags,
              "-c",
              path.join(source, "ExactOwnedProcessBridge.c"),
              "-o",
              path.join(build, "bridge.o"),
            ],
          },
          {
            command: toolchain.swiftc,
            args: [
              "-target",
              "arm64-apple-macosx12.0",
              "-sdk",
              sdk,
              "-module-cache-path",
              path.join(build, "module-cache"),
              "-import-objc-header",
              path.join(source, "ExactOwnedProcessBridge.h"),
              "-parse-as-library",
              path.join(source, "ExactOwnedProcessReader.swift"),
              path.join(build, "bridge.o"),
              "-lproc",
              "-o",
              path.join(build, "observer"),
            ],
          },
          {
            command: toolchain.clang,
            args: [
              ...cFlags,
              path.join(source, "group-policy.c"),
              path.join(source, "group-observer.c"),
              "-lproc",
              "-o",
              path.join(build, "group-observer"),
            ],
          },
        ],
      );
      assert.throws(() => plan.steps[0].args.push("-DUNREVIEWED"), TypeError);

      assert.deepEqual(
        plan.steps.map((s) => s.args.slice(0, 2)),
        [
          ["-target", "arm64-apple-macos12.0"],
          ["-target", "arm64-apple-macosx12.0"],
          ["-target", "arm64-apple-macos12.0"],
        ],
      );
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

function fakePorts({ failure, metadataChange } = {}) {
  const records = [];
  const attempts = [];
  let clock = 0;
  return {
    end: 50000,
    now: () => clock,
    aborted: () => failure === "cancelled",
    inventory: () => ({ records, attempts }),
    launch(spec) {
      attempts.push({ originalReturned: false });
      if (failure === "launch") throw new Error("fixed-launch-fixture");
      const record = {
        captured: true,
        closed: false,
        failed: false,
        code: null,
        signal: null,
        done: Promise.resolve(),
        spec,
      };
      records.push(record);
      attempts.at(-1).originalReturned = true;
      if (failure === "partial") throw new Error("partial-owned-launch");
      return record;
    },
    endInput: () => {},
    async wait(done) {
      await done;
      for (const record of records) {
        record.closed = true;
        record.code = failure === "exit" ? 1 : 0;
        record.signal = failure === "signal" ? "SIGTERM" : null;
        if (record.spec.kind === "compiler" && record.code === 0 && record.signal === null)
          fs.writeFileSync(record.spec.args.at(-1), `inert-${record.spec.role}`);
      }
      if (failure === "deadline") clock = 50000;
      return done;
    },
    output(record) {
      let stdout = "";
      if (record.spec.kind === "inspection") {
        const role = record.spec.role;
        if (record.spec.command.endsWith("/lipo")) stdout = "arm64\n";
        if (record.spec.command.endsWith("/vtool"))
          stdout =
            "Load command 11\n cmd LC_BUILD_VERSION\n platform MACOS\n minos 12.0\n sdk 26.5\n";
        if (record.spec.command.endsWith("/otool")) {
          const required =
            role === "observer"
              ? [
                  "/usr/lib/libSystem.B.dylib",
                  "/usr/lib/libc++.1.dylib",
                  "/usr/lib/swift/libswiftCore.dylib",
                ]
              : ["/usr/lib/libSystem.B.dylib"];
          stdout = required
            .map((name, i) => `Load command ${i}\n cmd LC_LOAD_DYLIB\n name ${name} (offset 24)\n`)
            .join("");
          if (role === "observer")
            stdout +=
              "Load command 4\n cmd LC_LOAD_WEAK_DYLIB\n name /usr/lib/swift/libswiftDarwin.dylib (offset 24)\nLoad command 5\n cmd LC_RPATH\n path /usr/lib/swift (offset 12)\n";
        }
        if (metadataChange) stdout = metadataChange(record.spec, stdout);
      }
      return {
        stdout,
        stdoutBytes: Buffer.byteLength(stdout),
        stderrBytes: failure === "stderr" ? 1 : 0,
      };
    },
    async dispose() {
      return { cleaned: failure !== "cleanup" };
    },
  };
}
async function withBuild(run) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-native-build-"));
  try {
    const plan = createNativeBuildPlan({
      trustedSourceRoot: source,
      freshBuildRoot: path.join(scratch, "build"),
      reviewedToolchain: toolchain,
    });
    await run(plan);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
test(
  "injected original compilers and fixed metadata tools preserve owned receipts without executing observers",
  { skip: !availableSDK },
  async () => {
    await withBuild(async (plan) => {
      const ports = fakePorts();
      const built = await executeNativeBuild(plan, ports);
      assert.equal(built.passed, true);
      assert.equal(built.observerExecuted, false);
      assert.equal(built.outputs.length, 2);
      assert.equal(built.resources.length, 3);
      const inspected = await inspectNativeArtifacts(built, ports);
      assert.equal(inspected.passed, true);
      assert.equal(inspected.resources.length, 9);
      assert.deepEqual(inspected.artifacts[0].dependencies, [
        { path: "/usr/lib/libSystem.B.dylib", weak: false },
        { path: "/usr/lib/libc++.1.dylib", weak: false },
        { path: "/usr/lib/swift/libswiftCore.dylib", weak: false },
        { path: "/usr/lib/swift/libswiftDarwin.dylib", weak: true },
      ]);
      assert(
        ports
          .inventory()
          .records.slice(3)
          .every((r) =>
            ["/usr/bin/lipo", "/usr/bin/vtool", "/usr/bin/otool"].includes(r.spec.command),
          ),
      );
      assert.equal(new Set(ports.inventory().records.map((r) => r.spec.cwd)).size, 1);
    });
  },
);
test(
  "compiler launch/exit/signal/output/deadline/cancel/cleanup failures retain fixed metadata and never produce admitted outputs",
  { skip: !availableSDK },
  async () => {
    for (const failure of [
      "launch",
      "exit",
      "signal",
      "stderr",
      "deadline",
      "cancelled",
      "cleanup",
    ]) {
      await withBuild(async (plan) => {
        const ports = fakePorts({ failure });
        const result = await executeNativeBuild(plan, ports);
        assert.equal(result.passed, false, failure);
        assert(result.failures.length > 0);
        assert.equal(result.observerExecuted, false);
        if (failure === "partial") assert.equal(result.resources.length, 1);
        await assert.rejects(
          inspectNativeArtifacts(result, fakePorts()),
          /Unvalidated native build outputs/,
        );
      });
    }
  },
);
test(
  "metadata rejects architecture, platform, minOS, required/weak/path drift",
  { skip: !availableSDK },
  async () => {
    const changes = [
      (spec, text) => (spec.command.endsWith("lipo") ? "arm64 x86_64\n" : text),
      (spec, text) => text.replace("platform MACOS", "platform IOS"),
      (spec, text) => text.replace("minos 12.0", "minos 14.0"),
      (spec, text) => text.replace("sdk 26.5", "sdk 99.0"),
      (spec, text) => text.replace("LC_LOAD_WEAK_DYLIB", "LC_LOAD_DYLIB"),
      (spec, text) => text.replace("/usr/lib/libSystem.B.dylib", "/private/foreign.dylib"),
      (spec, text) => text.replace("path /usr/lib/swift", "path @loader_path/private"),
    ];
    for (const change of changes)
      await withBuild(async (plan) => {
        const built = await executeNativeBuild(plan, fakePorts());
        const result = await inspectNativeArtifacts(built, fakePorts({ metadataChange: change }));
        assert.equal(result.passed, false);
        assert.deepEqual(result.failures, ["native-inspection-refused"]);
        assert(result.reports.length > 0);
      });
  },
);
test(
  "reviewed system Swift concurrency remains weak, and changed outputs or forged plans cannot be inspected",
  { skip: !availableSDK },
  async () => {
    await withBuild(async (plan) => {
      const built = await executeNativeBuild(plan, fakePorts());
      const ports = fakePorts({
        metadataChange: (spec, text) =>
          spec.role === "observer" && spec.command.endsWith("otool")
            ? text +
              "Load command 6\n cmd LC_LOAD_WEAK_DYLIB\n name /usr/lib/swift/libswift_Concurrency.dylib (offset 24)\n"
            : text,
      });
      assert.equal((await inspectNativeArtifacts(built, ports)).passed, true);
      fs.appendFileSync(built.outputs[0].path, "drift");
      assert.equal((await inspectNativeArtifacts(built, fakePorts())).passed, false);
    });
    await assert.rejects(
      executeNativeBuild({ steps: [] }, fakePorts()),
      /Unvalidated native build plan/,
    );
    assert.throws(
      () =>
        createNativeBuildPlan({
          trustedSourceRoot: source,
          freshBuildRoot: "/unused",
          reviewedToolchain: { ...toolchain, clang: "/usr/bin/clang" },
        }),
      /Unreviewed compiler/,
    );
    assert.throws(
      () =>
        createNativeBuildPlan({
          trustedSourceRoot: source,
          freshBuildRoot: "/unused",
          reviewedToolchain: toolchain,
          args: [],
        }),
      /Unknown native build input/,
    );
  },
);

test("unreviewed compiler and arbitrary resource requests refuse without SDK access", async () => {
  await assert.rejects(
    executeNativeBuild({ steps: [] }, fakePorts()),
    /Unvalidated native build plan/,
  );
  assert.throws(
    () =>
      createNativeBuildPlan({
        trustedSourceRoot: source,
        freshBuildRoot: "/unused",
        reviewedToolchain: { ...toolchain, clang: "/usr/bin/clang" },
      }),
    /Unreviewed compiler/,
  );
  assert.throws(
    () =>
      createNativeBuildPlan({
        trustedSourceRoot: source,
        freshBuildRoot: "/unused",
        reviewedToolchain: toolchain,
        args: [],
      }),
    /Unknown native build input/,
  );
  assert.throws(
    () =>
      createNativeBuildPlan({
        trustedSourceRoot: "/foreign",
        freshBuildRoot: "/unused",
        reviewedToolchain: toolchain,
      }),
    /Native source root is fixed/,
  );
});

test(
  "entitlement pin is read through checked nofollow descriptor, never a prior path read",
  { skip: !availableSDK },
  () => {
    const scratch = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), "rea-entitlement-check-"),
    );
    const original = fs.readFileSync;
    let unchecked = 0;
    fs.readFileSync = function (file, ...args) {
      if (file === path.join(source, "entitlements.rea.native.plist")) {
        unchecked++;
        throw new Error("unchecked-entitlement-path-read");
      }
      return Reflect.apply(original, fs, [file, ...args]);
    };
    try {
      const plan = createNativeBuildPlan({
        trustedSourceRoot: source,
        freshBuildRoot: path.join(scratch, "build"),
        reviewedToolchain: toolchain,
      });
      assert.equal(
        plan.bindings.find((row) => row.path.endsWith("/entitlements.rea.native.plist")).sha256,
        "97704a8960b4facceef54397a08fb5d0a456247c3627359215aa2a27df22656c",
      );
      assert.equal(unchecked, 0);
    } finally {
      fs.readFileSync = original;
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
);
