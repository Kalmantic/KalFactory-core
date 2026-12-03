import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageBundledOpenWiki } from "./stage-bundled-openwiki.mjs";
const sourceDesktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function fixture() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "openkals-openwiki-stage-"));
  const seed = path.join(root, "vendor", "openwiki");
  try {
    fs.mkdirSync(seed, { recursive: true });
    for (const name of ["package.json", "package-lock.json"])
      fs.copyFileSync(path.join(sourceDesktop, "vendor", "openwiki", name), path.join(seed, name));
    return {
      root,
      seed,
      stage: path.join(root, "resources", "bundled-openwiki"),
      cleanup: () => {
        fs.rmSync(root, { recursive: true });
        assert.throws(() => fs.lstatSync(root), { code: "ENOENT" });
      },
    };
  } catch (error) {
    fs.rmSync(root, { recursive: true });
    throw error;
  }
}
/** Inert synthetic files only, never imported or loaded. @param {string} stage @param {boolean} native */
function installed(stage, native) {
  const cli = path.join(stage, "node_modules", "openwiki", "dist", "cli", "cli.js");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, "inert synthetic CLI");
  if (native) {
    const addon = path.join(
      stage,
      "node_modules",
      "better-sqlite3",
      "build",
      "Release",
      "better_sqlite3.node",
    );
    fs.mkdirSync(path.dirname(addon), { recursive: true });
    fs.writeFileSync(addon, "inert synthetic addon");
  }
}
test("stages exact seed in a canonical portable OS temporary fixture", () => {
  const f = fixture();
  try {
    assert.equal(path.dirname(f.root), fs.realpathSync(os.tmpdir()));
    assert.equal(fs.realpathSync(f.root), f.root);
    assert(path.basename(f.root).startsWith("openkals-openwiki-stage-"));
    let calls = 0;
    assert.equal(
      stageBundledOpenWiki({
        desktopRoot: f.root,
        runNpm: (args, options) => {
          calls++;
          assert.deepEqual(args, ["ci", "--omit=dev", "--no-fund", "--no-audit"]);
          assert.equal(options.cwd, f.stage);
          assert.equal(options.stdio, "inherit");
          assert.equal(options.env.npm_config_ignore_scripts, "");
          for (const name of ["package.json", "package-lock.json"])
            assert(
              fs
                .readFileSync(path.join(f.stage, name))
                .equals(fs.readFileSync(path.join(f.seed, name))),
              "Portable stage must receive exact seed bytes",
            );
          installed(f.stage, true);
          return { status: 0 };
        },
      }),
      f.stage,
    );
    assert.equal(calls, 1);
    for (const name of ["package.json", "package-lock.json"])
      assert(
        fs.readFileSync(path.join(f.stage, name)).equals(fs.readFileSync(path.join(f.seed, name))),
        "Portable stage must retain exact seed bytes",
      );
  } finally {
    f.cleanup();
  }
});
test("stages the reviewed seed using npm ci with unchanged lifecycle policy", () => {
  const f = fixture();
  try {
    const expected = ["package.json", "package-lock.json"].map((name) =>
      fs.readFileSync(path.join(f.seed, name)),
    );
    const outside = path.join(f.root, "owned-outside-bin");
    fs.writeFileSync(outside, "preserve outside bin");
    let calls = 0;
    /** @type {import('./stage-bundled-openwiki.mjs').RunNpm} */
    const runNpm = (args, options) => {
      assert.deepEqual(args, ["ci", "--omit=dev", "--no-fund", "--no-audit"]);
      assert.equal(options.cwd, f.stage);
      assert.equal(options.stdio, "inherit");
      assert.equal(options.env.npm_config_ignore_scripts, "");
      assert.equal(fs.readFileSync(path.join(f.stage, ".npmrc"), "utf8"), "ignore-scripts=false\n");
      for (const [index, name] of ["package.json", "package-lock.json"].entries())
        assert(
          fs.readFileSync(path.join(f.stage, name)).equals(expected[index]),
          "Exact seed must precede command admission",
        );
      calls++;
      installed(f.stage, true);
      const bin = path.join(f.stage, "node_modules", ".bin");
      fs.mkdirSync(bin);
      fs.symlinkSync(outside, path.join(bin, "openwiki"));
      fs.writeFileSync(path.join(f.stage, "node_modules", "keep.txt"), "preserve sibling");
      return { status: 0 };
    };
    assert.equal(stageBundledOpenWiki({ desktopRoot: f.root, runNpm }), f.stage);
    assert.equal(calls, 1);
    assert.throws(() => fs.lstatSync(path.join(f.stage, "node_modules", ".bin")), {
      code: "ENOENT",
    });
    assert.equal(fs.readFileSync(outside, "utf8"), "preserve outside bin");
    assert.equal(
      fs.readFileSync(path.join(f.stage, "node_modules", "keep.txt"), "utf8"),
      "preserve sibling",
    );
    for (const [index, name] of ["package.json", "package-lock.json"].entries()) {
      assert(
        fs.readFileSync(path.join(f.stage, name)).equals(expected[index]),
        "Staged seed must remain exact",
      );
      assert(
        fs.readFileSync(path.join(f.seed, name)).equals(expected[index]),
        "Checked-in seed must remain exact",
      );
    }
  } finally {
    f.cleanup();
  }
});

