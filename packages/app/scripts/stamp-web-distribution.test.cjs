"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { stampWebDistribution } = require("./stamp-web-distribution.cjs");

function withExportedWebApp(run) {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), "openkals-web-stamp-"));
  fs.writeFileSync(
    path.join(distDir, "index.html"),
    '<meta name="apple-mobile-web-app-title" content="openKals" /><title>openKals</title><p>openkals:// stays</p>',
  );
  fs.writeFileSync(
    path.join(distDir, "manifest.json"),
    JSON.stringify({ name: "openKals", short_name: "openKals", id: "/", start_url: "/" }),
  );
  try {
    run(distDir);
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
}

for (const [selector, productName] of [
  ["self-hosted", "openKals"],
  ["official", "open-Factory"],
]) {
  test(`stamps the ${selector} rendered web identity`, () => {
    withExportedWebApp((distDir) => {
      const result = stampWebDistribution({
        distDir,
        environment: { OPENKALS_DISTRIBUTION: selector },
      });
      assert.equal(result.productName, productName);
      assert.match(
        fs.readFileSync(path.join(distDir, "index.html"), "utf8"),
        new RegExp(`content="${productName}"`),
      );
      assert.match(
        fs.readFileSync(path.join(distDir, "index.html"), "utf8"),
        new RegExp(`<title>${productName}</title>`),
      );
      assert.match(fs.readFileSync(path.join(distDir, "index.html"), "utf8"), /openkals:\/\//);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(distDir, "manifest.json"), "utf8")), {
        name: productName,
        short_name: productName,
        id: "/",
        start_url: "/",
      });
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(distDir, "distribution.json"), "utf8")),
        {
          schemaVersion: 1,
          id: selector,
          productName,
          officialAccount: selector === "official",
          officialUpdater: selector === "official",
        },
      );
    });
  });
}

test("rejects an invalid selector before changing rendered files", () => {
  withExportedWebApp((distDir) => {
    const indexPath = path.join(distDir, "index.html");
    const before = fs.readFileSync(indexPath, "utf8");
    assert.throws(
      () =>
        stampWebDistribution({
          distDir,
          environment: { OPENKALS_DISTRIBUTION: "enterprise" },
        }),
      /must be exactly "official" or "self-hosted"/,
    );
    assert.equal(fs.readFileSync(indexPath, "utf8"), before);
  });
});

test("fails before writing when the exported document title is missing", () => {
  withExportedWebApp((distDir) => {
    const indexPath = path.join(distDir, "index.html");
    fs.writeFileSync(indexPath, '<meta name="apple-mobile-web-app-title" content="openKals" />');
    const before = fs.readFileSync(indexPath, "utf8");
    assert.throws(
      () =>
        stampWebDistribution({
          distDir,
          environment: { OPENKALS_DISTRIBUTION: "official" },
        }),
      /missing a document title/,
    );
    assert.equal(fs.readFileSync(indexPath, "utf8"), before);
    assert.equal(fs.existsSync(path.join(distDir, "distribution.json")), false);
  });
});
