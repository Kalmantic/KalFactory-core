const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const REA_VERSION = "6.5.0";
const REA_ARCHIVE_SHA256 = "531717a06e92ca651aab52691190f916fac044272c01f875e22c5e293218e699";
const REA_INTEGRITY =
  "sha512-C6BG7LyrAdR74mSjertM6PrxJkcNZ2bfQNOJornPo9erDEp2tyPRVYPnV5Yodr+1RqewCQla68WulXlVnveD+A==";
const REA_LOCK_SHA256 = "a7f3278c6c702b02e44132af1d797858f28708f5fbec4b51523eee1d3eecd68a";
// Independently audited first stage. Regenerating an inventory cannot bless a
// modified cached payload; changes require a newly reviewed source pin.
const REA_MANIFEST_SHA256 = "968bb4342564f95738db1ebd3e5758c63cdf61534a24d5c0c46e43f9a306c573";
const exclusions = ["all node_modules/.bin directories", "node_modules/rea-agents/native/windows"];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function excluded(relative) {
  return (
    /(^|\/)node_modules\/\.bin(?:\/|$)/u.test(relative) ||
    relative === "node_modules/rea-agents/native/windows" ||
    relative.startsWith("node_modules/rea-agents/native/windows/")
  );
}

// Inspect inert bytes only. Never require/import a package from this tree.
function inventory(root, omitExcluded = false) {
  const files = [];
  if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) {
    throw new Error("REA root must be a regular directory");
  }
  function visit(relative) {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      const rel = relative ? `${relative}/${name}` : name;
      if (rel === "manifest.json") continue;
      if (omitExcluded && excluded(rel)) continue;
      if (excluded(rel)) throw new Error(`Excluded REA payload present: ${rel}`);
      const full = path.join(root, rel);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`REA symlink rejected: ${rel}`);
      if (stat.isDirectory()) visit(rel);
      else if (!stat.isFile()) throw new Error(`REA special file rejected: ${rel}`);
      else {
        if (/\.(?:node|dylib|dll|exe)$/iu.test(name))
          throw new Error(`REA native payload rejected: ${rel}`);
        const data = fs.readFileSync(full);
        files.push({ path: rel, bytes: data.length, sha256: hash(data) });
      }
    }
  }
  visit("");
  return files;
}

function createManifest(root) {
  const files = inventory(root);
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const rea = JSON.parse(
    fs.readFileSync(path.join(root, "node_modules/rea-agents/package.json"), "utf8"),
  );
  if (
    hash(fs.readFileSync(path.join(root, "package-lock.json"))) !== REA_LOCK_SHA256 ||
    rea.name !== "rea-agents" ||
    rea.version !== REA_VERSION ||
    lock.packages?.["node_modules/rea-agents"]?.integrity !== REA_INTEGRITY
  ) {
    throw new Error("REA version, lock or registry integrity changed");
  }
  const dependencies = files
    .filter((file) => /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/u.test(file.path))
    .map((file) => {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, file.path), "utf8"));
      const directory = file.path.slice(0, -"package.json".length);
      return {
        path: directory,
        name: pkg.name ?? null,
        version: pkg.version ?? null,
        declaredLicense: pkg.license ?? null,
        notices: files
          .filter(
            (item) =>
              item.path.startsWith(directory) &&
              /^(?:licen[cs]e|copying|notice)(?:\.|$)/iu.test(item.path.slice(directory.length)),
          )
          .map((item) => item.path),
      };
    });
  return {
    schemaVersion: 1,
    package: "rea-agents",
    version: REA_VERSION,
    archiveSha256: REA_ARCHIVE_SHA256,
    integrity: REA_INTEGRITY,
    lockSha256: REA_LOCK_SHA256,
    experimental: true,
    runtimeVerified: false,
    requirements: [
      "macOS arm64",
      "installed matching Apple Swift compiler and SDK",
      "isolated runtime and owned-worker cleanup verification",
    ],
    exclusions,
    dependencies,
    licenseScope:
      "Exact installed metadata and preserved license files; not legal clearance or an assertion that upstream notices cover transitive resolution drift.",
    files,
  };
}

function validateBundle(root, expectedManifestSha256 = REA_MANIFEST_SHA256) {
  const manifestPath = path.join(root, "manifest.json");
  if (!fs.lstatSync(manifestPath).isFile() || fs.lstatSync(manifestPath).isSymbolicLink()) {
    throw new Error("REA manifest must be a regular file");
  }
  const manifestBytes = fs.readFileSync(manifestPath);
  const actual = JSON.parse(manifestBytes.toString("utf8"));
  const expected = createManifest(root);
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error("REA bundle inventory mismatch");
  if (hash(manifestBytes) !== expectedManifestSha256)
    throw new Error("REA audited manifest pin changed");
  return actual;
}

function copyBundle(source, destination, expectedManifestSha256 = REA_MANIFEST_SHA256) {
  const manifest = validateBundle(source, expectedManifestSha256);
  if (fs.existsSync(destination)) throw new Error("REA destination already exists");
  fs.mkdirSync(destination, { mode: 0o700 });
  for (const file of [...manifest.files, { path: "manifest.json" }]) {
    const dest = path.join(destination, file.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(source, file.path), dest, fs.constants.COPYFILE_EXCL);
  }
  validateBundle(destination, expectedManifestSha256);
}

module.exports = {
  REA_VERSION,
  REA_ARCHIVE_SHA256,
  REA_INTEGRITY,
  REA_LOCK_SHA256,
  REA_MANIFEST_SHA256,
  excluded,
  inventory,
  createManifest,
  validateBundle,
  copyBundle,
};
