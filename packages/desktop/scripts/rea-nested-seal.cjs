// Build-only nested seal evidence. No signer, process, or runtime admission ports.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const jobs = new WeakMap(),
  snapshots = new WeakMap();
const MUTABLE = ["Contents/MacOS/open-Factory", "Contents/_CodeSignature/CodeResources"];
const MANIFEST = "Contents/Resources/rea/runtime-manifest.json";
// Reviewed historical R7 graph, expected only for the pinned Electron layout.
const LINKS = [
  {
    path: "Contents/Frameworks/Electron Framework.framework/Electron Framework",
    target: "Versions/Current/Electron Framework",
    resolvedRelative:
      "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Electron Framework.framework/Helpers",
    target: "Versions/Current/Helpers",
    resolvedRelative: "Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Electron Framework.framework/Libraries",
    target: "Versions/Current/Libraries",
    resolvedRelative: "Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Electron Framework.framework/Resources",
    target: "Versions/Current/Resources",
    resolvedRelative: "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Electron Framework.framework/Versions/Current",
    target: "A",
    resolvedRelative: "Contents/Frameworks/Electron Framework.framework/Versions/A",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Mantle.framework/Mantle",
    target: "Versions/Current/Mantle",
    resolvedRelative: "Contents/Frameworks/Mantle.framework/Versions/A/Mantle",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Mantle.framework/Resources",
    target: "Versions/Current/Resources",
    resolvedRelative: "Contents/Frameworks/Mantle.framework/Versions/A/Resources",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Mantle.framework/Versions/Current",
    target: "A",
    resolvedRelative: "Contents/Frameworks/Mantle.framework/Versions/A",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/ReactiveObjC.framework/ReactiveObjC",
    target: "Versions/Current/ReactiveObjC",
    resolvedRelative: "Contents/Frameworks/ReactiveObjC.framework/Versions/A/ReactiveObjC",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/ReactiveObjC.framework/Resources",
    target: "Versions/Current/Resources",
    resolvedRelative: "Contents/Frameworks/ReactiveObjC.framework/Versions/A/Resources",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/ReactiveObjC.framework/Versions/Current",
    target: "A",
    resolvedRelative: "Contents/Frameworks/ReactiveObjC.framework/Versions/A",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Squirrel.framework/Resources",
    target: "Versions/Current/Resources",
    resolvedRelative: "Contents/Frameworks/Squirrel.framework/Versions/A/Resources",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Squirrel.framework/Squirrel",
    target: "Versions/Current/Squirrel",
    resolvedRelative: "Contents/Frameworks/Squirrel.framework/Versions/A/Squirrel",
    status: "inside",
  },
  {
    path: "Contents/Frameworks/Squirrel.framework/Versions/Current",
    target: "A",
    resolvedRelative: "Contents/Frameworks/Squirrel.framework/Versions/A",
    status: "inside",
  },
];
const digest = (domain, value) =>
  createHash("sha256").update(domain).update(JSON.stringify(value)).digest("hex");
