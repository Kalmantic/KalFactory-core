const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { createBindingBuildPlan, executeBindingBuild } = require("./rea-runtime-binding.cjs");
const baseAPI = require("./rea-bundle.cjs");
const { inventoryDigest } = require("../rea-runtime/protocol.mjs");
const HOST = path.resolve(__dirname, "../../..");
const MODULE = path.join(__dirname, "rea-runtime-stage.cjs");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value));
function sortRows(rows) {
  return [...rows].sort((a, b) => {
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    return 0;
  });
}
function put(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { mode: 0o600 });
}
function realm(
  base,
  overlay,
  io = fs,
  crypto = require("node:crypto"),
  compiler = require("./rea-runtime-binding.cjs"),
) {
  const module = { exports: {} };
  const construct = vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){\n" +
      fs.readFileSync(MODULE, "utf8") +
      "\n})",
    { filename: MODULE },
  );
  construct(
    (name) => {
      if (name === "./rea-bundle.cjs") return base;
      if (name === "./rea-overlay.cjs") return overlay;
      if (name === "node:fs") return io;
      if (name === "node:crypto") return crypto;
      if (name === "./rea-runtime-binding.cjs") return compiler;
      return require(name);
    },
    module,
    module.exports,
    MODULE,
    __dirname,
  );
  return module.exports;
}
// Self-contained TEST history template; all acceptance and bytehash authority here
// are simulated. Actual native source/policy pins remain production-validated.
const NATIVE_HISTORY = {
  schemaVersion: 1,
  sourceOnly: false,
  compileOnly: true,
  observerExecuted: false,
  hostCommit: "b354f180b50f620693318f6d1ccab4864cecda74",
  passed: true,
  phase: "final-bindings",
  failures: [],
  originalEnd: 1365503048,
  bindings: [
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/scripts/rea-native-build.cjs",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/scripts/rea-native-build.cjs",
      bytes: 21203,
      sha256: "8e58351e788901ac46e1c5fc82683063b6e67dd9f2ce95ea1a50ce8d853ca138",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/scripts/rea-native-build.test.cjs",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/scripts/rea-native-build.test.cjs",
      bytes: 13240,
      sha256: "2c70de72bd29173efe2ff6c3392473bd81b8d197da4a3877deba2b08d96fad68",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.c",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.c",
      bytes: 4407,
      sha256: "a45fa50ad1183d62c7addc59575799a37d8b7bdd8712dbbaefe270de611170a9",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.h",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.h",
      bytes: 137,
      sha256: "89b3d2de6cede38e9156540d325956e50fc0ab5585fd55cc6d652a2861a1802a",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessReader.swift",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessReader.swift",
      bytes: 311,
      sha256: "54213e875276a6e9db512391b0e19cca485fae61c8cc6bddab5bfe569b16c554",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-observer.c",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-observer.c",
      bytes: 2303,
      sha256: "a17ed838057643b18298035e1ed777be42f0a198a328fd1ae6a356bbcb3c8520",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.c",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.c",
      bytes: 1618,
      sha256: "85909174aa4d9580851c8909b5eb5269ec98f1adcac14e10e1923bcf94ffeaeb",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.h",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.h",
      bytes: 515,
      sha256: "306dc4d82e70959c73701741bfb7ed76154c27368eb9d82bdd5aadefa4d4d72a",
    },
    {
      path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/entitlements.rea.native.plist",
      realpath:
        "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/entitlements.rea.native.plist",
      bytes: 181,
      sha256: "97704a8960b4facceef54397a08fb5d0a456247c3627359215aa2a27df22656c",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/owned-launch.mjs",
      realpath: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/owned-launch.mjs",
      bytes: 5783,
      sha256: "b1410871e1429c0e1efc5bfef3ba0a7af2c125674b1833d9aa60e8ccd0061430",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
      bytes: 141373024,
      sha256: "7def90dd8829726686213a747fc5bff1583df933dae5edc55d755479e0bfe00a",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend",
      bytes: 171036592,
      sha256: "2ed38571e92c0283091838c1649e27650ad9c99950288e883c7b2dc6c4ce89fb",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
      bytes: 7774,
      sha256: "f8d005f09381389167f9e0aeaa169bc9e7dff162ef22ca2fd8e98df7ff1acafe",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/libproc.h",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/libproc.h",
      bytes: 7575,
      sha256: "246d87709fc6b9157ce5cf3c475656ac48e0e1ae8bbdc46cf45acd34294448cd",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/proc_info.h",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/proc_info.h",
      bytes: 31262,
      sha256: "e427fa96b348537b21552b9de71e01039410bcad2cedee5584c5e5fddafd70fc",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/unistd.h",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/unistd.h",
      bytes: 31225,
      sha256: "8d535079658f063bcef358ef4c1c1b52b8e88dacfc22cbf4db0f6bf8abe40637",
    },
    {
      path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/errno.h",
      realpath:
        "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/errno.h",
      bytes: 13086,
      sha256: "109ace10e79b9467dee3b8c7890f1d5bea1102d982c521922e9d372ab9863c97",
    },
    {
      path: "/usr/bin/lipo",
      realpath: "/usr/bin/lipo",
      bytes: 200560,
      sha256: "34129c71a01a74f7f3b2443521519b2e5447553fa187f5fcafaaf8c42cc192e2",
    },
    {
      path: "/usr/bin/vtool",
      realpath: "/usr/bin/vtool",
      bytes: 200560,
      sha256: "34129c71a01a74f7f3b2443521519b2e5447553fa187f5fcafaaf8c42cc192e2",
    },
    {
      path: "/usr/bin/otool",
      realpath: "/usr/bin/otool",
      bytes: 200560,
      sha256: "34129c71a01a74f7f3b2443521519b2e5447553fa187f5fcafaaf8c42cc192e2",
    },
  ],
  sourceManifestSha256: "733fb745cc46a841fb4ce7851f607c1335ad5e9637bf2e6f6e381d1425b75c92",
  plan: {
    schemaVersion: 1,
    sdkVersion: "26.5",
    compileOnly: true,
    sourceRoot: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea",
    buildRoot: "/test-only-reviewed-native-build",
    architecture: "arm64",
    minimumMacOS: "12.0",
    sdkQualification: "Selected headers and SDKSettings, not a complete SDK hash",
    bindings: [
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.c",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.c",
        bytes: 4407,
        sha256: "a45fa50ad1183d62c7addc59575799a37d8b7bdd8712dbbaefe270de611170a9",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.h",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.h",
        bytes: 137,
        sha256: "89b3d2de6cede38e9156540d325956e50fc0ab5585fd55cc6d652a2861a1802a",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessReader.swift",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessReader.swift",
        bytes: 311,
        sha256: "54213e875276a6e9db512391b0e19cca485fae61c8cc6bddab5bfe569b16c554",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-observer.c",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-observer.c",
        bytes: 2303,
        sha256: "a17ed838057643b18298035e1ed777be42f0a198a328fd1ae6a356bbcb3c8520",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.c",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.c",
        bytes: 1618,
        sha256: "85909174aa4d9580851c8909b5eb5269ec98f1adcac14e10e1923bcf94ffeaeb",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.h",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.h",
        bytes: 515,
        sha256: "306dc4d82e70959c73701741bfb7ed76154c27368eb9d82bdd5aadefa4d4d72a",
      },
      {
        path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/entitlements.rea.native.plist",
        realpath:
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/entitlements.rea.native.plist",
        bytes: 181,
        sha256: "97704a8960b4facceef54397a08fb5d0a456247c3627359215aa2a27df22656c",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
        bytes: 141373024,
        sha256: "7def90dd8829726686213a747fc5bff1583df933dae5edc55d755479e0bfe00a",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend",
        bytes: 171036592,
        sha256: "2ed38571e92c0283091838c1649e27650ad9c99950288e883c7b2dc6c4ce89fb",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
        bytes: 7774,
        sha256: "f8d005f09381389167f9e0aeaa169bc9e7dff162ef22ca2fd8e98df7ff1acafe",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/libproc.h",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/libproc.h",
        bytes: 7575,
        sha256: "246d87709fc6b9157ce5cf3c475656ac48e0e1ae8bbdc46cf45acd34294448cd",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/proc_info.h",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/proc_info.h",
        bytes: 31262,
        sha256: "e427fa96b348537b21552b9de71e01039410bcad2cedee5584c5e5fddafd70fc",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/unistd.h",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/unistd.h",
        bytes: 31225,
        sha256: "8d535079658f063bcef358ef4c1c1b52b8e88dacfc22cbf4db0f6bf8abe40637",
      },
      {
        path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/errno.h",
        realpath:
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/errno.h",
        bytes: 13086,
        sha256: "109ace10e79b9467dee3b8c7890f1d5bea1102d982c521922e9d372ab9863c97",
      },
    ],
    steps: [
      {
        kind: "compiler",
        role: "bridge",
        command:
          "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
        args: [
          "-target",
          "arm64-apple-macos12.0",
          "-std=c99",
          "-Wall",
          "-Wextra",
          "-Werror",
          "-O2",
          "-isysroot",
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          "-c",
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.c",
          "-o",
          "/test-only-reviewed-native-build/bridge.o",
        ],
        cwd: "/test-only-reviewed-native-build",
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "en_US.UTF-8",
          TZ: "UTC",
          TMPDIR: "/test-only-reviewed-native-build/tmp",
          SDKROOT:
            "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          CLANG_MODULE_CACHE_PATH: "/test-only-reviewed-native-build/module-cache",
        },
      },
      {
        kind: "compiler",
        role: "observer",
        command:
          "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
        args: [
          "-target",
          "arm64-apple-macosx12.0",
          "-sdk",
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          "-module-cache-path",
          "/test-only-reviewed-native-build/module-cache",
          "-import-objc-header",
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessBridge.h",
          "-parse-as-library",
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/ExactOwnedProcessReader.swift",
          "/test-only-reviewed-native-build/bridge.o",
          "-lproc",
          "-o",
          "/test-only-reviewed-native-build/observer",
        ],
        cwd: "/test-only-reviewed-native-build",
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "en_US.UTF-8",
          TZ: "UTC",
          TMPDIR: "/test-only-reviewed-native-build/tmp",
          SDKROOT:
            "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          CLANG_MODULE_CACHE_PATH: "/test-only-reviewed-native-build/module-cache",
        },
      },
      {
        kind: "compiler",
        role: "group-observer",
        command:
          "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
        args: [
          "-target",
          "arm64-apple-macos12.0",
          "-std=c99",
          "-Wall",
          "-Wextra",
          "-Werror",
          "-O2",
          "-isysroot",
          "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-policy.c",
          "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/native/rea/group-observer.c",
          "-lproc",
          "-o",
          "/test-only-reviewed-native-build/group-observer",
        ],
        cwd: "/test-only-reviewed-native-build",
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "en_US.UTF-8",
          TZ: "UTC",
          TMPDIR: "/test-only-reviewed-native-build/tmp",
          SDKROOT:
            "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
          CLANG_MODULE_CACHE_PATH: "/test-only-reviewed-native-build/module-cache",
        },
      },
    ],
  },
  build: {
    schemaVersion: 1,
    compileOnly: true,
    observerExecuted: false,
    passed: true,
    phase: "artifacts",
    failures: [],
    resources: [
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
    ],
    outputs: [
      {
        path: "/test-only-reviewed-native-build/observer",
        realpath: "/test-only-reviewed-native-build/observer",
        bytes: 62840,
        sha256: "d9fd1843dd58a03ea4aaa8046e41a46517adc5b600c81d995f664fe1389d9593",
      },
      {
        path: "/test-only-reviewed-native-build/group-observer",
        realpath: "/test-only-reviewed-native-build/group-observer",
        bytes: 34000,
        sha256: "1560bc933cabbdfc399e8eea8e05eb342dbe54fa4437a94531a7b3240cac5d91",
      },
    ],
    cleanup: { cleaned: true },
  },
  inspection: {
    schemaVersion: 1,
    observerExecuted: false,
    passed: true,
    failures: [],
    artifacts: [
      {
        path: "/test-only-reviewed-native-build/observer",
        realpath: "/test-only-reviewed-native-build/observer",
        bytes: 62840,
        sha256: "d9fd1843dd58a03ea4aaa8046e41a46517adc5b600c81d995f664fe1389d9593",
        architecture: "arm64",
        minimumMacOS: "12.0",
        sdkVersion: "26.5",
        dependencies: [
          { path: "/usr/lib/libSystem.B.dylib", weak: false },
          { path: "/usr/lib/libc++.1.dylib", weak: false },
          { path: "/usr/lib/swift/libswiftCore.dylib", weak: false },
          { path: "/usr/lib/swift/libswiftDarwin.dylib", weak: true },
        ],
        rpaths: ["/usr/lib/swift"],
        inspectionStdoutSha256: [
          "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
          "9ddadf1862dd8beb7b45912e96e314b947ae7aff74e4c7e1ad4322640d1bb8d9",
          "1af38e6c53ebe56783c33c32fc2cd65f85364469c8b00b5d8642d804e720596b",
        ],
      },
      {
        path: "/test-only-reviewed-native-build/group-observer",
        realpath: "/test-only-reviewed-native-build/group-observer",
        bytes: 34000,
        sha256: "1560bc933cabbdfc399e8eea8e05eb342dbe54fa4437a94531a7b3240cac5d91",
        architecture: "arm64",
        minimumMacOS: "12.0",
        sdkVersion: "26.5",
        dependencies: [{ path: "/usr/lib/libSystem.B.dylib", weak: false }],
        rpaths: [],
        inspectionStdoutSha256: [
          "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
          "26e9c14fb9cea618247ba56209c1c3d116a39efdfabd9bde73f04fd78c2112d7",
          "d83a10c2ee94094ae634cb616f798fc5341835f2c0cfacb438a2dc40ae23ca0a",
        ],
      },
    ],
    reports: [
      {
        role: "observer",
        tool: "lipo",
        stdoutBytes: 6,
        stdoutSha256: "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
      },
      {
        role: "observer",
        tool: "vtool",
        stdoutBytes: 207,
        stdoutSha256: "9ddadf1862dd8beb7b45912e96e314b947ae7aff74e4c7e1ad4322640d1bb8d9",
      },
      {
        role: "observer",
        tool: "otool",
        stdoutBytes: 7851,
        stdoutSha256: "1af38e6c53ebe56783c33c32fc2cd65f85364469c8b00b5d8642d804e720596b",
      },
      {
        role: "group-observer",
        tool: "lipo",
        stdoutBytes: 6,
        stdoutSha256: "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
      },
      {
        role: "group-observer",
        tool: "vtool",
        stdoutBytes: 213,
        stdoutSha256: "26e9c14fb9cea618247ba56209c1c3d116a39efdfabd9bde73f04fd78c2112d7",
      },
      {
        role: "group-observer",
        tool: "otool",
        stdoutBytes: 3773,
        stdoutSha256: "d83a10c2ee94094ae634cb616f798fc5341835f2c0cfacb438a2dc40ae23ca0a",
      },
    ],
    resources: [
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
      { captured: true, closed: true, failed: false, code: 0, signal: null },
    ],
    cleanup: { cleaned: true },
  },
  adapter: {
    phase: "inspection",
    cancelled: false,
    attempts: [
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
      { kind: "control", stage: "bound", originalReturned: true },
    ],
    firstFailure: null,
    failures: [],
    allocationReconciled: true,
    resources: [
      {
        kind: "control",
        role: "bridge",
        commandClass: "compiler",
        specSha256: "22c492a741da3c3100be017aa7b26bc64705241afa003ff54d71576b43ff67c7",
        pid: 1000,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutSha256: null,
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "observer",
        commandClass: "compiler",
        specSha256: "b207c054c4d00bc726602a4588a74175b386f53e4b5a6ded7f185a901901b06e",
        pid: 1001,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutSha256: null,
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "group-observer",
        commandClass: "compiler",
        specSha256: "dde11c18ee83fcffee305699e6ecc75be631410f728ca9efbfccb4a69d857233",
        pid: 1002,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutSha256: null,
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "observer",
        commandClass: "inspection",
        specSha256: "50c05165c33614198eefb2e3933cd82f79fa5182330a61a0cbfba750fe39615b",
        pid: 1003,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 6,
        stderrBytes: 0,
        stdoutSha256: "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "observer",
        commandClass: "inspection",
        specSha256: "52d3f1b26e29cedcae7f234b5d7fb653c794fc64fac7b9db94f315b37e9dbf4b",
        pid: 1004,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 207,
        stderrBytes: 0,
        stdoutSha256: "9ddadf1862dd8beb7b45912e96e314b947ae7aff74e4c7e1ad4322640d1bb8d9",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "observer",
        commandClass: "inspection",
        specSha256: "374652804a93f1400607babf9b0fa218112242d37e75db4f9641f104f2ba1523",
        pid: 1005,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 7851,
        stderrBytes: 0,
        stdoutSha256: "1af38e6c53ebe56783c33c32fc2cd65f85364469c8b00b5d8642d804e720596b",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "group-observer",
        commandClass: "inspection",
        specSha256: "6ab14501de5660c41edc2660a618b5edbfba3af8818b6178e83efc5c582e2fdc",
        pid: 1006,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 6,
        stderrBytes: 0,
        stdoutSha256: "c1669e1d8edca98769c37d494b76442a1d6e5ffffd7b4da1fb63aef8ebaf6f01",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "group-observer",
        commandClass: "inspection",
        specSha256: "4fdae0ef90bb1b79d94776ec55452f662a3f0045896922fc4680db8d00ed404c",
        pid: 1007,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 213,
        stderrBytes: 0,
        stdoutSha256: "26e9c14fb9cea618247ba56209c1c3d116a39efdfabd9bde73f04fd78c2112d7",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
      {
        kind: "control",
        role: "group-observer",
        commandClass: "inspection",
        specSha256: "b2e01da53b2a2bcb77477f929c58212d45aa2b41507db7912909a8c271ae0f32",
        pid: 1008,
        captured: true,
        exited: true,
        closed: true,
        failed: false,
        code: 0,
        signal: null,
        stdoutBytes: 3773,
        stderrBytes: 0,
        stdoutSha256: "d83a10c2ee94094ae634cb616f798fc5341835f2c0cfacb438a2dc40ae23ca0a",
        stdoutEnded: true,
        stderrEnded: true,
        ioFault: false,
      },
    ],
  },
  finalCleanup: { cleaned: true },
};
const NATIVE_SOURCE_MANIFEST = {
  schemaVersion: 1,
  sourceOnly: true,
  controllerExecuted: false,
  buildOutputExists: false,
  files: [
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/adapter.test.mjs",
      sha256: "d18ef340ca6791435b9503bca0e887e646c9317e44c223b73aafa3d5608fa4c2",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/contract.mjs",
      sha256: "642d7ea990aed3854d7df596f23b66eeb3225504024447424ba23299e0750fe4",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/design.json",
      sha256: "9f72686f233264d80d014d8746fcf9867f2c5c9c5c46183cbdfb95e9841db29c",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/jsconfig.json",
      sha256: "bd9c854e38dceaf9146f2fec3b8e21c2fe58affd9b21eef03c84c1a1b523c856",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/owned-launch.mjs",
      sha256: "b1410871e1429c0e1efc5bfef3ba0a7af2c125674b1833d9aa60e8ccd0061430",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/package.json",
      sha256: "fd8f72741dd7e85b8651fe8d05992b6d963251a1aad9cbb7c0c094f7ba78d2a5",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-build-actual-r1-source/run.mjs",
      sha256: "7baa6cec2f6c2aba8c2b033041decb9a70bb3eec8e64202cefc7645209bbb4ae",
    },
  ],
  checks: [
    {
      path: "/Users/k/OpenkTest/rea-native-actual-pure-r4.log",
      sha256: "2a927d1e023550498fe380d030130c832c5ace659549d5152f027a98b3a67bf8",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-actual-type-final2.log",
      sha256: "92c8eb18ed55231be39241b09f9f93116dd0494830a3e0e13e127b6f2d745cf4",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-actual-lint-final2.log",
      sha256: "aac52570ad5ac2978d5bada3e47c139e4ade25b6e356db65a2a7dd117ab5584d",
    },
    {
      path: "/Users/k/OpenkTest/rea-native-actual-syntax-final2.log",
      sha256: "0c95262ac0f7c2fa0f63868f4d72ca039aabced0e1572fdbe9ed2dfaee012b4f",
    },
  ],
  hostModule: {
    path: "/Users/k/work/Software-Factory-Core-0791-local-e2e/packages/desktop/scripts/rea-native-build.cjs",
    sha256: "8e58351e788901ac46e1c5fc82683063b6e67dd9f2ce95ea1a50ce8d853ca138",
  },
  registryOrigin: {
    path: "/Users/k/OpenkTest/rea-owned-launch-r2-source/owned-launch.mjs",
    sha256: "b1410871e1429c0e1efc5bfef3ba0a7af2c125674b1833d9aa60e8ccd0061430",
  },
  nativeSourceReceipt: {
    path: "/Users/k/OpenkTest/rea-native-stage1-source-receipt-sol-r1.json",
    sha256: "c921b435039d97c8911176dfac604ea7a48077309877b850d1831bb17f8d242d",
  },
};
function setup(
  mutateNative = () => {},
  io = fs,
  crypto = require("node:crypto"),
  compiler = require("./rea-runtime-binding.cjs"),
  extraFiles = 0,
) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-stage-test-"));
  const baseRoot = path.join(scratch, "base"),
    overlayRoot = path.join(scratch, "overlay"),
    artifactRoot = path.join(scratch, "native"),
    evidenceRoot = path.join(scratch, "evidence");
  const baseBytes = Buffer.from("tiny-source"),
    baseRows = [{ path: "index.js", bytes: baseBytes.length, sha256: hash(baseBytes) }];
  baseRows.push({ path: "a/leaf/first.js", bytes: baseBytes.length, sha256: hash(baseBytes) });
  for (let i = 0; i < extraFiles; i++)
    baseRows.push({
      path: "u-" + i + "/item.js",
      bytes: baseBytes.length,
      sha256: hash(baseBytes),
    });
  const baseManifest = encode({ files: baseRows });
  for (const row of baseRows) put(path.join(baseRoot, row.path), baseBytes);
  put(path.join(baseRoot, "manifest.json"), baseManifest);
  const overlayRows = [
    ...baseRows,
    { path: "manifest.json", bytes: baseManifest.length, sha256: hash(baseManifest) },
  ];
  for (const row of overlayRows)
    put(
      path.join(overlayRoot, "runtime", row.path),
      fs.readFileSync(path.join(baseRoot, row.path)),
    );
  const patches = [
    "JavaScriptApplicationService",
    "JavaScriptArtifactReconstruction",
    "JavaScriptSourceAnalysis",
    "JavaScriptAnalysisWorker",
  ].map((name, i) => ({
    path:
      "node_modules/rea-agents/" +
      [
        "dist/application/javascript/",
        "dist/application/javascript/",
        "dist/artifacts/javascript/",
        "dist/javascript/analysis/",
      ][i] +
      name +
      ".js",
    beforeSha256: hash("before" + i),
    afterSha256: hash("after" + i),
  }));
  const overlayManifest = encode({ files: overlayRows, patches });
  put(path.join(overlayRoot, "overlay-manifest.json"), overlayManifest);
  const fakeBase = Object.freeze({
    ...baseAPI,
    REA_MANIFEST_SHA256: hash(baseManifest),
    validateBundle(root) {
      assert.equal(root, baseRoot);
      return Object.freeze({ files: Object.freeze(baseRows) });
    },
  });
  const fakeOverlay = Object.freeze({
    createOverlayPlan(input) {
      assert.deepEqual(input, { root: baseRoot });
      return Object.freeze({
        upstreamTreeHash: hash(encode(sortRows(overlayRows))),
        overlayTreeHash: hash(encode(sortRows(overlayRows))),
        patches,
      });
    },
    validateOverlay(input) {
      assert.deepEqual(input, { baseDescriptor: { root: baseRoot }, overlayRoot });
      return { files: overlayRows, manifestSha256: hash(overlayManifest), patches };
    },
  });
  // TEST ONLY: history is simulated with tiny inert binary bytes and independently
  // trusted hashes. This cannot prove MachO, compilation, or authentic admission.
  const native = JSON.parse(JSON.stringify(NATIVE_HISTORY));
  const oldRoot = native.plan.buildRoot;
  const moduleSuffix = "/packages/desktop/scripts/rea-native-build.cjs";
  assert(NATIVE_SOURCE_MANIFEST.hostModule.path.endsWith(moduleSuffix));
  const recordedHost = NATIVE_SOURCE_MANIFEST.hostModule.path.slice(0, -moduleSuffix.length);
  // Test data only: rebase the one known source-checkout prefix. Historical
  // OpenkTest harness rows remain metadata and are never opened or rebased.
  function relocate(value) {
    if (typeof value === "string") {
      if (value === oldRoot) return artifactRoot;
      if (value.startsWith(oldRoot + "/")) return artifactRoot + value.slice(oldRoot.length);
      if (value === recordedHost) return HOST;
      if (value.startsWith(recordedHost + "/")) return HOST + value.slice(recordedHost.length);
      return value;
    }
    if (Array.isArray(value)) return value.map(relocate);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relocate(v)]));
    return value;
  }
  const receipt = relocate(native);
  const manifestBytes = encode(relocate(NATIVE_SOURCE_MANIFEST));
  const receiptPath = path.join(evidenceRoot, "receipt.json"),
    sourceManifestPath = path.join(evidenceRoot, "source-manifest.json");
  put(sourceManifestPath, manifestBytes);
  receipt.sourceManifestSha256 = hash(manifestBytes);
  for (const [i, name] of ["observer", "group-observer"].entries()) {
    const bytes = Buffer.from("inert-test-" + name),
      file = path.join(artifactRoot, name);
    put(file, bytes);
    Object.assign(receipt.build.outputs[i], {
      path: file,
      realpath: file,
      bytes: bytes.length,
      sha256: hash(bytes),
    });
    Object.assign(receipt.inspection.artifacts[i], receipt.build.outputs[i]);
  }
  mutateNative(receipt);
  const receiptBytes = encode(receipt);
  put(receiptPath, receiptBytes);
  let now = 1,
    aborted = false;
  const clock = {
    originalEnd: 100000,
    now: () => now,
    wait: async (original) => original,
    aborted: () => aborted,
  };
  const input = {
    baseRoot,
    overlayRoot,
    runnerRoot: path.join(HOST, "packages/desktop/rea-runtime"),
    nativeEvidence: {
      receiptPath,
      expectedReceiptSha256: hash(receiptBytes),
      sourceManifestPath,
      expectedSourceManifestSha256: hash(manifestBytes),
      artifactRoot,
    },
    productName: "StageFixture",
    teamId: "STAGETEST",
  };
  const selected = realm(fakeBase, fakeOverlay, io, crypto, compiler);
  return {
    scratch,
    input,
    clock,
    selected,
    fakeBase,
    fakeOverlay,
    expired() {
      now = 100000;
    },
    cancel() {
      aborted = true;
    },
    clean() {
      fs.rmSync(scratch, { recursive: true, force: true });
    },
  };
}
async function binding(f, sources, compiler = { createBindingBuildPlan, executeBindingBuild }) {
  const output = path.join(f.scratch, "compiler-parent", "binding");
  fs.mkdirSync(path.dirname(output), { mode: 0o700 });
  const plan = compiler.createBindingBuildPlan(
    { freshOutputRoot: output, buildExpectations: sources.buildExpectations },
    f.clock,
  );
  const sourceFiles = [
    "packages/desktop/rea-attestation/binding.mjs",
    "packages/desktop/rea-attestation/binding-core.mjs",
    "packages/desktop/rea-attestation/expectations.mjs",
    "packages/desktop/rea-attestation/signatures.mjs",
    "packages/desktop/rea-attestation/entitlements.mjs",
    "packages/desktop/src/daemon/rea-runtime.ts",
    "packages/desktop/rea-runtime/protocol.mjs",
    ...["conventions.js", "dom-parser.js", "dom.js", "entities.js", "index.js", "sax.js"].map(
      (name) => "node_modules/@xmldom/xmldom/lib/" + name,
    ),
  ];
  const result = await compiler.executeBindingBuild(plan, {
    async build(options) {
      const bytes = Buffer.from(
        "export const bindingVersion='fixture'; export function createSession(){} export function createParentSession(){}\n",
      );
      const rows = Object.fromEntries(
        sourceFiles.map((name) => [
          name,
          { bytes: fs.statSync(path.join(HOST, name)).size, imports: [], format: "esm" },
        ]),
      );
      return {
        errors: [],
        warnings: [],
        outputFiles: [{ path: options.outfile, contents: bytes }],
        metafile: {
          inputs: rows,
          outputs: {
            [path.relative(options.absWorkingDir, options.outfile)]: {
              bytes: bytes.length,
              inputs: Object.fromEntries(sourceFiles.map((name) => [name, { bytesInOutput: 1 }])),
              imports: [
                ...Array(4).fill("node:assert/strict"),
                ...Array(4).fill("node:crypto"),
                ...Array(3).fill("node:path"),
                "node:fs",
                "node:fs/promises",
              ].map((name) => ({ path: name, kind: "import-statement", external: true })),
              exports: ["bindingVersion", "createParentSession", "createSession"],
              entryPoint: sourceFiles[0],
            },
          },
        },
      };
    },
    async stop() {},
  });
  assert.equal(result.state, "built");
  return result.descriptor;
}

