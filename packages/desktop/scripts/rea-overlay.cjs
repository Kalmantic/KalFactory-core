// Versioned, inert authority overlay. Never import vendor modules or alter the base validator.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { validateBundle, REA_MANIFEST_SHA256 } = require("./rea-bundle.cjs");
const PACKAGE = "node_modules/rea-agents";
const BASE_TREE = "affc8acd3ce3ccfacca9536cc4fed5675430d6ca1f0e26eddb7743ef8d538a8c";
const OVERLAY_TREE = "3029533bb4fd77e987529f9880aef8c25637e41c7b61503e2e1470c2fa23b837";
const MANIFEST_HASH = "f181e59a612afeeb643c90e7d711d6ddfbd22071be5071a9b65e63bc594249ff";
const PINS = Object.freeze({
  "dist/javascript/analysis/JavaScriptAnalysisWorker.js":
    "56a379414521b8811801fb8d236bc3a3f74143d0e79b792bd92d90aee6f10abe",
  "dist/artifacts/javascript/JavaScriptSourceAnalysis.js":
    "1d611d08c5369ca6126fa80250dc878f47bc943b32f8dfaa809b5e5ee3c038df",
  "dist/application/javascript/JavaScriptArtifactReconstruction.js":
    "5b3972d61c85eddb21e502b61331a74db3e5c75a163d499f11e92b1175c479be",
  "dist/application/javascript/JavaScriptApplicationService.js":
    "a36f772dc631dc3ca879fbf6c9305e82bee33fefe076f2ca2b0164650069f969",
});
const AFTER = Object.freeze({
  "dist/application/javascript/JavaScriptApplicationService.js":
    "84946031dfa37d7c75a2c1c3d8bbc185b15f84a887fee9fca0a3dfda77df477a",
  "dist/application/javascript/JavaScriptArtifactReconstruction.js":
    "709d0cbe85c94403b7cf0a57117331bff7efe1be771e1bfb2d6199e73cff80a6",
  "dist/artifacts/javascript/JavaScriptSourceAnalysis.js":
    "05b7b2d247c0c5ceb0625830019110d66bef5c4d4f5559d466fe7aed691beab6",
  "dist/javascript/analysis/JavaScriptAnalysisWorker.js":
    "bfb5aa0307741796b144fce646b163c023445bf4313ada23204a139d954ec100",
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** @param {string} source @param {string} before @param {string} after */
function once(source, before, after) {
  assert.equal(source.split(before).length, 2, "Exact patch context must occur once");
  return source.replace(before, after);
}
/** Trusted options seam only; this transforms inert source without importing it.
 * @param {string} name @param {string} source */
function transform(name, source) {
  assert(Object.hasOwn(PINS, name), "Unexpected patch path");
  assert.equal(hash(source), PINS[name], "Frozen source hash mismatch");
  if (name === "dist/javascript/analysis/JavaScriptAnalysisWorker.js") {
    let result = once(
      source,
      "const pendingCleanup = new Set();",
      `const pendingCleanup = new Set();
const authorityPendingCleanup = new WeakMap();
function bindStaticAuthority(authority) {
    if (authority === undefined) return undefined;
    if (authority === null || typeof authority !== "object") throw new TypeError("Invalid static worker authority");
    const methods = {};
    for (const name of ["prepare", "launch", "recoverAcquisition", "dispose"]) {
        const method = authority[name];
        if (typeof method !== "function") throw new TypeError("Invalid static worker authority method");
        methods[name] = method.bind(authority);
    }
    return Object.freeze(methods);
}`,
    );
    result = once(
      result,
      "    launcher;",
      "    launcher;\n    #authorityMethods;\n    #authorityRunId;\n    #authorityAcquisitionFailed = false;\n    #pendingCleanup = pendingCleanup;",
    );
    result = once(
      result,
      "    constructor(limits = DEFAULTS, launcher = spawnOwnedProviderProcess, sourceCount) {",
      `    constructor(limits = DEFAULTS, launcher = spawnOwnedProviderProcess, sourceCount, authority) {
        this.#authorityMethods = bindStaticAuthority(authority);
        if (this.#authorityMethods !== undefined) {
            let pending = authorityPendingCleanup.get(authority);
            if (pending === undefined) {
                pending = new Set();
                authorityPendingCleanup.set(authority, pending);
            }
            this.#pendingCleanup = pending;
        }`,
    );
    result = once(
      result,
      `            await prepareProcessOwnershipInspection(signal);
            for (const owner of pendingCleanup)
                await owner.close();`,
      `            if (this.#authorityMethods === undefined) {
                await prepareProcessOwnershipInspection(signal);
                for (const owner of this.#pendingCleanup) await owner.close();
            } else {
                for (const owner of this.#pendingCleanup) await owner.close();
                await this.#authorityMethods.prepare({ signal });
            }`,
    );
    result = result
      .replaceAll("!pendingCleanup.has(this)", "!this.#pendingCleanup.has(this)")
      .replaceAll("pendingCleanup.add(this)", "this.#pendingCleanup.add(this)")
      .replaceAll("pendingCleanup.delete(this)", "this.#pendingCleanup.delete(this)");
    result = once(
      result,
      "        const spawned = await this.launcher({",
      `        this.#authorityRunId = \`\${this.#runId}-\${randomUUID()}\`;
        if (this.#authorityMethods !== undefined) this.#authorityAcquisitionFailed = true;
        const launch = this.#authorityMethods === undefined ? this.launcher.bind(this) : this.#authorityMethods.launch;
        const spawned = await launch({`,
    );
    result = once(
      result,
      "            runId: `${this.#runId}-${randomUUID()}`,",
      "            runId: this.#authorityRunId,",
    );
    result = once(
      result,
      `        this.#supervisor = new ProviderProcessSupervisor({
            ...spawned,
            ownsProcessLifetime: true,
            cleanup: spawned.cleanup ??
                (() => cleanupOwnedProcessGroup(spawned.ownership)),
        }, { captureStdout: false, maxDiagnosticBytes: 256 * 1024 });`,
      `        if (this.#authorityMethods !== undefined && (spawned === null || typeof spawned !== "object" || typeof spawned.cleanup !== "function")) {
            this.#pendingCleanup.add(this);
            throw new TypeError("Static authority launch omitted owned cleanup");
        }
        this.#supervisor = new ProviderProcessSupervisor({
            ...spawned,
            ownsProcessLifetime: true,
            cleanup: this.#authorityMethods === undefined
                ? (spawned.cleanup ?? (() => cleanupOwnedProcessGroup(spawned.ownership)))
                : spawned.cleanup.bind(spawned),
        }, { captureStdout: false, maxDiagnosticBytes: 256 * 1024 });
        this.#authorityAcquisitionFailed = false;`,
    );
    result = once(
      result,
      "    async #stop(original = this.#lastFailure) {",
      `    async #stop(original = this.#lastFailure) {
        if (this.#authorityAcquisitionFailed) {
            try {
                const recovered = await this.#authorityMethods.recoverAcquisition({ runId: this.#authorityRunId });
                if (recovered === null || typeof recovered !== "object" || recovered.cleaned !== true) throw new Error("Unverified static acquisition cleanup");
                this.#authorityAcquisitionFailed = false;
                this.#authorityRunId = undefined;
            } catch {
                this.#pendingCleanup.add(this);
                return this.#cleanupError("Static authority acquisition cleanup incomplete", original);
            }
        }`,
    );
    assert(!result.includes("for (const owner of pendingCleanup)"));
    return result;
  }
  if (name === "dist/artifacts/javascript/JavaScriptSourceAnalysis.js")
    return once(
      source,
      "(limits, sourceCount) => new JavaScriptAnalysisWorker(limits, undefined, sourceCount);",
      "(limits, sourceCount, authority) => new JavaScriptAnalysisWorker(limits, undefined, sourceCount, authority);",
    );
  if (name === "dist/application/javascript/JavaScriptArtifactReconstruction.js") {
    let result = once(
      source,
      "(rawInput, scope, signal, progress) => scope.run",
      "(rawInput, scope, signal, progress, options = {}) => scope.run",
    );
    return once(
      result,
      '        }, files.files.filter((file) => file.kind === "javascript" && file.text.included).length);',
      '        }, files.files.filter((file) => file.kind === "javascript" && file.text.included).length, options.staticWorkerAuthority);',
    );
  }
  return once(
    source,
    "reconstructJavaScriptArtifact(input, scope, options.signal, options.progress);",
    "reconstructJavaScriptArtifact(input, scope, options.signal, options.progress, { staticWorkerAuthority: options.staticWorkerAuthority });",
  );
}

function keys(value, names) {
  assert(
    value && typeof value === "object" && !Array.isArray(value),
    "REA overlay input must be an object",
  );
  assert.deepEqual(Object.keys(value).sort(), [...names].sort(), "Unknown REA overlay input");
  for (const name of names)
    assert(
      Object.getOwnPropertyDescriptor(value, name)?.get === undefined,
      "REA overlay getters rejected",
    );
}
function canonicalDirectory(root) {
  assert(
    typeof root === "string" && path.isAbsolute(root) && root === path.resolve(root),
    "Canonical absolute REA directory required",
  );
  const stat = fs.lstatSync(root);
  assert(
    stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(root) === root,
    "REA directory aliases rejected",
  );
  return root;
}
function regularBytes(file) {
  const stat = fs.lstatSync(file);
  assert(
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= 32 * 1024 * 1024,
    "REA nonregular or oversized file",
  );
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    assert(
      opened.isFile() &&
        opened.ino === stat.ino &&
        opened.dev === stat.dev &&
        opened.nlink === 1 &&
        opened.size === stat.size &&
        opened.size <= 32 * 1024 * 1024,
      "REA file changed before read",
    );
    const bytes = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (n === 0) break;
      count += n;
    }
    const after = fs.fstatSync(fd);
    assert(
      count === opened.size &&
        after.size === opened.size &&
        after.mtimeMs === opened.mtimeMs &&
        after.ctimeMs === opened.ctimeMs,
      "REA file changed during read",
    );
    return bytes.subarray(0, count);
  } finally {
    fs.closeSync(fd);
  }
}
function compare(a, b) {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}
function inventory(root) {
  canonicalDirectory(root);
  const files = [];
  const folded = new Set();
  let total = 0;
  function visit(relative, depth) {
    assert(depth <= 64, "REA directory depth exceeded");
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      assert(
        name !== "." &&
          name !== ".." &&
          !name.includes("\\") &&
          !name.includes(String.fromCharCode(0)),
        "Invalid REA resource name",
      );
      const rel = relative ? `${relative}/${name}` : name;
      const key = rel.toLowerCase();
      assert(!folded.has(key), "REA case-fold collision");
      folded.add(key);
      const full = path.join(root, rel);
      const stat = fs.lstatSync(full);
      assert(!stat.isSymbolicLink(), "REA symlink rejected");
      if (stat.isDirectory()) visit(rel, depth + 1);
      else {
        const bytes = regularBytes(full);
        total += bytes.length;
        assert(files.length < 10000 && total <= 512 * 1024 * 1024, "REA inventory bound exceeded");
        files.push({ path: rel, bytes: bytes.length, sha256: hash(bytes) });
      }
    }
  }
  visit("", 0);
  return files.sort(compare);
}
function baseState(descriptor) {
  keys(descriptor, ["root"]);
  const root = canonicalDirectory(descriptor.root);
  validateBundle(root); // Preserve all original exclusions, version/lock/archive/inventory rules.
  const files = inventory(root);
  assert.equal(hash(JSON.stringify(files)), BASE_TREE, "REA base tree identity changed");
  const patches = Object.keys(PINS)
    .sort()
    .map((name) => {
      const before = regularBytes(path.join(root, PACKAGE, name));
      const after = Buffer.from(transform(name, before.toString("utf8")));
      assert.equal(hash(after), AFTER[name], "REA reviewed patch output changed");
      return { name, before, after };
    });
  return { root, files, patches };
}
function createOverlayPlan(baseDescriptor) {
  const base = baseState(baseDescriptor);
  return {
    schemaVersion: 1,
    adapterVersion: 1,
    upstreamManifestSha256: REA_MANIFEST_SHA256,
    upstreamTreeHash: BASE_TREE,
    overlayTreeHash: OVERLAY_TREE,
    patches: base.patches.map((item) => ({
      path: `${PACKAGE}/${item.name}`,
      beforeSha256: hash(item.before),
      afterSha256: hash(item.after),
    })),
  };
}
function expectedManifest(base) {
  const expected = new Map(base.files.map((row) => [row.path, row]));
  for (const item of base.patches)
    expected.set(`${PACKAGE}/${item.name}`, {
      path: `${PACKAGE}/${item.name}`,
      bytes: item.after.length,
      sha256: hash(item.after),
    });
  const files = [...expected.values()].sort(compare);
  assert.equal(hash(JSON.stringify(files)), OVERLAY_TREE, "REA overlay identity changed");
  return {
    schemaVersion: 1,
    kind: "openfactory-rea-static-authority-overlay",
    adapterVersion: 1,
    upstreamVersion: "6.5.0",
    upstreamManifestSha256: REA_MANIFEST_SHA256,
    upstreamTreeHash: BASE_TREE,
    overlayTreeHash: OVERLAY_TREE,
    runtimeExecuted: false,
    patches: base.patches.map((item) => ({
      path: `${PACKAGE}/${item.name}`,
      beforeSha256: hash(item.before),
      afterSha256: hash(item.after),
    })),
    files,
    qualification:
      "Versioned trusted-authority injection only. No default authority is replaced unless explicitly provided. No real worker, Swift, provider, vendor module or native runtime executed by emitter. Wrapper final authority.dispose-before-scope release remains separate integration.",
  };
}
function checkDirectories(root, files) {
  const expected = new Set();
  for (const row of files) {
    let parent = path.posix.dirname(row.path);
    while (parent !== ".") {
      expected.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  function visit(relative) {
    for (const name of fs.readdirSync(path.join(root, relative))) {
      const rel = relative ? `${relative}/${name}` : name;
      if (fs.lstatSync(path.join(root, rel)).isDirectory()) {
        assert(expected.has(rel), "Unexpected REA overlay directory");
        visit(rel);
      }
    }
  }
  visit("");
}
function outputDescriptor(manifest, bytes) {
  return { ...manifest, manifestSha256: hash(bytes) };
}
function verifyOutput(base, overlayRoot) {
  canonicalDirectory(overlayRoot);
  assert.deepEqual(
    fs.readdirSync(overlayRoot).sort(),
    ["overlay-manifest.json", "runtime"],
    "Unexpected REA overlay output",
  );
  const expected = expectedManifest(base);
  const bytes = regularBytes(path.join(overlayRoot, "overlay-manifest.json"));
  const serialized = Buffer.from(JSON.stringify(expected, null, 2) + "\n");
  assert(bytes.equals(serialized), "REA overlay manifest changed");
  assert.equal(hash(bytes), MANIFEST_HASH, "REA overlay manifest identity changed");
  const runtime = path.join(overlayRoot, "runtime");
  assert.deepEqual(inventory(runtime), expected.files, "REA overlay inventory changed");
  checkDirectories(runtime, expected.files);
  return outputDescriptor(expected, bytes);
}
function validateOverlay(options) {
  keys(options, ["baseDescriptor", "overlayRoot"]);
  const base = baseState(options.baseDescriptor);
  const result = verifyOutput(base, options.overlayRoot);
  assert.deepEqual(inventory(base.root), base.files, "REA base changed during validation");
  return result;
}
function emitOverlay(options) {
  keys(options, ["validatedBaseRoot", "freshOutputRoot"]);
  const base = baseState({ root: options.validatedBaseRoot });
  const output = options.freshOutputRoot;
  assert(
    typeof output === "string" && path.isAbsolute(output) && output === path.resolve(output),
    "Canonical absolute fresh output required",
  );
  const parent = canonicalDirectory(path.dirname(output));
  assert(
    output !== base.root &&
      !output.startsWith(base.root + path.sep) &&
      !base.root.startsWith(output + path.sep),
    "REA output and base must be separate",
  );
  try {
    fs.lstatSync(output);
    throw new Error("REA output already exists");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Failed staging retains its fresh partial output for review; never delete a supplied path.
  fs.mkdirSync(path.join(parent, path.basename(output)), { mode: 0o700 });
  fs.mkdirSync(path.join(output, "runtime"), { mode: 0o700 });
  for (const row of base.files) {
    const bytes = regularBytes(path.join(base.root, row.path));
    assert.equal(hash(bytes), row.sha256, "REA base changed during copy");
    const destination = path.join(output, "runtime", row.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
  }
  for (const item of base.patches)
    fs.writeFileSync(path.join(output, "runtime", PACKAGE, item.name), item.after);
  const manifest = expectedManifest(base);
  fs.writeFileSync(
    path.join(output, "overlay-manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  const result = verifyOutput(base, output);
  assert.deepEqual(inventory(base.root), base.files, "Original REA base changed");
  return result;
}
module.exports = { createOverlayPlan, emitOverlay, validateOverlay };