test("rejects missing malformed and inconsistent seed before reset or command", () => {
  /** @type {((f:ReturnType<typeof fixture>)=>void)[]} */
  const mutations = [
    (f) => fs.unlinkSync(path.join(f.seed, "package-lock.json")),
    (f) => fs.writeFileSync(path.join(f.seed, "package.json"), "{bad"),
    (f) => {
      const file = path.join(f.seed, "package-lock.json");
      const lock = JSON.parse(fs.readFileSync(file, "utf8"));
      lock.packages[""].dependencies.openwiki = "0.3.4";
      fs.writeFileSync(file, JSON.stringify(lock));
    },
    (f) => {
      const file = path.join(f.seed, "package-lock.json");
      const lock = JSON.parse(fs.readFileSync(file, "utf8"));
      lock.version = "9.0.0";
      fs.writeFileSync(file, JSON.stringify(lock));
    },
    (f) => {
      const file = path.join(f.seed, "package-lock.json");
      const lock = JSON.parse(fs.readFileSync(file, "utf8"));
      lock.packages[""].version = "9.0.0";
      fs.writeFileSync(file, JSON.stringify(lock));
    },
    (f) => {
      const file = path.join(f.seed, "package-lock.json");
      const lock = JSON.parse(fs.readFileSync(file, "utf8"));
      lock.packages["node_modules/openwiki"].version = "9.0.0";
      fs.writeFileSync(file, JSON.stringify(lock));
    },
    (f) => {
      const file = path.join(f.seed, "package.json");
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      pkg.dependencies.openwiki = "9.0.0";
      fs.writeFileSync(file, JSON.stringify(pkg));
    },
    (f) => {
      const file = path.join(f.seed, "package.json");
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      pkg.scripts = { install: "unapproved" };
      fs.writeFileSync(file, JSON.stringify(pkg));
    },
  ];
  for (const mutate of mutations) {
    const f = fixture();
    try {
      fs.mkdirSync(f.stage, { recursive: true });
      const sentinel = path.join(f.stage, "preserve.txt");
      fs.writeFileSync(sentinel, "old stage");
      mutate(f);
      let calls = 0;
      assert.throws(() =>
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: () => {
            calls++;
            throw new Error("Must not run");
          },
        }),
      );
      assert.equal(calls, 0);
      assert.equal(fs.readFileSync(sentinel, "utf8"), "old stage");
    } finally {
      f.cleanup();
    }
  }
});

test("rejects staging ancestor and destination symlinks without resetting their targets", () => {
  for (const ancestor of [true, false]) {
    const f = fixture();
    try {
      const outside = path.join(f.root, "owned-outside");
      fs.mkdirSync(outside);
      const sentinel = path.join(outside, "preserve.txt");
      fs.writeFileSync(sentinel, "untouched");
      const link = ancestor ? path.join(f.root, "resources") : f.stage;
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(outside, link);
      let calls = 0;
      assert.throws(() =>
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: () => {
            calls++;
            return { status: 0 };
          },
        }),
      );
      assert.equal(calls, 0);
      assert.equal(fs.readFileSync(sentinel, "utf8"), "untouched");
      assert(fs.lstatSync(link).isSymbolicLink());
    } finally {
      f.cleanup();
    }
  }
});

test("rejects symlink and oversized seed files before reset", () => {
  for (const oversized of [true, false]) {
    const f = fixture();
    try {
      fs.mkdirSync(f.stage, { recursive: true });
      const sentinel = path.join(f.stage, "preserve.txt");
      fs.writeFileSync(sentinel, "old stage");
      const lock = path.join(f.seed, "package-lock.json");
      if (oversized) fs.writeFileSync(lock, Buffer.alloc(1048577, 32));
      else {
        const target = path.join(f.root, "owned-lock.json");
        fs.renameSync(lock, target);
        fs.symlinkSync(target, lock);
      }
      let calls = 0;
      assert.throws(() =>
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: () => {
            calls++;
            return { status: 0 };
          },
        }),
      );
      assert.equal(calls, 0);
      assert.equal(fs.readFileSync(sentinel, "utf8"), "old stage");
    } finally {
      f.cleanup();
    }
  }
});

