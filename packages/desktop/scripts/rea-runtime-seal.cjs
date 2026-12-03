// Inert build-only orchestration. No hooks, runtime availability, or publication.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { consumeRuntimeStage } = require("./rea-runtime-stage.cjs");
const { captureNestedSeal, compareNestedSeal } = require("./rea-nested-seal.cjs");
const { canonicalEntitlements } = require("../rea-attestation/entitlements.mjs");
const { recognizeRootPolicy } = require("../rea-attestation/root-policy.mjs");
const { parseManifest, inventoryDigest, LIMITS } = require("../rea-runtime/protocol.mjs");
const leases = new WeakMap();
const TEAM = "W9YFTLP24W",
  IDENTIFIER = "app.openfactory.desktop",
  PRODUCT = "open-Factory";
const APPLE = `anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`;
const VERIFY = "--test-requirement==" + APPLE;
const NATIVE = ["native/darwin-arm64/observer", "native/darwin-arm64/group-observer"];
const POLICIES = [
  [
    path.resolve(__dirname, "../signing/entitlements.mac.plist"),
    "179cbf045ad6a3b8cf3491868a18102790aac936f57b047a937817d7c96b25ee",
  ],
  [
    path.resolve(__dirname, "../signing/entitlements.mac.inherit.plist"),
    "179cbf045ad6a3b8cf3491868a18102790aac936f57b047a937817d7c96b25ee",
  ],
  [
    path.resolve(__dirname, "../native/rea/entitlements.rea.native.plist"),
    "97704a8960b4facceef54397a08fb5d0a456247c3627359215aa2a27df22656c",
  ],
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const metadata = (st) => [
  st.dev,
  st.ino,
  st.mode,
  st.uid,
  st.nlink,
  st.size,
  st.mtimeMs,
  st.ctimeMs,
];
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function need(ok) {
  assert(ok);
}
function fail(s, code, incomplete = false) {
  s.failure ??= code;
  s.incomplete ||= incomplete || s.fds.size > 0;
  throw Error("seal-refused");
}
function fence(s, work = false) {
  const now = Reflect.apply(s.now, s.clock, []);
  if (!(now < (work ? s.workEnd : s.end))) fail(s, "deadline");
  if (Reflect.apply(s.aborted, s.clock, [])) fail(s, "cancelled");
  need(!s.failure && !s.incomplete);
}
function io(s, operation) {
  fence(s);
  const value = operation();
  fence(s);
  return value;
}
function bounded(s, original, limit) {
  const admitted = Reflect.apply(s.now, s.clock, []) < limit;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("seal-deadline")),
      Math.max(1, limit - Reflect.apply(s.now, s.clock, [])),
    );
    void original.then(
      (value) => {
        clearTimeout(timer);
        if (admitted && Reflect.apply(s.now, s.clock, []) < limit) resolve(value);
        else reject(Error("seal-deadline"));
        return undefined;
      },
      () => {
        clearTimeout(timer);
        reject(Error("seal-operation"));
      },
    );
  });
}
function data(value, names) {
  need(value && Object.getPrototypeOf(value) === Object.prototype);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  need(equal(Reflect.ownKeys(descriptors).sort(), [...names].sort()));
  const result = {};
  for (const name of names) {
    need("value" in descriptors[name]);
    result[name] = descriptors[name].value;
  }
  return result;
}
function canonical(s, directory, remember = true) {
  need(path.isAbsolute(directory) && path.resolve(directory) === directory);
  let current = path.parse(directory).root;
  for (const name of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    const st = io(s, () => fs.lstatSync(current));
    need(st.isDirectory() && !st.isSymbolicLink());
    const identity = [st.dev, st.ino, st.mode, st.uid],
      old = s.directories.get(current);
    if (old) need(equal(old, identity));
    else if (remember) s.directories.set(current, identity);
  }
  const st = io(s, () => fs.lstatSync(directory));
  need(st.uid === process.getuid());
  return st;
}
function parents(s, file) {
  canonical(s, path.dirname(file));
}
function read(s, file, cap = 268435456, retain = false) {
  parents(s, file);
  const before = io(s, () => fs.lstatSync(file));
  need(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.nlink === 1 &&
      before.uid === process.getuid() &&
      Number.isSafeInteger(before.size) &&
      before.size >= 0 &&
      before.size <= cap,
  );
  // Allocate pure hash/chunk state before acquiring an FD. Any failure here
  // has no descriptor to strand outside the mandatory close transaction.
  const h = createHash("sha256"),
    chunks = [];
  let offset = 0,
    fd;
  try {
    fence(s);
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    fail(s, "inventory_drift", true);
  }
  s.fds.add(fd);
  try {
    need(equal(metadata(before), metadata(io(s, () => fs.fstatSync(fd)))));
    const buffer = Buffer.alloc(1048576);
    while (offset < before.size) {
      fence(s);
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      need(n > 0);
      fence(s);
      const bytes = buffer.subarray(0, n);
      h.update(bytes);
      if (retain) chunks.push(Buffer.from(bytes));
      offset += n;
    }
    need(io(s, () => fs.readSync(fd, buffer, 0, 1, offset)) === 0);
    need(equal(metadata(before), metadata(io(s, () => fs.fstatSync(fd)))));
    parents(s, file);
    need(equal(metadata(before), metadata(io(s, () => fs.lstatSync(file)))));
  } finally {
    try {
      fs.closeSync(fd);
      s.fds.delete(fd);
    } catch {
      s.incomplete = true;
      s.failure ??= "inventory_drift";
    }
  }
  const result = {
    bytes: before.size,
    sha256: h.digest("hex"),
    contents: retain ? Buffer.concat(chunks) : null,
  };
  fence(s);
  return result;
}
function exclusive(s, file, bytes, code) {
  fence(s, true);
  parents(s, file);
  let fd;
  try {
    fence(s, true);
    fd = fs.openSync(
      file,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600,
    );
    s.fds.add(fd);
    const st = fs.fstatSync(fd);
    need(
      st.isFile() && st.uid === process.getuid() && st.nlink === 1 && (st.mode & 0o777) === 0o600,
    );
    let offset = 0;
    while (offset < bytes.length) {
      fence(s, true);
      const n = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
      need(n > 0);
      offset += n;
      fence(s, true);
    }
  } catch {
    if (fd === undefined) s.incomplete = true;
    s.failure ??= code;
    throw Error("seal-write");
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
        s.fds.delete(fd);
      } catch {
        s.incomplete = true;
        s.failure ??= code;
      }
    }
  }
  const after = read(s, file, bytes.length, true);
  need(after.contents.equals(bytes));
  fence(s, true);
}
function policies(s) {
  return POLICIES.map(([file, expected]) => {
    const bytes = read(s, file, 65536, true);
    need(bytes.sha256 === expected);
    return { file, rawSha256: expected, canonical: canonicalEntitlements(bytes.contents).sha256 };
  });
}
function inventory(s, allowNative = false, withManifest = false) {
  const actual = [],
    directoryRows = [];
  let directories = 0,
    total = 0;
  function walk(directory, rel, depth) {
    need(depth <= 16 && ++directories <= LIMITS.directories);
    canonical(s, directory);
    directoryRows.push(rel);
    const names = io(s, () => fs.readdirSync(directory)).sort();
    for (const name of names) {
      need(name !== "." && name !== ".." && !name.includes("/"));
      const file = path.join(directory, name),
        relative = rel ? rel + "/" + name : name;
      parents(s, file);
      const st = io(s, () => fs.lstatSync(file));
      need(!st.isSymbolicLink());
      if (st.isDirectory()) walk(file, relative, depth + 1);
      else {
        need(st.isFile() && actual.length < LIMITS.files);
        need((st.mode & 0o777) === (NATIVE.includes(relative) ? 0o700 : 0o600));
        const row = read(s, file, LIMITS.fileBytes);
        total += row.bytes;
        need(total <= LIMITS.totalBytes);
        actual.push({ path: relative, bytes: row.bytes, sha256: row.sha256 });
      }
    }
  }
  walk(s.rea, "", 0);
  directoryRows.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (s.reaGraph) need(equal(directoryRows, s.reaGraph));
  else s.reaGraph = directoryRows;
  actual.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  if (withManifest)
    need(
      actual.find((row) => row.path === "runtime-manifest.json")?.sha256 === hash(s.manifest.bytes),
    );
  const rows = actual.filter((row) => row.path !== "runtime-manifest.json");
  need(actual.length === s.baseline.inventoryDraft.length + (withManifest ? 1 : 0));
  need(
    equal(
      rows.map((r) => r.path),
      s.baseline.inventoryDraft.map((r) => r.path),
    ),
  );
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      before = s.baseline.inventoryDraft[i];
    if (!allowNative || !NATIVE.includes(row.path)) need(equal(row, before));
  }
  return rows;
}
function builderDefaults(s, opts) {
  if (opts.identityValidation !== undefined && opts.identityValidation !== false)
    fail(s, "unsupported_build_policy");
  if (opts.strictVerify !== undefined && opts.strictVerify !== true)
    fail(s, "unsupported_build_policy");
  if (opts.preAutoEntitlements !== undefined && opts.preAutoEntitlements !== false)
    fail(s, "unsupported_build_policy");
  if (opts.provisioningProfile !== undefined) fail(s, "unsupported_build_policy");
}
function configureOptions(s, opts) {
  need(opts && Object.getPrototypeOf(opts) === Object.prototype);
  const ds = Object.getOwnPropertyDescriptors(opts);
  const allowed = new Set([
    "app",
    "platform",
    "type",
    "version",
    "keychain",
    "identity",
    "ignore",
    "optionsForFile",
    "binaries",
    "identityValidation",
    "strictVerify",
    "preAutoEntitlements",
    "provisioningProfile",
  ]);
  for (const key of Reflect.ownKeys(ds))
    need(typeof key === "string" && allowed.has(key) && "value" in ds[key]);
  s.options = Object.fromEntries(Object.entries(ds).map(([k, v]) => [k, v.value]));
  if (
    !(
      opts.app === s.app &&
      opts.platform === "darwin" &&
      opts.type === "distribution" &&
      typeof opts.version === "string" &&
      /^[0-9]+(?:\.[0-9]+){1,3}$/u.test(opts.version)
    )
  )
    fail(s, "unsupported_build_policy");
  if (opts.identity !== undefined && opts.identity !== s.identity) fail(s, "identity_mismatch");
  need(opts.binaries === undefined || (Array.isArray(opts.binaries) && opts.binaries.length === 0));
  need(
    opts.keychain === undefined ||
      (typeof opts.keychain === "string" && path.resolve(opts.keychain) === opts.keychain),
  );
  need(opts.ignore === undefined || typeof opts.ignore === "function");
  need(opts.optionsForFile === undefined || typeof opts.optionsForFile === "function");
  builderDefaults(s, opts);
  s.optionsReceiver = opts;
}
function configure(s, input, clock, trusted) {
  s.clock = clock;
  const c = data(clock, ["originalEnd", "now", "wait", "aborted"]);
  s.end = c.originalEnd;
  s.now = c.now;
  s.aborted = c.aborted;
  need(
    Number.isSafeInteger(s.end) &&
      typeof s.now === "function" &&
      typeof s.aborted === "function" &&
      typeof c.wait === "function",
  );
  s.workEnd = s.end - 120000;
  need(s.end - Reflect.apply(s.now, clock, []) <= 1800000);
  fence(s, true);
  need(
    typeof input.appRoot === "string" &&
      path.resolve(input.appRoot) === input.appRoot &&
      path.isAbsolute(input.appRoot),
  );
  s.app = input.appRoot;
  s.rea = path.join(s.app, "Contents/Resources/rea");
  s.job = path.join(path.dirname(s.app), ".rea-runtime-seal");
  need(
    typeof input.privateIdentity === "string" && /^[0-9A-Fa-f]{40}$/u.test(input.privateIdentity),
  );
  s.identity = input.privateIdentity;
  configureOptions(s, input.builderSignOptions);
  if (trusted !== undefined) {
    const ports = data(trusted, ["sdk", "spawnOriginal"]);
    const sdk = data(ports.sdk, ["receiver", "signAsync"]);
    need(typeof sdk.signAsync === "function" && typeof ports.spawnOriginal === "function");
    s.sdkReceiver = sdk.receiver;
    s.sign = sdk.signAsync;
    s.spawn = ports.spawnOriginal;
  } else {
    const sdk = require("@electron/osx-sign");
    s.sdkReceiver = sdk;
    s.sign = sdk.signAsync;
    s.spawn = require("node:child_process").spawn;
  }
  need(typeof s.sign === "function" && typeof s.spawn === "function");
}
function sdkOptions(s) {
  const native = NATIVE.map((rel) => path.join(s.rea, rel));
  const options = {
    app: s.app,
    platform: "darwin",
    type: "distribution",
    version: s.options.version,
    identity: s.identity,
    identityValidation: false,
    strictVerify: true,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    provisioningProfile: undefined,
    binaries: native,
    ignore(file) {
      fence(s, true);
      if (file === s.app) return false;
      if (file === s.rea || file.startsWith(s.rea + path.sep)) return !native.includes(file);
      return s.options.ignore ? Reflect.apply(s.options.ignore, s.optionsReceiver, [file]) : false;
    },
    optionsForFile(file) {
      fence(s, true);
      if (file === s.app)
        return {
          entitlements: POLICIES[0][0],
          hardenedRuntime: true,
          signatureFlags: [],
          requirements: undefined,
          timestamp: undefined,
          additionalArguments: ["--identifier=" + IDENTIFIER],
        };
      if (native.includes(file))
        return {
          entitlements: POLICIES[2][0],
          hardenedRuntime: true,
          signatureFlags: [],
          requirements: undefined,
          additionalArguments: [],
        };
      return s.options.optionsForFile
        ? Reflect.apply(s.options.optionsForFile, s.optionsReceiver, [file])
        : undefined;
    },
  };
  if (s.options.keychain !== undefined) options.keychain = s.options.keychain;
  return options;
}
// Read only fixed own data descriptors: never invoke error getters or stringify
// the rejected object. The private snapshot is bounded as a whole, not truncated.
function snapshotSdkRejection(s, error) {
  const info = s.sdk.rejection;
  info.status = "refused";
  try {
    const snapshot = {};
    for (const name of ["message", "stack", "stderr", "code", "exitCode"]) {
      const descriptor = Object.getOwnPropertyDescriptor(error, name);
      if (!descriptor) continue;
      if (!("value" in descriptor)) {
        info.omittedAccessor = true;
        continue;
      }
      const value = descriptor.value;
      if (["message", "stack", "stderr"].includes(name)) {
        need(typeof value === "string" && Buffer.byteLength(value) <= 65536);
      } else {
        need(
          (typeof value === "string" && Buffer.byteLength(value) <= 65536) ||
            (Number.isSafeInteger(value) && Math.abs(value) <= 2147483647) ||
            value === null,
        );
      }
      snapshot[name] = value;
    }
    const bytes = Buffer.from(JSON.stringify(snapshot));
    need(bytes.length <= 65536);
    s.sdk.rejectionSnapshot = bytes;
    info.status = "captured";
    info.present = true;
    info.bytes = bytes.length;
    info.sha256 = hash(bytes);
    info.codeClass = ["ENOENT", "EACCES", "EPERM", "ETIMEDOUT"].includes(snapshot.code)
      ? snapshot.code.toLowerCase()
      : "other";
    info.exitCode =
      Number.isInteger(snapshot.exitCode) && snapshot.exitCode >= 0 && snapshot.exitCode <= 255
        ? snapshot.exitCode
        : null;
  } catch {
    s.sdk.rejectionSnapshot = null;
  }
}
function persistSdkRejection(s) {
  if (!s.sdk.rejectionSnapshot) return;
  // Diagnostic IO must not replace the SDK failure. The existing IO gates remain
  // intact; capture is attempted only before installing that primary failure.
  const prior = s.failure;
  try {
    fence(s, true);
    exclusive(
      s,
      path.join(s.job, "sdk-rejection.private.json"),
      s.sdk.rejectionSnapshot,
      "proof_io",
    );
    s.sdk.rejection.status = "stored";
  } catch {
    s.sdk.rejection.status = "write_failed";
  } finally {
    s.failure = prior ?? "sdk_sign_failed";
  }
}
async function signAll(s) {
  fence(s, true);
  s.sdk.attempted = true;
  let original;
  try {
    original = Reflect.apply(s.sign, s.sdkReceiver, [sdkOptions(s)]);
    need(original && typeof original.then === "function");
  } catch {
    fail(s, "sdk_sign_failed", true);
  }
  s.sdk.original = original;
  void original.then(
    () => {
      s.sdk.settled = true;
      s.sdk.fulfilled = true;
      return undefined;
    },
    (error) => {
      s.sdk.settled = true;
      snapshotSdkRejection(s, error);
    },
  );
  try {
    await bounded(s, original, s.workEnd);
  } catch {
    if (s.sdk.settled && !s.sdk.fulfilled) persistSdkRejection(s);
    fail(s, s.sdk.settled ? "sdk_sign_failed" : "sdk_sign_unjoined", !s.sdk.settled);
  }
  fence(s, true);
  need(s.sdk.settled && s.sdk.fulfilled);
}
function safeSignal(value) {
  return [
    null,
    "SIGKILL",
    "SIGABRT",
    "SIGTERM",
    "SIGSEGV",
    "SIGBUS",
    "SIGILL",
    "SIGTRAP",
    "SIGSYS",
    "SIGHUP",
    "SIGINT",
    "SIGQUIT",
  ].includes(value)
    ? value
    : "other";
}
async function tool(s, phase, role, operation, args, sign = false) {
  fence(s, sign);
  need(s.records.length < 32);
  const r = {
    phase,
    role,
    operation,
    returned: false,
    captured: false,
    exited: false,
    closed: false,
    failed: false,
    code: null,
    signal: null,
    out: [],
    err: [],
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutEnded: false,
    stderrEnded: false,
  };
  s.records.push(r);
  let settle = () => {};
  r.done = new Promise((resolve) => {
    settle = resolve;
  });
  try {
    fence(s, sign);
    const child = Reflect.apply(s.spawn, undefined, [
      "/usr/bin/codesign",
      args,
      {
        cwd: s.job,
        env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TZ: "UTC" },
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      },
    ]);
    r.child = child;
    r.returned = true;
    child.once("error", () => {
      r.failed = true;
    });
    child.once("exit", () => {
      r.exited = true;
    });
    child.once("close", (code, signal) => {
      r.closed = true;
      r.code = Number.isSafeInteger(code) ? code : null;
      r.signal = safeSignal(signal);
      settle();
    });
    r.captured = true;
    need(child.stdin && child.stdout && child.stderr);
    child.stdin.on("error", () => {
      r.failed = true;
    });
    for (const [name, list, bytesKey, endKey] of [
      ["stdout", "out", "stdoutBytes", "stdoutEnded"],
      ["stderr", "err", "stderrBytes", "stderrEnded"],
    ]) {
      child[name].on("error", () => {
        r.failed = true;
      });
      child[name].on("end", () => {
        r[endKey] = true;
      });
      child[name].on("data", (bytes) => {
        r[bytesKey] += bytes.length;
        if (r[bytesKey] > 65536) r.failed = true;
        else r[list].push(Buffer.from(bytes));
      });
    }
    child.stdin.end();
    await bounded(s, r.done, sign ? s.workEnd : s.end);
    fence(s, sign);
    need(
      r.captured &&
        r.exited &&
        r.closed &&
        !r.failed &&
        r.code === 0 &&
        r.signal === null &&
        r.stdoutEnded &&
        r.stderrEnded,
    );
    return { out: Buffer.concat(r.out), err: Buffer.concat(r.err) };
  } catch {
    r.failed = true;
    fail(s, r.closed ? "tool_failed" : "tool_unjoined", !r.returned);
  }
}
function displayFacts(s, bytes) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const out = decoder.decode(bytes.out),
    err = decoder.decode(bytes.err);
  need(Boolean(out) !== Boolean(err));
  const text = out || err;
  need(
    ![...text].some((ch) => {
      const n = ch.codePointAt(0);
      return (
        n !== undefined &&
        ((n < 32 && n !== 9 && n !== 10) || (n >= 127 && n <= 159) || n === 65279)
      );
    }),
  );
  const lines = text.split("\n");
  const teams = lines.filter((l) => l.startsWith("TeamIdentifier=")),
    hashes = lines.filter((l) => l.startsWith("CDHash="));
  need(
    teams.length === 1 &&
      teams[0] === "TeamIdentifier=" + TEAM &&
      hashes.length === 1 &&
      /^CDHash=[0-9a-fA-F]{40}$/u.test(hashes[0]),
  );
  return { teamId: TEAM, cdhash: hashes[0].slice(7).toLowerCase() };
}
async function observe(s, phase) {
  const roles = [
    { role: "app", target: s.app, file: path.join(s.app, "Contents/MacOS/" + PRODUCT), policy: 0 },
    {
      role: "helper",
      target: path.join(
        s.app,
        "Contents/Frameworks/" + PRODUCT + " Helper.app/Contents/MacOS/" + PRODUCT + " Helper",
      ),
      policy: 1,
    },
    {
      role: "framework",
      target: path.join(
        s.app,
        "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      ),
      policy: null,
    },
    { role: "identity", target: path.join(s.rea, NATIVE[0]), policy: 2 },
    { role: "group", target: path.join(s.rea, NATIVE[1]), policy: 2 },
  ];
  const facts = {};
  let rootCapture;
  for (const row of roles) {
    const file = row.file || row.target,
      before = read(s, file);
    await tool(s, phase, row.role, "verify", [
      "--verify",
      "--strict",
      "--all-architectures",
      VERIFY,
      row.target,
    ]);
    const display = await tool(s, phase, row.role, "display", [
      "--display",
      "--verbose=4",
      row.target,
    ]);
    const identity = displayFacts(s, display);
    let entitlementsSha256;
    if (row.policy !== null) {
      const xml = await tool(s, phase, row.role, "entitlements", [
        "--display",
        "--entitlements=-",
        "--xml",
        row.target,
      ]);
      entitlementsSha256 = canonicalEntitlements(xml.out).sha256;
      need(entitlementsSha256 === s.policy[row.policy].canonical);
    }
    if (row.role === "app") {
      const req = await tool(s, phase, row.role, "requirements", [
        "--display",
        "--requirements=-",
        s.app,
      ]);
      const recognition = recognizeRootPolicy(
        {
          displayStdout: display.out,
          displayStderr: display.err,
          requirementsStdout: req.out,
          requirementsStderr: req.err,
        },
        { identifier: IDENTIFIER, teamIdentifier: TEAM },
      );
      if (!recognition.ok) fail(s, "capture_refused");
      rootCapture = { facts: recognition.facts, raw: Buffer.from(req.out), entitlementsSha256 };
    }
    const after = read(s, file);
    need(equal(before, after));
    facts[row.role] = { sha256: after.sha256, bytes: after.bytes, ...identity };
    if (entitlementsSha256 !== undefined) facts[row.role].entitlementsSha256 = entitlementsSha256;
  }
  return { roles: facts, root: rootCapture };
}
function makeManifest(s, pre, rows) {
  const b = s.baseline,
    e = b.buildExpectations;
  const native = b.nativeEvidence.roles.map((row, index) => {
    const facts = pre.roles[row.role];
    return {
      role: row.role,
      path: NATIVE[index],
      unsignedSha256: row.binary.unsignedSha256,
      signedSha256: facts.sha256,
      cdhash: facts.cdhash,
      teamId: facts.teamId,
      entitlementsSha256: facts.entitlementsSha256,
      sourceTreeSha256: row.sourceTreeSha256,
      buildMetadataSha256: row.buildMetadataSha256,
    };
  });
  const m = {
    schemaVersion: 1,
    kind: "openkals-rea-runtime",
    adapterVersion: "owned-static-v1",
    upstream: e.upstream,
    platform: { os: "darwin", arch: "arm64", minimumOS: "12.0" },
    inventory: rows,
    inventorySha256: inventoryDigest(rows),
    patches: e.patches,
    native,
    runner: {
      entry: "runner-v1/entry.mjs",
      sourceInventorySha256: e.runnerSourceInventorySha256,
      protocolVersion: 1,
    },
    helper: {
      relativePath: `Frameworks/${PRODUCT} Helper.app/Contents/MacOS/${PRODUCT} Helper`,
      ...pre.roles.helper,
    },
    framework: {
      relativePath: "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      ...pre.roles.framework,
    },
    signing: {
      policy: "rea-native-minimal-v1",
      sealPhase: "after-inner-before-outer",
      outerTeamId: TEAM,
    },
  };
  delete m.helper.bytes;
  delete m.framework.bytes;
  const bytes = Buffer.from(JSON.stringify(m));
  parseManifest(bytes);
  return { value: m, bytes };
}
function summary(s) {
  return freeze({
    schemaVersion: 1,
    kind: "rea-runtime-seal-proof-v1",
    candidatePassed: !s.failure,
    code: s.failure,
    cleanupIncomplete: s.incomplete || s.fds.size > 0,
    pendingFD: s.fds.size,
    sourceProofSha256: s.baseline?.sourceProofSha256 ?? null,
    compilerProofSha256: s.baseline?.compilerProofSha256 ?? null,
    manifestSha256: s.manifest ? hash(s.manifest.bytes) : null,
    inventorySha256: s.manifest?.value.inventorySha256 ?? null,
    sdk: {
      attempted: s.sdk.attempted,
      settled: s.sdk.settled,
      fulfilled: s.sdk.fulfilled,
      allOriginalSignerChildrenProved: false,
      rejection: { ...s.sdk.rejection },
    },
    tools: s.records.map((r) => ({
      phase: r.phase,
      role: r.role,
      operation: r.operation,
      returned: r.returned,
      captured: r.captured,
      exited: r.exited,
      closed: r.closed,
      failed: r.failed,
      code: r.code,
      signal: r.signal,
      stdoutBytes: r.stdoutBytes,
      stderrBytes: r.stderrBytes,
      stdoutEnded: r.stdoutEnded,
      stderrEnded: r.stderrEnded,
    })),
    rootPolicy: s.pre
      ? {
          requirementsSourceSha256: s.pre.root.facts.requirementsSourceSha256,
          runtimeVersion: s.pre.root.facts.runtimeVersion,
          identifier: IDENTIFIER,
          teamIdentifier: TEAM,
        }
      : null,
    signedRoles: s.post ? { pre: s.pre.roles, post: s.post.roles } : null,
    nested: s.nested ?? null,
    nestedFailure: s.nestedFailure ?? null,
  });
}
async function join(s) {
  const pending = [];
  if (s.sdk.original && !s.sdk.settled) pending.push(s.sdk.original);
  for (const r of s.records)
    if (r.returned && !r.closed) {
      try {
        if (r.child.stdin && !r.child.stdin.writableEnded) r.child.stdin.end();
      } catch {
        r.failed = true;
      }
      pending.push(r.done);
    }
  try {
    if (pending.length) await bounded(s, Promise.allSettled(pending), s.end);
  } catch {
    s.incomplete = true;
  }
  if (
    s.records.some(
      (r) =>
        !r.returned || !r.captured || !r.closed || !r.exited || !r.stdoutEnded || !r.stderrEnded,
    ) ||
    s.fds.size ||
    (s.sdk.original && !s.sdk.settled)
  )
    s.incomplete = true;
}
async function run(s, input, clock) {
  try {
    need(!s.failure);
    s.phase = "stage_refused";
    const consumed = consumeRuntimeStage(input.stageDescriptor, clock);
    if (consumed.state !== "consumed")
      fail(s, "stage_refused", consumed.receipt?.incomplete === true);
    s.baseline = consumed.baseline;
    need(
      s.baseline.stageRoot === s.rea &&
        s.baseline.buildExpectations.productName === PRODUCT &&
        s.baseline.buildExpectations.teamId === TEAM,
    );
    canonical(s, path.dirname(s.app));
    canonical(s, s.app);
    canonical(s, s.rea);
    need(!io(s, () => fs.existsSync(path.join(s.app, "Contents/embedded.provisionprofile"))));
    need(!io(s, () => fs.existsSync(path.join(s.rea, "runtime-manifest.json"))));
    s.policy = policies(s);
    inventory(s);
    fence(s, true);
    parents(s, s.job);
    need(!io(s, () => fs.existsSync(s.job)));
    fence(s, true);
    fs.mkdirSync(s.job, { mode: 0o700 });
    fence(s, true);
    canonical(s, s.job);
    need((fs.lstatSync(s.job).mode & 0o777) === 0o700);
    s.phase = "sdk_sign_failed";
    await signAll(s);
    s.phase = "inventory_drift";
    policies(s);
    const rows = inventory(s, true);
    s.phase = "capture_refused";
    s.pre = await observe(s, "pre");
    const requirements = path.join(s.job, "requirements-source.txt");
    need(
      s.pre.root.raw.length <= 65536 &&
        hash(s.pre.root.raw) === s.pre.root.facts.requirementsSourceSha256,
    );
    exclusive(s, requirements, s.pre.root.raw, "proof_io");
    s.phase = "inventory_drift";
    need(equal(inventory(s, true), rows));
    s.phase = "manifest_io";
    s.manifest = makeManifest(s, s.pre, rows);
    exclusive(s, path.join(s.rea, "runtime-manifest.json"), s.manifest.bytes, "manifest_io");
    need(equal(inventory(s, true, true), rows));
    s.phase = "nested_seal_refused";
    const captured = captureNestedSeal({ appRoot: s.app }, clock);
    if (captured.state !== "captured") {
      s.nestedFailure = captured.receipt ?? null;
      fail(s, "nested_seal_refused", captured.receipt?.incomplete === true);
    }
    s.snapshot = captured.snapshot;
    s.nested = { before: captured.evidence };
    s.phase = "tool_failed";
    need(read(s, requirements, 65536).sha256 === s.pre.root.facts.requirementsSourceSha256);
    policies(s);
    const args = [
      "--force",
      "--sign=" + s.identity,
      "--identifier=" + IDENTIFIER,
      "--options=runtime",
      "--runtime-version=" + s.pre.root.facts.runtimeVersion,
      "--requirements=" + requirements,
      "--entitlements=" + POLICIES[0][0],
      "--timestamp",
    ];
    if (s.options.keychain !== undefined) args.push("--keychain=" + s.options.keychain);
    args.push(s.app);
    await tool(s, "root", "app", "sign", args, true);
    s.phase = "policy_mismatch";
    need(read(s, requirements, 65536).sha256 === s.pre.root.facts.requirementsSourceSha256);
    policies(s);
    const post = await observe(s, "post");
    const supported = (facts) => ({
      identifier: facts.identifier,
      teamIdentifier: facts.teamIdentifier,
      flags: facts.flags,
      runtimeVersion: facts.runtimeVersion,
      internalRequirementCount: facts.internalRequirementCount,
      requirementsSource: facts.requirementsSource,
      requirementsSourceSha256: facts.requirementsSourceSha256,
      requirementsSourceBytes: facts.requirementsSourceBytes,
    });
    need(
      equal(supported(post.root.facts), supported(s.pre.root.facts)) &&
        post.root.entitlementsSha256 === s.pre.root.entitlementsSha256,
    );
    s.post = post;
    for (const role of ["helper", "framework", "identity", "group"])
      need(equal(post.roles[role], s.pre.roles[role]));
    s.phase = "nested_seal_refused";
    const compared = compareNestedSeal(s.snapshot, clock);
    if (compared.state !== "matched") {
      s.nestedFailure = compared.receipt ?? null;
      fail(s, "nested_seal_refused", compared.receipt?.incomplete === true);
    }
    s.nested.after = compared.evidence;
    s.phase = "tool_failed";
    await tool(s, "final", "app", "deep-verify", [
      "--verify",
      "--deep",
      "--strict",
      "--all-architectures",
      VERIFY,
      s.app,
    ]);
    need(s.records.length === 32);
    s.phase = "proof_io";
    await join(s);
    fence(s);
    need(!s.incomplete && s.sdk.fulfilled);
    const proof = summary(s),
      bytes = Buffer.from(JSON.stringify(proof));
    need(bytes.length <= 196608);
    exclusive(s, path.join(s.job, "proof.json"), bytes, "proof_io");
    const result = freeze({ state: "sealed", proof });
    fence(s);
    return result;
  } catch {
    s.failure ??= s.phase || "invalid_input";
    await join(s);
    const proof = summary(s);
    return freeze({
      state: "failed",
      code: s.failure,
      cleanupIncomplete: s.incomplete,
      quarantined: true,
      proof,
    });
  }
}
function startRuntimeSeal(input, clock, trustedPorts) {
  let captured;
  try {
    captured = data(input, ["stageDescriptor", "appRoot", "builderSignOptions", "privateIdentity"]);
  } catch {
    return Object.freeze({
      completion: Promise.resolve(Object.freeze({ state: "refused", code: "invalid_input" })),
    });
  }
  const descriptor = captured.stageDescriptor;
  if (!descriptor || typeof descriptor !== "object")
    return Object.freeze({
      completion: Promise.resolve(Object.freeze({ state: "refused", code: "invalid_input" })),
    });
  const existing = leases.get(descriptor);
  if (existing) return existing;
  const s = {
    clock: null,
    now: () => 0,
    aborted: () => false,
    end: 0,
    workEnd: 0,
    failure: null,
    incomplete: false,
    phase: "invalid_input",
    fds: new Set(),
    directories: new Map(),
    records: [],
    sdk: {
      attempted: false,
      settled: false,
      fulfilled: false,
      original: null,
      rejectionSnapshot: null,
      rejection: {
        status: "absent",
        present: false,
        bytes: 0,
        sha256: null,
        codeClass: null,
        exitCode: null,
        omittedAccessor: false,
      },
    },
  };
  let begin = () => {};
  const ready = new Promise((resolve) => {
    begin = resolve;
  });
  const completion = ready.then(() => run(s, captured, clock));
  void completion.catch(() => {});
  const lease = Object.freeze({ completion });
  leases.set(descriptor, lease);
  try {
    configure(s, captured, clock, trustedPorts);
  } catch {
    s.failure ??= s.phase || "invalid_input";
  }
  begin();
  return lease;
}
module.exports = { startRuntimeSeal };