const api = require("./rea-runtime-stage.cjs");
test("stage authority cannot be reconstructed from a JSON plan", () => {
  assert.throws(() => api.stageRuntime({ schemaVersion: 1, kind: "rea-runtime-stage-plan-v1" }));
});

test("simulated admission uses actual staging mapping and canonical inventory with seventeen runner rows", async () => {
  const f = setup();
  try {
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
    assert.equal(sources.admitted, true);
    const built = await binding(f, sources),
      output = path.join(f.scratch, "stage");
    const plan = f.selected.createRuntimeStagePlan(
      { sources, binding: built, freshStageRoot: output },
      f.clock,
    );
    assert.equal(plan.admitted, true);
    const result = f.selected.stageRuntime(plan);
    assert.equal(result.state, "staged_unsealed");
    const d = result.descriptor;
    assert.equal(d.inventoryDraftSha256, inventoryDigest(d.inventoryDraft));
    assert.equal(d.inventoryDraft.filter((row) => row.path.startsWith("runner-v1/")).length, 17);
    assert(d.inventoryDraft.some((row) => row.path === "base/manifest.json"));
    assert(d.inventoryDraft.some((row) => row.path === "overlay-v1/runtime/manifest.json"));
    assert(d.inventoryDraft.some((row) => row.path === "overlay-v1/manifest.json"));
    assert.equal(
      d.inventoryDraft.filter((row) => row.path.startsWith("runtime-binding-v1/")).length,
      2,
    );
    assert.equal(d.inventoryDraft.filter((row) => row.path.startsWith("native/")).length, 2);
    assert.equal(fs.existsSync(path.join(output, "runtime-manifest.json")), false);
    assert(Object.isFrozen(d) && Object.isFrozen(d.nativeEvidence.roles[0].buildMetadata));
    assert.throws(() => f.selected.stageRuntime(plan));
    assert.throws(() =>
      api.createRuntimeStagePlan(
        { sources, binding: built, freshStageRoot: path.join(f.scratch, "other") },
        f.clock,
      ),
    );
  } finally {
    f.clean();
  }
});
function refused(f, sources) {
  const plan = f.selected.createRuntimeStagePlan(
    { sources, binding: {}, freshStageRoot: path.join(f.scratch, "refused") },
    f.clock,
  );
  return f.selected.stageRuntime(plan);
}
test("closed native parser rejects source, policy, role, vector, evidence and original mismatches without copying", () => {
  const changes = [
    (r) => {
      r.plan.steps[0].args.push("UNREVIEWED");
    },
    (r) => {
      r.plan.bindings[0].sha256 = "0".repeat(64);
    },
    (r) => {
      r.bindings[0].sha256 = "0".repeat(64);
    },
    (r) => {
      r.inspection.artifacts[0].dependencies = [];
    },
    (r) => {
      r.inspection.artifacts[0].sha256 = "0".repeat(64);
    },
    (r) => {
      r.inspection.reports[0].tool = "other";
    },
    (r) => {
      r.adapter.resources[0].exited = false;
    },
    (r) => {
      r.adapter.resources[0].signal = "SECRET_SIGNAL";
    },
    (r) => {
      r.adapter.attempts[0].originalReturned = false;
    },
    (r) => {
      r.finalCleanup.cleaned = false;
    },
  ];
  for (const mutate of changes) {
    const f = setup(mutate);
    try {
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
      assert.equal(sources.admitted, false);
      const result = refused(f, sources);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.filesCopied, 0);
      assert(!JSON.stringify(result).includes("SECRET"));
      assert(!fs.existsSync(path.join(f.scratch, "refused")));
    } finally {
      f.clean();
    }
  }
});
test("native source manifest has exact actual shape and hostModule binding; referenced receipt is never opened", () => {
  for (const mutate of [
    (m) => {
      m.hostModule.sha256 = "0".repeat(64);
    },
    (m) => {
      delete m.nativeSourceReceipt;
    },
    (m) => {
      m.extra = true;
    },
    (m) => {
      m.files[0].path = path.join(path.dirname(m.files[0].path), "wrong.mjs");
    },
    (m) => {
      m.files[0].sha256 = "NOT_A_HASH";
    },
    (m) => {
      m.files[0].extra = true;
    },
    (m) => {
      m.files[1].path = "/different-historical-parent/contract.mjs";
    },
    (m) => {
      m.files[4].sha256 = "0".repeat(64);
    },
    (m) => {
      m.files = m.files.toReversed();
    },
  ]) {
    const f = setup();
    try {
      const file = f.input.nativeEvidence.sourceManifestPath,
        m = JSON.parse(fs.readFileSync(file, "utf8"));
      mutate(m);
      const bytes = encode(m);
      fs.writeFileSync(file, bytes);
      f.input.nativeEvidence.expectedSourceManifestSha256 = hash(bytes);
      const rfile = f.input.nativeEvidence.receiptPath,
        receipt = JSON.parse(fs.readFileSync(rfile, "utf8"));
      receipt.sourceManifestSha256 = hash(bytes);
      const raw = encode(receipt);
      fs.writeFileSync(rfile, raw);
      f.input.nativeEvidence.expectedReceiptSha256 = hash(raw);
      assert.equal(f.selected.inspectRuntimeSources(f.input, f.clock).admitted, false);
    } finally {
      f.clean();
    }
  }
});
test("whole evidence hash mismatch and symlink/hardlink source rows refuse admission", () => {
  for (const kind of ["hash", "symlink", "hardlink"]) {
    const f = setup();
    try {
      if (kind === "hash") f.input.nativeEvidence.expectedReceiptSha256 = "0".repeat(64);
      else {
        const file = path.join(f.input.baseRoot, "index.js"),
          other = path.join(f.scratch, "other");
        fs.renameSync(file, other);
        if (kind === "symlink") fs.symlinkSync(other, file);
        else fs.linkSync(other, file);
      }
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
      assert.equal(sources.admitted, false);
      assert.equal(refused(f, sources).receipt.filesCopied, 0);
    } finally {
      f.clean();
    }
  }
});
test("stage must remain outside retained compiler output parent and does not alter that parent", async () => {
  const f = setup();
  try {
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
      built = await binding(f, sources),
      output = path.join(f.scratch, "compiler-parent", "stage");
    const plan = f.selected.createRuntimeStagePlan(
      { sources, binding: built, freshStageRoot: output },
      f.clock,
    );
    assert.equal(plan.admitted, false);
    assert.equal(f.selected.stageRuntime(plan).state, "failed");
    assert(!fs.existsSync(output));
  } finally {
    f.clean();
  }
});
test("expired/cancelled source admission and post-plan cancellation never acquire output", async () => {
  for (const mode of ["early-expired", "early-cancelled", "planned-cancelled"]) {
    const f = setup();
    try {
      if (mode === "early-expired") f.expired();
      if (mode === "early-cancelled") f.cancel();
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
      if (mode !== "planned-cancelled") {
        assert.equal(sources.admitted, false);
        assert.equal(refused(f, sources).receipt.filesCopied, 0);
        continue;
      }
      const built = await binding(f, sources),
        output = path.join(f.scratch, "stage"),
        plan = f.selected.createRuntimeStagePlan(
          { sources, binding: built, freshStageRoot: output },
          f.clock,
        );
      assert(plan.admitted);
      f.cancel();
      const result = f.selected.stageRuntime(plan);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.failure, "cancelled");
      assert(!fs.existsSync(output));
    } finally {
      f.clean();
    }
  }
});
test("base/overlay exception is not an invented clean acquisition result", () => {
  const f = setup();
  try {
    const selected = realm(
      {
        ...f.fakeBase,
        validateBundle() {
          throw Error("SECRET");
        },
      },
      f.fakeOverlay,
    );
    const sources = selected.inspectRuntimeSources(f.input, f.clock);
    assert.equal(sources.admitted, false);
    const plan = selected.createRuntimeStagePlan(
        { sources, binding: {}, freshStageRoot: path.join(f.scratch, "stage") },
        f.clock,
      ),
      result = selected.stageRuntime(plan);
    assert.equal(result.receipt.incomplete, true);
    assert(!JSON.stringify(result).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("source drift after planning and output ancestor swap refuse before destination writes", async () => {
  for (const mode of ["source", "ancestor"]) {
    const f = setup();
    try {
      const parent = path.join(f.scratch, "stage-parent"),
        outside = path.join(f.scratch, "outside");
      fs.mkdirSync(parent);
      fs.mkdirSync(outside);
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
        built = await binding(f, sources),
        output = path.join(parent, "stage"),
        plan = f.selected.createRuntimeStagePlan(
          { sources, binding: built, freshStageRoot: output },
          f.clock,
        );
      assert(plan.admitted);
      if (mode === "source") fs.writeFileSync(path.join(f.input.baseRoot, "index.js"), "changed");
      else {
        fs.renameSync(parent, parent + "-retained");
        fs.symlinkSync(outside, parent);
      }
      const result = f.selected.stageRuntime(plan);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.filesCopied, 0);
      assert.deepEqual(fs.readdirSync(outside), []);
      assert(!fs.existsSync(output));
    } finally {
      f.clean();
    }
  }
});
test("source original close failure remains incomplete and no compiler/stage admission is invented", () => {
  let armed = true;
  const io = {
    ...fs,
    closeSync(fd) {
      fs.closeSync(fd);
      if (armed) {
        armed = false;
        throw Error("SECRET_CLOSE");
      }
    },
  };
  const f = setup(() => {}, io);
  try {
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
    assert.equal(sources.admitted, false);
    const result = refused(f, sources);
    assert.equal(result.receipt.incomplete, true);
    assert.equal(result.receipt.pendingFD, 1);
    assert.equal(result.receipt.filesCopied, 0);
    assert(!JSON.stringify(result).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("partial output close uncertainty is retained and root replacement cannot redirect next write", async () => {
  for (const mode of ["close", "replace"]) {
    let armed = false,
      first = true,
      root,
      outside;
    const files = new Map();
    const io = {
      ...fs,
      openSync(file, ...args) {
        const fd = fs.openSync(file, ...args);
        files.set(fd, file);
        return fd;
      },
      closeSync(fd) {
        const file = files.get(fd);
        fs.closeSync(fd);
        files.delete(fd);
        if (armed && first && file.startsWith(root + path.sep)) {
          first = false;
          if (mode === "close") throw Error("SECRET");
          fs.renameSync(root, root + "-retained");
          fs.symlinkSync(outside, root);
        }
      },
    };
    const f = setup(() => {}, io);
    try {
      root = path.join(f.scratch, "stage");
      outside = path.join(f.scratch, "outside");
      fs.mkdirSync(outside);
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
        built = await binding(f, sources),
        plan = f.selected.createRuntimeStagePlan(
          { sources, binding: built, freshStageRoot: root },
          f.clock,
        );
      assert(plan.admitted);
      armed = true;
      const result = f.selected.stageRuntime(plan);
      assert.equal(result.state, "failed");
      assert(fs.existsSync(root));
      assert.deepEqual(fs.readdirSync(outside), []);
      if (mode === "close") {
        assert.equal(result.receipt.incomplete, true);
        assert.equal(result.receipt.pendingFD, 1);
      }
      assert(!JSON.stringify(result).includes("SECRET"));
    } finally {
      f.clean();
    }
  }
});
test("canonical native metadata equals reviewed worked encoding and does not inherit receipt object key order", () => {
  const f = setup((receipt) => {
    for (const step of receipt.plan.steps)
      step.env = Object.fromEntries(Object.entries(step.env).toReversed());
  });
  try {
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
    assert(sources.admitted);
    assert.deepEqual(sources.buildExpectations.native, [
      {
        role: "identity",
        sourceTreeSha256: "076b64d1cd1beaa148f824e9a46c3065ecea1a61e09d389bdfed11ce8a707541",
        buildMetadataSha256: "392370337823d99f4d7e24d72090c1298f9a1c64d4ace558b8a98fc5112865e4",
      },
      {
        role: "group",
        sourceTreeSha256: "b811daea86cfce269a4f1dff6214ac2fc7dd0b96a9a478dc96e78f4e08f65705",
        buildMetadataSha256: "335e4a298a4d709bdb6bb0571d7bb9b4bbf0129177d10a142b1d896bb0c59cfe",
      },
    ]);
  } finally {
    f.clean();
  }
});
test("production realm never consumes simulated base admission or a reconstructed sources token", () => {
  const f = setup();
  try {
    const real = api.inspectRuntimeSources(f.input, f.clock);
    assert.equal(real.admitted, false);
    const synthetic = f.selected.inspectRuntimeSources(f.input, f.clock);
    assert(synthetic.admitted);
    assert.throws(() =>
      f.selected.createRuntimeStagePlan(
        {
          sources: JSON.parse(JSON.stringify(synthetic)),
          binding: {},
          freshStageRoot: path.join(f.scratch, "forged"),
        },
        f.clock,
      ),
    );
  } finally {
    f.clean();
  }
});
test("consumed caller primitives are snapshotted before IO", () => {
  let mutate = () => {};
  const io = {
    ...fs,
    closeSync(fd) {
      fs.closeSync(fd);
      mutate();
    },
  };
  const f = setup(() => {}, io);
  try {
    mutate = () => {
      f.input.productName = "Changed";
      f.input.nativeEvidence.expectedReceiptSha256 = "0".repeat(64);
      mutate = () => {};
    };
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
    assert(sources.admitted);
    assert.equal(sources.buildExpectations.productName, "StageFixture");
    assert(Object.isFrozen(sources.buildExpectations.native[0]));
  } finally {
    f.clean();
  }
});
test("expiry during final staged-tree verification cannot issue a descriptor", async () => {
  let root,
    armed = false,
    expire = () => {};
  const io = {
    ...fs,
    readdirSync(directory, ...args) {
      const result = fs.readdirSync(directory, ...args);
      if (armed && directory === root) expire();
      return result;
    },
  };
  const f = setup(() => {}, io);
  try {
    root = path.join(f.scratch, "stage");
    expire = () => f.expired();
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
      built = await binding(f, sources),
      plan = f.selected.createRuntimeStagePlan(
        { sources, binding: built, freshStageRoot: root },
        f.clock,
      );
    assert(plan.admitted);
    armed = true;
    const result = f.selected.stageRuntime(plan);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.failure, "deadline");
    assert.equal(result.descriptor, undefined);
    assert(result.receipt.filesCopied > 0);
    assert(!fs.existsSync(path.join(root, "runtime-manifest.json")));
  } finally {
    f.clean();
  }
});

// TEST ONLY clock observer delegates actual hash bytes/receiver/result unchanged.
// No cryptographic acceptance is substituted and no global object is patched.
function finalProofClockObserver(action) {
  const actual = require("node:crypto");
  return {
    ...actual,
    createHash(...args) {
      const original = Reflect.apply(actual.createHash, actual, args);
      const update = original.update,
        digest = original.digest;
      let finalProof = false;
      original.update = function (bytes, ...rest) {
        if (
          Buffer.isBuffer(bytes) &&
          bytes.includes(Buffer.from('"kind":"rea-stage-source-proof-v1"'))
        )
          finalProof = true;
        return Reflect.apply(update, original, [bytes, ...rest]);
      };
      original.digest = function (...rest) {
        const value = Reflect.apply(digest, original, rest);
        if (finalProof) action();
        return value;
      };
      return original;
    },
  };
}
for (const mode of ["deadline", "cancelled"])
  test("source authority refuses " + mode + " during final proof digest", () => {
    let transition = () => {};
    const f = setup(
      () => {},
      fs,
      finalProofClockObserver(() => transition()),
    );
    try {
      transition = () => (mode === "deadline" ? f.expired() : f.cancel());
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
      assert.equal(sources.admitted, false);
      assert.equal(sources.buildExpectations, null);
      assert.equal(sources.sourceProofSha256, null);
      const result = refused(f, sources);
      assert.equal(result.receipt.failure, mode);
      assert.equal(result.receipt.filesCopied, 0);
      assert(!fs.existsSync(path.join(f.scratch, "refused")));
    } finally {
      f.clean();
    }
  });
// Uses the UNCHANGED actual compiler with a local FS fault port. Its original
// private descriptor realm is shared with the stager; no describe stub/grant.
function compilerRealm(io) {
  const filename = path.join(__dirname, "rea-runtime-binding.cjs"),
    module = { exports: {} };
  const construct = vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){\n" +
      fs.readFileSync(filename, "utf8") +
      "\n})",
    { filename },
  );
  construct(
    (name) => (name === "node:fs" ? io : require(name)),
    module,
    module.exports,
    filename,
    __dirname,
  );
  return module.exports;
}
test("actual borrowed compiler close uncertainty is retained at all three describe boundaries", async () => {
  for (const phase of ["plan", "pre-copy", "post-copy"]) {
    let armed = false,
      once = false,
      root;
    const opened = new Map();
    const compilerIO = {
      ...fs,
      openSync(file, ...args) {
        const fd = fs.openSync(file, ...args);
        opened.set(fd, file);
        return fd;
      },
      closeSync(fd) {
        const file = opened.get(fd);
        fs.closeSync(fd);
        opened.delete(fd);
        if (armed && !once && file.startsWith(HOST + path.sep)) {
          once = true;
          throw Error("SECRET_BORROWED_CLOSE");
        }
      },
    };
    const compiler = compilerRealm(compilerIO);
    const stageIO = {
      ...fs,
      readdirSync(directory, ...args) {
        const value = fs.readdirSync(directory, ...args);
        if (phase === "post-copy" && directory === root) armed = true;
        return value;
      },
    };
    const f = setup(() => {}, stageIO, require("node:crypto"), compiler);
    try {
      root = path.join(f.scratch, "stage");
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
        built = await binding(f, sources, compiler);
      if (phase === "plan") armed = true;
      const plan = f.selected.createRuntimeStagePlan(
        { sources, binding: built, freshStageRoot: root },
        f.clock,
      );
      if (phase === "pre-copy") armed = true;
      const result = f.selected.stageRuntime(plan);
      assert(once);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.incomplete, true);
      assert.equal(result.receipt.pendingFD, 0);
      assert(!JSON.stringify(result).includes("SECRET"));
      assert.throws(() => f.selected.stageRuntime(plan));
    } finally {
      f.clean();
    }
  }
});
test("late target acquisition cost does not grow with unrelated retained output directories", async () => {
  const observations = [];
  for (const extra of [0, 8]) {
    let root,
      armed = false,
      count = 0,
      observed = null,
      source;
    const io = {
      ...fs,
      lstatSync(file, ...args) {
        if (armed && file === path.join(root, "base")) count++;
        return fs.lstatSync(file, ...args);
      },
      openSync(file, ...args) {
        if (
          file === source &&
          root &&
          fs.existsSync(path.join(root, "base")) &&
          observed === null
        ) {
          armed = true;
          count = 0;
        }
        if (file === path.join(root, "runtime-binding-v1/binding.mjs")) {
          observed = count;
          armed = false;
        }
        return fs.openSync(file, ...args);
      },
    };
    const f = setup(
      () => {},
      io,
      require("node:crypto"),
      require("./rea-runtime-binding.cjs"),
      extra,
    );
    try {
      root = path.join(f.scratch, "stage");
      source = path.join(f.scratch, "compiler-parent/binding/binding.mjs");
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
        built = await binding(f, sources),
        plan = f.selected.createRuntimeStagePlan(
          { sources, binding: built, freshStageRoot: root },
          f.clock,
        );
      assert.equal(f.selected.stageRuntime(plan).state, "staged_unsealed");
      assert.notEqual(observed, null);
      observations.push(observed);
    } finally {
      f.clean();
    }
  }
  assert.equal(observations[1], observations[0]);
});
test("an unrelated replaced directory is refused by final identity sweep despite identical final bytes", async () => {
  let root,
    retained,
    changed = false;
  const io = {
    ...fs,
    openSync(file, ...args) {
      if (!changed && file === path.join(root, "native/darwin-arm64/group-observer")) {
        changed = true;
        const directory = path.join(root, "base/a/leaf");
        fs.renameSync(directory, path.join(retained, "leaf"));
        fs.mkdirSync(directory);
        fs.copyFileSync(path.join(retained, "leaf/first.js"), path.join(directory, "first.js"));
      }
      return fs.openSync(file, ...args);
    },
  };
  const f = setup(() => {}, io);
  try {
    root = path.join(f.scratch, "stage");
    retained = path.join(f.scratch, "retained");
    fs.mkdirSync(retained);
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
      built = await binding(f, sources),
      plan = f.selected.createRuntimeStagePlan(
        { sources, binding: built, freshStageRoot: root },
        f.clock,
      );
    const result = f.selected.stageRuntime(plan);
    assert(changed);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.phase, "verify");
    assert(result.receipt.filesCopied > 2);
  } finally {
    f.clean();
  }
});
test("changed recorded TARGET ancestry never receives the next write and unrecorded directories are not adopted", async () => {
  for (const mode of ["target-symlink", "unrecorded"]) {
    let root,
      outside,
      retained,
      armed = false,
      changed = false;
    const files = new Map();
    const io = {
      ...fs,
      openSync(file, ...args) {
        const fd = fs.openSync(file, ...args);
        files.set(fd, file);
        return fd;
      },
      closeSync(fd) {
        const file = files.get(fd);
        fs.closeSync(fd);
        files.delete(fd);
        if (
          mode === "target-symlink" &&
          armed &&
          !changed &&
          file === path.join(HOST, "packages/desktop/rea-runtime/reviewed/cf-metadata.mjs") &&
          fs.existsSync(path.join(root, "runner-v1/reviewed/binding.mjs"))
        ) {
          changed = true;
          const target = path.join(root, "runner-v1/reviewed");
          fs.renameSync(target, path.join(retained, "reviewed"));
          fs.symlinkSync(outside, target);
        }
      },
      mkdirSync(directory, ...args) {
        const value = fs.mkdirSync(directory, ...args);
        if (mode === "unrecorded" && armed && directory === root) {
          changed = true;
          fs.mkdirSync(path.join(root, "base"));
        }
        return value;
      },
    };
    const f = setup(() => {}, io);
    try {
      root = path.join(f.scratch, "stage");
      outside = path.join(f.scratch, "outside");
      retained = path.join(f.scratch, "retained");
      fs.mkdirSync(outside);
      fs.mkdirSync(retained);
      const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
        built = await binding(f, sources),
        plan = f.selected.createRuntimeStagePlan(
          { sources, binding: built, freshStageRoot: root },
          f.clock,
        );
      assert(plan.admitted);
      armed = true;
      const result = f.selected.stageRuntime(plan);
      assert(changed);
      assert.equal(result.state, "failed");
      assert.deepEqual(fs.readdirSync(outside), []);
      assert.equal(result.descriptor, undefined);
      if (mode === "unrecorded") assert.equal(result.receipt.filesCopied, 0);
    } finally {
      f.clean();
    }
  }
});
test("final output hashes reject content drift that leaves directory entries unchanged", async () => {
  let root,
    source,
    changed = false,
    armed = false;
  const files = new Map();
  const io = {
    ...fs,
    openSync(file, ...args) {
      const fd = fs.openSync(file, ...args);
      files.set(fd, file);
      return fd;
    },
    closeSync(fd) {
      const file = files.get(fd);
      fs.closeSync(fd);
      files.delete(fd);
      if (armed && !changed && file === source && fs.existsSync(path.join(root, "base/index.js"))) {
        changed = true;
        const target = path.join(root, "base/index.js"),
          before = fs.readFileSync(target);
        fs.writeFileSync(target, Buffer.alloc(before.length, 120));
      }
    },
  };
  const f = setup(() => {}, io);
  try {
    root = path.join(f.scratch, "stage");
    source = path.join(f.scratch, "compiler-parent/binding/binding.mjs");
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
      built = await binding(f, sources),
      plan = f.selected.createRuntimeStagePlan(
        { sources, binding: built, freshStageRoot: root },
        f.clock,
      );
    assert(plan.admitted);
    armed = true;
    const result = f.selected.stageRuntime(plan);
    assert(changed);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.phase, "verify");
    assert.equal(result.descriptor, undefined);
  } finally {
    f.clean();
  }
});

async function stagedFixture(f, compiler) {
  const sources = f.selected.inspectRuntimeSources(f.input, f.clock);
  const built = await binding(f, sources, compiler);
  const plan = f.selected.createRuntimeStagePlan(
    { sources, binding: built, freshStageRoot: path.join(f.scratch, "stage") },
    f.clock,
  );
  const result = f.selected.stageRuntime(plan);
  assert.equal(result.state, "staged_unsealed");
  return result.descriptor;
}
test("consumer authenticates same-instance stage once and returns deeply frozen baseline", async () => {
  let reads = 0;
  const f = setup(() => {}, {
    ...fs,
    openSync(...args) {
      reads++;
      return fs.openSync(...args);
    },
  });
  try {
    const descriptor = await stagedFixture(f);
    assert.throws(() =>
      f.selected.consumeRuntimeStage(JSON.parse(JSON.stringify(descriptor)), f.clock),
    );
    assert.throws(() => f.selected.consumeRuntimeStage(descriptor, { ...f.clock }));
    const result = f.selected.consumeRuntimeStage(descriptor, f.clock);
    assert.equal(result.state, "consumed");
    assert.deepEqual(result.baseline, descriptor);
    assert(Object.isFrozen(result) && Object.isFrozen(result.baseline.inventoryDraft[0]));
    const before = reads;
    assert.throws(() => f.selected.consumeRuntimeStage(descriptor, f.clock));
    assert.equal(reads, before);
  } finally {
    f.clean();
  }
});
for (const mode of ["content", "extra", "deadline", "cancelled"])
  test("consumer refuses staged " + mode + " without baseline", async () => {
    const f = setup();
    try {
      const descriptor = await stagedFixture(f);
      if (mode === "content")
        fs.writeFileSync(path.join(descriptor.stageRoot, "base/index.js"), "changed");
      if (mode === "extra") fs.writeFileSync(path.join(descriptor.stageRoot, "extra"), "extra");
      if (mode === "deadline") f.expired();
      if (mode === "cancelled") f.cancel();
      const result = f.selected.consumeRuntimeStage(descriptor, f.clock);
      assert.equal(result.state, "failed");
      assert.equal(result.baseline, undefined);
    } finally {
      f.clean();
    }
  });
for (const mode of ["deadline", "cancelled"])
  test("consumer final proof fence refuses " + mode, async () => {
    let armed = false,
      f;
    const crypto = finalProofClockObserver(() => {
      if (armed) {
        if (mode === "deadline") f.expired();
        else f.cancel();
      }
    });
    f = setup(() => {}, fs, crypto);
    try {
      const descriptor = await stagedFixture(f);
      armed = true;
      const result = f.selected.consumeRuntimeStage(descriptor, f.clock);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.failure, mode);
      assert.equal(result.baseline, undefined);
    } finally {
      f.clean();
    }
  });
test("consumer retains actual borrowed compiler close uncertainty and refuses retry", async () => {
  let armed = false,
    faulted = false;
  const compiler = compilerRealm({
    ...fs,
    closeSync(fd) {
      fs.closeSync(fd);
      if (armed && !faulted) {
        faulted = true;
        throw Error("SECRET_CONSUMER_CLOSE");
      }
    },
  });
  const f = setup(() => {}, fs, require("node:crypto"), compiler);
  try {
    const descriptor = await stagedFixture(f, compiler);
    armed = true;
    const result = f.selected.consumeRuntimeStage(descriptor, f.clock);
    assert(faulted);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.incomplete, true);
    assert(!JSON.stringify(result).includes("SECRET"));
    const repeated = f.selected.consumeRuntimeStage(descriptor, f.clock);
    assert.equal(repeated.state, "failed");
    assert.equal(repeated.receipt.incomplete, true);
  } finally {
    f.clean();
  }
});

test("failed stage verification reports fixed tree check without raw exception", async () => {
  let root;
  const io = {
    ...fs,
    readdirSync(file, ...args) {
      if (file === root) throw Error("PRIVATE_STAGE_SENTINEL");
      return fs.readdirSync(file, ...args);
    },
  };
  const f = setup(() => {}, io);
  try {
    const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
      built = await binding(f, sources);
    root = path.join(f.scratch, "stage");
    const plan = f.selected.createRuntimeStagePlan(
      { sources, binding: built, freshStageRoot: root },
      f.clock,
    );
    assert(plan.admitted);
    const result = f.selected.stageRuntime(plan);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.phase, "verify");
    assert.equal(result.receipt.check, "tree");
    assert.equal(result.receipt.failure, "io");
    assert(result.receipt.filesCopied > 0);
    assert.equal(result.receipt.pendingFD, 0);
    assert(!JSON.stringify(result).includes("PRIVATE_STAGE_SENTINEL"));
  } finally {
    f.clean();
  }
});
