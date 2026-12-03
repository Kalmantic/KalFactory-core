const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  vm = require("node:vm");
const crypto = require("node:crypto");
const MODULE = path.join(__dirname, "rea-nested-seal.cjs");
function realm(io = fs, hashing = crypto) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(MODULE, "utf8"), {
    module,
    require(name) {
      if (name === "node:fs") return io;
      if (name === "node:crypto") return hashing;
      return require(name);
    },
    process,
    Buffer,
    Object,
  });
  return module.exports;
}
function put(file, bytes = "inert") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}
function fixture() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nested-seal-"));
  for (const file of [
    "Contents/MacOS/open-Factory",
    "Contents/_CodeSignature/CodeResources",
    "Contents/Resources/rea/runtime-manifest.json",
    "Contents/Resources/rea/native/observer",
  ])
    put(path.join(root, file));
  for (const [framework, aliases] of [
    ["Electron Framework", ["Electron Framework", "Helpers", "Libraries", "Resources"]],
    ["Mantle", ["Mantle", "Resources"]],
    ["ReactiveObjC", ["ReactiveObjC", "Resources"]],
    ["Squirrel", ["Resources", "Squirrel"]],
  ]) {
    const base = path.join(root, "Contents/Frameworks", framework + ".framework");
    for (const name of aliases) {
      const target = path.join(base, "Versions/A", name);
      if (name === framework) put(target);
      else fs.mkdirSync(target, { recursive: true });
      fs.symlinkSync("Versions/Current/" + name, path.join(base, name));
    }
    fs.symlinkSync("A", path.join(base, "Versions/Current"));
  }
  let time = 1,
    cancelled = false;
  const clock = {
    originalEnd: 100000,
    now: () => time,
    wait: async (p) => p,
    aborted: () => cancelled,
  };
  return {
    root,
    clock,
    expire() {
      time = 100000;
    },
    cancel() {
      cancelled = true;
    },
    clean() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
function capture(api, f) {
  const r = api.captureNestedSeal({ appRoot: f.root }, f.clock);
  assert.equal(r.state, "captured", JSON.stringify(r));
  return r;
}
test("one capture and comparison preserve nested seal while exact root rows may change", () => {
  const f = fixture(),
    api = realm();
  try {
    const r = capture(api, f);
    assert(Object.isFrozen(r) && Object.isFrozen(r.evidence));
    assert.throws(() => api.captureNestedSeal({ appRoot: f.root }, f.clock));
    assert.throws(() => api.compareNestedSeal(JSON.parse(JSON.stringify(r.snapshot)), f.clock));
    assert.throws(() => api.compareNestedSeal(r.snapshot, { ...f.clock }));
    for (const rel of ["Contents/MacOS/open-Factory", "Contents/_CodeSignature/CodeResources"]) {
      fs.unlinkSync(path.join(f.root, rel));
      put(path.join(f.root, rel), "signed root");
    }
    const result = api.compareNestedSeal(r.snapshot, f.clock);
    assert.equal(result.state, "matched", JSON.stringify(result));
    assert.equal(result.evidence.mutableRootRows.length, 2);
    assert.equal(result.evidence.protectedDigest, r.evidence.protectedDigest);
    assert(Object.isFrozen(result));
    assert.throws(() => api.compareNestedSeal(r.snapshot, f.clock));
  } finally {
    f.clean();
  }
});
for (const mutation of ["manifest", "native", "extra", "delete", "inode", "link"])
  test("comparison rejects " + mutation, () => {
    const f = fixture(),
      api = realm();
    try {
      const r = capture(api, f),
        file = path.join(f.root, "Contents/Resources/rea/native/observer");
      if (mutation === "manifest")
        fs.writeFileSync(
          path.join(f.root, "Contents/Resources/rea/runtime-manifest.json"),
          "SECRET",
        );
      if (mutation === "native") fs.writeFileSync(file, "changed");
      if (mutation === "extra") put(path.join(f.root, "extra"));
      if (mutation === "delete") fs.unlinkSync(file);
      if (mutation === "inode") {
        const bytes = fs.readFileSync(file);
        fs.renameSync(file, file + ".old");
        fs.unlinkSync(file + ".old");
        put(file, bytes);
      }
      if (mutation === "link") {
        const l = path.join(f.root, "Contents/Frameworks/Mantle.framework/Versions/Current");
        fs.unlinkSync(l);
        fs.symlinkSync("/outside", l);
      }
      const result = api.compareNestedSeal(r.snapshot, f.clock);
      assert.equal(result.state, "failed");
      assert(!JSON.stringify(result).includes("SECRET"));
      assert.throws(() => api.compareNestedSeal(r.snapshot, f.clock));
    } finally {
      f.clean();
    }
  });
for (const missing of [
  "Contents/Resources/rea/runtime-manifest.json",
  "Contents/_CodeSignature/CodeResources",
])
  test("capture requires " + missing, () => {
    const f = fixture(),
      api = realm();
    try {
      fs.unlinkSync(path.join(f.root, missing));
      assert.equal(api.captureNestedSeal({ appRoot: f.root }, f.clock).state, "failed");
      assert.throws(() => api.captureNestedSeal({ appRoot: f.root }, f.clock));
    } finally {
      f.clean();
    }
  });
test("acquired FD close uncertainty refuses and retains incomplete without retry", () => {
  const f = fixture();
  let opened = 0,
    closed = 0;
  const api = realm({
    ...fs,
    openSync(...a) {
      opened++;
      return fs.openSync(...a);
    },
    closeSync(fd) {
      fs.closeSync(fd);
      closed++;
      throw Error("SECRET_CLOSE");
    },
  });
  try {
    const r = api.captureNestedSeal({ appRoot: f.root }, f.clock);
    assert.equal(r.state, "failed");
    assert(r.receipt.incomplete);
    assert.equal(r.receipt.pendingFD, 1);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    assert(!JSON.stringify(r).includes("SECRET"));
    assert.throws(() => api.captureNestedSeal({ appRoot: f.root }, f.clock));
  } finally {
    f.clean();
  }
});
test("target directory replacement refused before following outside readdir", () => {
  const f = fixture(),
    outside = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "outside-seal-"));
  let armed = false,
    swapped = false,
    touched = false;
  const target = path.join(f.root, "Contents/Resources");
  const api = realm({
    ...fs,
    lstatSync(file) {
      const st = fs.lstatSync(file);
      if (file === target && !armed) {
        armed = true;
        return st;
      }
      if (armed && !swapped && file === f.root) {
        swapped = true;
        fs.renameSync(target, target + ".old");
        fs.symlinkSync(outside, target);
      }
      return st;
    },
    readdirSync(file) {
      if (swapped && file === target) touched = true;
      return fs.readdirSync(file);
    },
  });
  try {
    assert.equal(api.captureNestedSeal({ appRoot: f.root }, f.clock).state, "failed");
    assert(swapped);
    assert.equal(touched, false);
  } finally {
    f.clean();
    fs.rmSync(outside, { recursive: true });
  }
});
for (const mode of ["deadline", "cancelled"])
  test("final digest " + mode + " cannot issue snapshot", () => {
    const f = fixture();
    const api = realm(fs, {
      ...crypto,
      createHash(...args) {
        const h = crypto.createHash(...args),
          original = h.digest,
          update = h.update;
        let final = false;
        h.update = function (bytes, ...rest) {
          if (typeof bytes === "string" && bytes.startsWith('[{"path"')) final = true;
          return Reflect.apply(update, h, [bytes, ...rest]);
        };
        h.digest = function (...a) {
          const value = Reflect.apply(original, h, a);
          if (final) {
            if (mode === "deadline") f.expire();
            else f.cancel();
          }
          return value;
        };
        return h;
      },
    });
    try {
      const r = api.captureNestedSeal({ appRoot: f.root }, f.clock);
      assert.equal(r.state, "failed");
      assert.equal(r.receipt.failure, mode);
      assert.equal(r.snapshot, undefined);
    } finally {
      f.clean();
    }
  });