function frozen(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}
const metadata = (s) => [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.mtimeMs, s.ctimeMs];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function requireThat(ok) {
  assert(ok);
}
function fault(s, code, uncertain = false) {
  if (!s.failure) s.failure = code;
  s.incomplete ||= uncertain || s.fds.size > 0;
}
function fence(s) {
  if (!(Reflect.apply(s.now, s.clock, []) < s.end)) {
    fault(s, "deadline");
    throw Error();
  }
  if (Reflect.apply(s.aborted, s.clock, [])) {
    fault(s, "cancelled");
    throw Error();
  }
  requireThat(!s.failure && !s.incomplete && s.fds.size === 0);
}
function within(s) {
  // IO already acquired may finish its bounded close transaction; no next chunk
  // or path operation is admitted after work cancellation/original deadline.
  if (!(Reflect.apply(s.now, s.clock, []) < s.end)) {
    fault(s, "deadline");
    throw Error();
  }
  if (Reflect.apply(s.aborted, s.clock, [])) {
    fault(s, "cancelled");
    throw Error();
  }
  requireThat(!s.failure);
}
function stat(s, file) {
  within(s);
  return fs.lstatSync(file);
}
// Outside ancestors establish path identity; their unrelated children may change.
// Owned app directories retain complete metadata drift checks.
function directoryMatches(s, file, actual, expected) {
  const observed = metadata(actual);
  return file === s.root || file.startsWith(s.root + path.sep)
    ? equal(observed, expected)
    : equal(observed.slice(0, 4), expected.slice(0, 4));
}
function parentChain(s, file, dirs) {
  const parent = path.dirname(file);
  let current = path.parse(parent).root;
  for (const name of parent.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    const actual = stat(s, current),
      expected = dirs.get(current);
    requireThat(
      expected &&
        actual.isDirectory() &&
        !actual.isSymbolicLink() &&
        directoryMatches(s, current, actual, expected),
    );
  }
}
function regularHash(s, file, before, dirs) {
  parentChain(s, file, dirs);
  within(s);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    fault(s, "io", true);
    throw Error();
  }
  s.fds.add(fd);
  try {
    const opened = fs.fstatSync(fd);
    requireThat(
      opened.isFile() &&
        opened.nlink === 1 &&
        opened.uid === process.getuid() &&
        equal(metadata(opened), before),
    );
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(1048576);
    let offset = 0;
    while (offset < opened.size) {
      within(s);
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, opened.size - offset), offset);
      requireThat(n > 0);
      offset += n;
      hash.update(buffer.subarray(0, n));
    }
    within(s);
    requireThat(fs.readSync(fd, buffer, 0, 1, offset) === 0);
    requireThat(equal(before, metadata(fs.fstatSync(fd))));
    parentChain(s, file, dirs);
    requireThat(equal(before, metadata(stat(s, file))));
    return hash.digest("hex");
  } finally {
    try {
      fs.closeSync(fd);
      s.fds.delete(fd);
    } catch {
      fault(s, "io", true);
    }
  }
}
function graph(rows) {
  const links = rows.filter((r) => r.type === "link");
  requireThat(links.length === LINKS.length);
  requireThat(
    equal(
      links.map(({ path: rel, target }) => ({ path: rel, target })),
      LINKS.map(({ path: rel, target }) => ({ path: rel, target })),
    ),
  );
  const map = new Map(rows.map((r) => [r.path, r]));
  for (const link of links) {
    let parts = path.posix
      .dirname(link.path)
      .split("/")
      .filter((p) => p !== ".");
    let queue = link.target.split("/"),
      hops = 0;
    const seen = new Set();
    requireThat(!path.posix.isAbsolute(link.target));
    while (queue.length) {
      const part = queue.shift();
      if (!part || part === ".") continue;
      if (part === "..") {
        requireThat(parts.length > 0);
        parts.pop();
        continue;
      }
      parts.push(part);
      const key = parts.join("/"),
        row = map.get(key);
      requireThat(row);
      if (row.type === "link") {
        requireThat(++hops <= 32 && !seen.has(key) && !path.posix.isAbsolute(row.target));
        seen.add(key);
        parts.pop();
        queue = row.target.split("/").concat(queue);
      } else if (queue.length) requireThat(row.type === "directory");
    }
    requireThat(parts.join("/") === LINKS.find((r) => r.path === link.path).resolvedRelative);
  }
}
function scan(s) {
  const rows = [],
    dirs = new Map(),
    links = new Map();
  let phase = "root",
    total = 0,
    max = 0;
  try {
    let current = path.parse(s.root).root;
    // Canonical ancestor components never traverse an unverified symlink.
    dirs.set(current, metadata(stat(s, current)));
    for (const name of s.root.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, name);
      const st = stat(s, current);
      requireThat(st.isDirectory() && !st.isSymbolicLink());
      dirs.set(current, metadata(st));
    }
    requireThat(stat(s, s.root).uid === process.getuid());
    function walk(file, rel, depth) {
      phase = "layout";
      within(s);
      requireThat(depth <= 32 && Buffer.byteLength(rel) <= 4096 && rows.length < 81934);
      parentChain(s, file, dirs);
      const st = stat(s, file),
        meta = metadata(st);
      requireThat(st.uid === process.getuid());
      let type = "other";
      if (st.isSymbolicLink()) type = "link";
      else if (st.isDirectory()) type = "directory";
      else if (st.isFile()) type = "regular";
      requireThat(type !== "other");
      const row = { path: rel, type, metadata: meta };
      rows.push(row);
      if (type === "directory") {
        dirs.set(file, meta);
        parentChain(s, file, dirs);
        const target = stat(s, file);
        requireThat(
          target.isDirectory() && !target.isSymbolicLink() && equal(metadata(target), meta),
        );
        within(s);
        const names = fs.readdirSync(file).sort();
        for (const name of names) {
          requireThat(name !== "." && name !== ".." && !name.includes("/"));
          walk(path.join(file, name), rel ? rel + "/" + name : name, depth + 1);
        }
      } else if (type === "link") {
        phase = "link_graph";
        parentChain(s, file, dirs);
        within(s);
        row.target = fs.readlinkSync(file);
        requireThat(Buffer.byteLength(row.target) <= 4096 && !row.target.includes("\0"));
        links.set(file, row.target);
      } else {
        phase = "bounds";
        requireThat(
          st.nlink === 1 && Number.isSafeInteger(st.size) && st.size >= 0 && st.size <= 268435456,
        );
        total += st.size;
        requireThat(Number.isSafeInteger(total) && total <= 1610612736);
        max = Math.max(max, st.size);
        phase = "io";
        row.sha256 = regularHash(s, file, meta, dirs);
      }
      parentChain(s, file, dirs);
      requireThat(equal(meta, metadata(stat(s, file))));
    }
    walk(s.root, "", 0);
    rows.sort((a, b) => Buffer.compare(Buffer.from(a.path, "utf8"), Buffer.from(b.path, "utf8")));
    const counts = { regular: 0, directory: 0, link: 0 };
    for (const row of rows) counts[row.type]++;
    phase = "bounds";
    requireThat(counts.regular <= 65536 && counts.directory <= 16384 && counts.link === 14);
    phase = "layout";
    const byPath = new Map(rows.map((row) => [row.path, row]));
    for (const rel of [...MUTABLE, MANIFEST]) requireThat(byPath.get(rel)?.type === "regular");
    for (const rel of ["Contents/Frameworks", "Contents/Resources"])
      requireThat(byPath.get(rel)?.type === "directory");
    phase = "link_graph";
    graph(rows);
    phase = "drift";
    for (const row of rows) {
      const file = path.join(s.root, row.path);
      parentChain(s, file, dirs);
      requireThat(equal(row.metadata, metadata(stat(s, file))));
      if (row.type === "link") {
        within(s);
        requireThat(fs.readlinkSync(file) === links.get(file));
      }
    }
    for (const [file, expected] of dirs) {
      parentChain(s, file, dirs);
      const actual = stat(s, file);
      requireThat(
        actual.isDirectory() &&
          !actual.isSymbolicLink() &&
          directoryMatches(s, file, actual, expected),
      );
    }
    const protectedRows = rows.filter((r) => r.type !== "directory" && !MUTABLE.includes(r.path));
    const result = {
      rows,
      dirs,
      counts,
      total,
      max,
      protectedDigest: digest("rea-nested-protected-v1\0", protectedRows),
      linkGraphSha256: digest("rea-nested-link-graph-v1\0", LINKS),
    };
    fence(s);
    return result;
  } catch {
    fault(s, phase);
    throw Error();
  }
}
function receipt(s) {
  return frozen({
    schemaVersion: 1,
    phase: s.phase,
    failure: s.failure || "io",
    incomplete: s.incomplete || s.fds.size > 0,
    pendingFD: s.fds.size,
    scansAttempted: s.scans,
  });
}
function captureNestedSeal(input, clock) {
  assert(
    input &&
      Object.getPrototypeOf(input) === Object.prototype &&
      equal(Object.keys(input), ["appRoot"]),
  );
  assert(clock && typeof clock === "object" && !jobs.has(clock));
  const s = {
    clock,
    root: null,
    end: null,
    now: null,
    aborted: null,
    phase: "capture",
    scans: 1,
    failure: null,
    incomplete: false,
    fds: new Set(),
    compared: false,
    active: true,
  };
  jobs.set(clock, s); // Before any fallible trusted clock callback/getter or IO.
  let validated = false;
  try {
    assert(equal(Object.keys(clock).sort(), ["aborted", "now", "originalEnd", "wait"]));
    s.root = input.appRoot;
    assert(
      typeof s.root === "string" &&
        path.isAbsolute(s.root) &&
        path.resolve(s.root) === s.root &&
        !s.root.includes("\0"),
    );
    s.end = clock.originalEnd;
    s.now = clock.now;
    s.aborted = clock.aborted;
    assert(
      Number.isFinite(s.end) &&
        typeof s.now === "function" &&
        typeof s.aborted === "function" &&
        typeof clock.wait === "function",
    );
    validated = true;
    fence(s);
    s.initial = scan(s);
    const snapshot = Object.freeze({ schemaVersion: 1, kind: "rea-nested-seal-v1" });
    const result = frozen({
      state: "captured",
      snapshot,
      evidence: {
        schemaVersion: 1,
        phase: "capture",
        rootLabel: "owned-app",
        counts: s.initial.counts,
        totalRegularBytes: s.initial.total,
        maxRegularBytes: s.initial.max,
        protectedDigest: s.initial.protectedDigest,
        linkGraphSha256: s.initial.linkGraphSha256,
      },
    });
    fence(s);
    snapshots.set(snapshot, s);
    s.active = false;
    return result;
  } catch {
    if (!validated) {
      s.active = false;
      throw Error("Invalid nested-seal admission");
    }
    fault(s, "io");
    s.active = false;
    return { state: "failed", receipt: receipt(s) };
  }
}
function compareNestedSeal(snapshot, clock) {
  const s = snapshots.get(snapshot);
  assert(s && s.clock === clock && !s.compared && !s.active);
  s.compared = true;
  s.scans = 2;
  s.active = true;
  s.phase = "compare";
  try {
    fence(s);
    const before = s.initial;
    // Re-establish original physical ancestry before reading the second tree.
    for (const [file, meta] of before.dirs) {
      let parent = path.parse(file).root;
      for (const name of path.dirname(file).slice(parent.length).split(path.sep).filter(Boolean)) {
        parent = path.join(parent, name);
        const expected = before.dirs.get(parent),
          actualParent = stat(s, parent);
        requireThat(
          expected &&
            actualParent.isDirectory() &&
            !actualParent.isSymbolicLink() &&
            equal(expected.slice(0, 4), metadata(actualParent).slice(0, 4)),
        );
      }
      const actual = stat(s, file);
      requireThat(
        actual.isDirectory() &&
          !actual.isSymbolicLink() &&
          equal(meta.slice(0, 4), metadata(actual).slice(0, 4)),
      );
    }
    const next = scan(s);
    requireThat(
      equal(
        before.rows.map((r) => [r.path, r.type]),
        next.rows.map((r) => [r.path, r.type]),
      ),
    );
    for (const [file, meta] of before.dirs)
      requireThat(equal(meta.slice(0, 4), next.dirs.get(file)?.slice(0, 4)));
    const mutable = [];
    for (let i = 0; i < before.rows.length; i++) {
      const a = before.rows[i],
        b = next.rows[i];
      if (a.type === "regular" && MUTABLE.includes(a.path)) {
        requireThat(
          a.metadata[2] === b.metadata[2] &&
            a.metadata[3] === b.metadata[3] &&
            a.metadata[4] === b.metadata[4],
        );
        mutable.push({
          path: a.path,
          beforeSha256: a.sha256,
          afterSha256: b.sha256,
          beforeBytes: a.metadata[5],
          afterBytes: b.metadata[5],
        });
      } else if (a.type === "directory")
        requireThat(equal(a.metadata.slice(0, 4), b.metadata.slice(0, 4)));
      else requireThat(equal(a, b));
    }
    // Directory timestamps may change during the authorized root seal, so the
    // cross-scan protected digest covers regular/link policy rather than dirs.
    const result = frozen({
      state: "matched",
      evidence: {
        schemaVersion: 1,
        phase: "compare",
        matched: true,
        counts: next.counts,
        protectedDigest: next.protectedDigest,
        linkGraphSha256: next.linkGraphSha256,
        mutableRootRows: mutable,
      },
    });
    fence(s);
    s.active = false;
    return result;
  } catch {
    fault(s, "drift");
    s.active = false;
    return { state: "failed", receipt: receipt(s) };
  }
}
module.exports = { captureNestedSeal, compareNestedSeal };