test("retains failed ci stages without retry or cleanup", () => {
  /** @type {import('./stage-bundled-openwiki.mjs').NpmResult[]} */
  const results = [
    { status: 1 },
    { status: null },
    { status: 0, error: new Error("synthetic port error") },
  ];
  for (const result of results) {
    const f = fixture();
    try {
      let calls = 0;
      assert.throws(
        () =>
          stageBundledOpenWiki({
            desktopRoot: f.root,
            runNpm: (args) => {
              calls++;
              assert.deepEqual(args, ["ci", "--omit=dev", "--no-fund", "--no-audit"]);
              fs.mkdirSync(path.join(f.stage, "node_modules", ".bin"), { recursive: true });
              return result;
            },
          }),
        /Failed to install bundled OpenWiki CLI/,
      );
      assert.equal(calls, 1);
      assert(fs.lstatSync(path.join(f.stage, "node_modules", ".bin")).isDirectory());
      assert(
        fs
          .readFileSync(path.join(f.stage, "package-lock.json"))
          .equals(fs.readFileSync(path.join(f.seed, "package-lock.json"))),
      );
    } finally {
      f.cleanup();
    }
  }
});

test("rejects changed ci seed bytes without repair", () => {
  for (const name of ["package.json", "package-lock.json"]) {
    const f = fixture();
    try {
      const expected = fs.readFileSync(path.join(f.seed, name));
      let calls = 0;
      assert.throws(
        () =>
          stageBundledOpenWiki({
            desktopRoot: f.root,
            runNpm: () => {
              calls++;
              installed(f.stage, true);
              fs.appendFileSync(path.join(f.stage, name), " ");
              return { status: 0 };
            },
          }),
        /seed bytes changed/,
      );
      assert.equal(calls, 1);
      assert.equal(fs.statSync(path.join(f.stage, name)).size, expected.length + 1);
      assert(fs.readFileSync(path.join(f.seed, name)).equals(expected));
    } finally {
      f.cleanup();
    }
  }
});

test("rejects missing directory and symlink CLI without rebuilding", () => {
  for (const kind of ["missing", "directory", "symlink"]) {
    const f = fixture();
    try {
      let calls = 0;
      assert.throws(() =>
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: () => {
            calls++;
            const cli = path.join(f.stage, "node_modules", "openwiki", "dist", "cli", "cli.js");
            fs.mkdirSync(path.dirname(cli), { recursive: true });
            if (kind === "directory") fs.mkdirSync(cli);
            if (kind === "symlink") {
              const target = path.join(f.root, "owned-cli");
              fs.writeFileSync(target, "inert");
              fs.symlinkSync(target, cli);
            }
            return { status: 0 };
          },
        }),
      );
      assert.equal(calls, 1);
    } finally {
      f.cleanup();
    }
  }
});

test("rejects destination replacement during ci without deleting the replacement target", () => {
  const f = fixture();
  try {
    const outside = path.join(f.root, "owned-replacement");
    const bin = path.join(outside, "node_modules", ".bin");
    fs.mkdirSync(bin, { recursive: true });
    let calls = 0;
    assert.throws(() =>
      stageBundledOpenWiki({
        desktopRoot: f.root,
        runNpm: () => {
          calls++;
          fs.renameSync(f.stage, path.join(f.root, "failed-stage"));
          fs.symlinkSync(outside, f.stage);
          return { status: 0 };
        },
      }),
    );
    assert.equal(calls, 1);
    assert(fs.lstatSync(bin).isDirectory());
    assert(fs.lstatSync(f.stage).isSymbolicLink());
  } finally {
    f.cleanup();
  }
});

test("preserves conditional rebuild policy and missing-addon warning without native claims", () => {
  for (const repaired of [false, true]) {
    const f = fixture();
    try {
      let calls = 0;
      assert.equal(
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: (args, options) => {
            calls++;
            assert.equal(options.cwd, f.stage);
            assert.equal(options.stdio, "inherit");
            assert.equal(options.env.npm_config_ignore_scripts, "");
            if (calls === 1) {
              assert.deepEqual(args, ["ci", "--omit=dev", "--no-fund", "--no-audit"]);
              installed(f.stage, false);
              return { status: 0 };
            }
            assert.deepEqual(args, ["rebuild", "better-sqlite3"]);
            if (repaired) installed(f.stage, true);
            return { status: repaired ? 0 : 1 };
          },
        }),
        f.stage,
      );
      assert.equal(calls, 2);
      assert.equal(
        fs.existsSync(
          path.join(
            f.stage,
            "node_modules",
            "better-sqlite3",
            "build",
            "Release",
            "better_sqlite3.node",
          ),
        ),
        repaired,
      );
    } finally {
      f.cleanup();
    }
  }
});

test("rejects changed seed bytes after conditional rebuild", () => {
  const f = fixture();
  try {
    let calls = 0;
    assert.throws(
      () =>
        stageBundledOpenWiki({
          desktopRoot: f.root,
          runNpm: () => {
            calls++;
            if (calls === 1) {
              installed(f.stage, false);
              return { status: 0 };
            }
            fs.appendFileSync(path.join(f.stage, "package-lock.json"), " ");
            return { status: 0 };
          },
        }),
      /seed bytes changed/,
    );
    assert.equal(calls, 2);
    assert.equal(
      fs.statSync(path.join(f.stage, "package-lock.json")).size,
      fs.statSync(path.join(f.seed, "package-lock.json")).size + 1,
    );
  } finally {
    f.cleanup();
  }
});