test("reentrant clock callback cannot acquire a second capture", () => {
  const f = fixture(),
    api = realm();
  let attempts = 0;
  const clock = {
    ...f.clock,
    now() {
      attempts++;
      if (attempts === 1) assert.throws(() => api.captureNestedSeal({ appRoot: f.root }, clock));
      return 1;
    },
  };
  try {
    capture(api, { ...f, clock });
    assert(attempts > 0);
  } finally {
    f.clean();
  }
});
test("canonical protected paths use UTF8 order and separate fixed hash domains", () => {
  const f = fixture(),
    updates = [];
  const hashing = {
    ...crypto,
    createHash(...args) {
      const h = crypto.createHash(...args),
        update = h.update;
      h.update = function (bytes, ...rest) {
        if (typeof bytes === "string") updates.push(bytes);
        return Reflect.apply(update, h, [bytes, ...rest]);
      };
      return h;
    },
  };
  try {
    put(path.join(f.root, "Contents/Resources/\ue000"));
    put(path.join(f.root, "Contents/Resources/\u{10000}"));
    const result = capture(realm(fs, hashing), f);
    const json = updates.find((v) => v.startsWith('[{"path"') && v.includes("sha256"));
    const paths = JSON.parse(json).map((r) => r.path);
    assert(
      paths.indexOf("Contents/Resources/\ue000") < paths.indexOf("Contents/Resources/\u{10000}"),
    );
    assert(updates.includes("rea-nested-protected-v1\0"));
    assert(updates.includes("rea-nested-link-graph-v1\0"));
    assert.equal(
      result.evidence.protectedDigest,
      crypto.createHash("sha256").update("rea-nested-protected-v1\0").update(json).digest("hex"),
    );
    assert.notEqual(
      result.evidence.protectedDigest,
      crypto.createHash("sha256").update("rea-nested-link-graph-v1\0").update(json).digest("hex"),
    );
  } finally {
    f.clean();
  }
});
test("malformed clock throws pure refusal after spending job before getters and without IO", () => {
  let reads = 0,
    reentered = false;
  const api = realm({
    ...fs,
    lstatSync() {
      reads++;
      throw Error("unexpected IO");
    },
  });
  const clock = {
    originalEnd: NaN,
    get now() {
      reentered = true;
      assert.throws(() => api.captureNestedSeal({ appRoot: "/fixed" }, clock));
      return () => 1;
    },
    wait: async (p) => p,
    aborted: () => false,
  };
  assert.throws(() => api.captureNestedSeal({ appRoot: "/fixed" }, clock));
  assert(reentered);
  assert.equal(reads, 0);
  assert.throws(() => api.captureNestedSeal({ appRoot: "/fixed" }, clock));
});

test("expired admission records one attempted scan without filesystem IO", () => {
  let reads = 0;
  const f = fixture(),
    api = realm({
      ...fs,
      lstatSync() {
        reads++;
        throw Error();
      },
    });
  try {
    f.expire();
    const r = api.captureNestedSeal({ appRoot: f.root }, f.clock);
    assert.equal(r.state, "failed");
    assert.equal(r.receipt.scansAttempted, 1);
    assert.equal(r.receipt.failure, "deadline");
    assert.equal(reads, 0);
  } finally {
    f.clean();
  }
});

test("unrelated sibling creation does not change canonical ancestor identity", () => {
  const f = fixture();
  const sibling = f.root + "-unrelated";
  let changed = false;
  const api = realm({
    ...fs,
    readdirSync(file) {
      if (!changed && file === f.root) {
        changed = true;
        fs.mkdirSync(sibling);
      }
      return fs.readdirSync(file);
    },
  });
  try {
    assert.equal(api.captureNestedSeal({ appRoot: f.root }, f.clock).state, "captured");
  } finally {
    fs.rmSync(sibling, { recursive: true, force: true });
    f.clean();
  }
});

test("ancestor identity, permissions and type changes remain refused", () => {
  for (const field of ["ino", "uid", "mode", "type"]) {
    const f = fixture();
    let changed = false;
    const parent = path.dirname(f.root);
    const api = realm({
      ...fs,
      readdirSync(file) {
        if (file === f.root) changed = true;
        return fs.readdirSync(file);
      },
      lstatSync(file) {
        const value = fs.lstatSync(file);
        if (!changed || file !== parent) return value;
        return new Proxy(value, {
          get(target, key) {
            if (field === "type" && key === "isDirectory") return () => false;
            if (key === field) return Reflect.get(target, key) + 1;
            return Reflect.get(target, key);
          },
        });
      },
    });
    try {
      assert.equal(api.captureNestedSeal({ appRoot: f.root }, f.clock).state, "failed");
    } finally {
      f.clean();
    }
  }
});

test("owned app directory mutation remains full-metadata drift", () => {
  const f = fixture();
  let changed = false;
  const api = realm({
    ...fs,
    readdirSync(file) {
      const names = fs.readdirSync(file);
      if (!changed && file === f.root) {
        changed = true;
        fs.mkdirSync(path.join(f.root, "unexpected"));
      }
      return names;
    },
  });
  try {
    assert.equal(api.captureNestedSeal({ appRoot: f.root }, f.clock).state, "failed");
  } finally {
    f.clean();
  }
});
