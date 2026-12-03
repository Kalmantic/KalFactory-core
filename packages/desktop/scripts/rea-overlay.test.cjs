const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createOverlayPlan, emitOverlay, validateOverlay } = require("./rea-overlay.cjs");

// This source-only integration fixture must be the already audited inert payload.
// The optional test locator changes no pin and never installs or imports vendor code.
const baseRoot =
  process.env.OPENKALS_REA_TEST_BASE ?? path.resolve(__dirname, "../resources/bundled-rea");
test(
  "pinned base produces the reviewed four-patch authority overlay without changing source",
  { skip: !fs.existsSync(baseRoot) ? "Optional audited REA payload is not staged" : false },
  () => {
    const plan = createOverlayPlan({ root: baseRoot });
    assert.equal(plan.patches.length, 4);
    assert.equal(
      plan.upstreamTreeHash,
      "affc8acd3ce3ccfacca9536cc4fed5675430d6ca1f0e26eddb7743ef8d538a8c",
    );
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-overlay-test-"));
    try {
      const output = path.join(scratch, "output");
      const result = emitOverlay({ validatedBaseRoot: baseRoot, freshOutputRoot: output });
      assert.equal(
        result.overlayTreeHash,
        "3029533bb4fd77e987529f9880aef8c25637e41c7b61503e2e1470c2fa23b837",
      );
      assert.equal(result.files.length, 7142);
      assert.equal(
        result.manifestSha256,
        "f181e59a612afeeb643c90e7d711d6ddfbd22071be5071a9b65e63bc594249ff",
      );
      assert.deepEqual(
        validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        result,
      );
      assert.deepEqual(createOverlayPlan({ root: baseRoot }), plan);
      // The patched runtime cannot masquerade as the original immutable base.
      assert.throws(
        () => createOverlayPlan({ root: path.join(output, "runtime") }),
        /inventory mismatch/u,
      );
      assert.throws(
        () => emitOverlay({ validatedBaseRoot: baseRoot, freshOutputRoot: output }),
        /already exists/u,
      );
      const patched = path.join(output, "runtime", plan.patches[0].path);
      const original = fs.readFileSync(patched);
      fs.appendFileSync(patched, "\nchanged");
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /inventory changed/u,
      );
      fs.writeFileSync(patched, original);
      const manifestPath = path.join(output, "overlay-manifest.json");
      const manifestBytes = fs.readFileSync(manifestPath);
      const changed = JSON.parse(manifestBytes);
      changed.patches.push({
        path: "unreviewed",
        beforeSha256: "0".repeat(64),
        afterSha256: "0".repeat(64),
      });
      fs.writeFileSync(manifestPath, JSON.stringify(changed));
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /manifest changed/u,
      );
      fs.writeFileSync(manifestPath, manifestBytes);
      const unexpected = path.join(output, "runtime", "unexpected");
      fs.writeFileSync(unexpected, "extra");
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /inventory changed/u,
      );
      fs.unlinkSync(unexpected);
      fs.symlinkSync("package.json", unexpected);
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /symlink/u,
      );
      fs.unlinkSync(unexpected);
      fs.mkdirSync(unexpected);
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /Unexpected REA overlay directory/u,
      );
      fs.rmdirSync(unexpected);
      fs.writeFileSync(path.join(output, "extra"), "extra");
      assert.throws(
        () => validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        /Unexpected REA overlay output/u,
      );
      fs.unlinkSync(path.join(output, "extra"));
      assert.deepEqual(
        validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: output }),
        result,
      );
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test("unreviewed input and patch overrides fail before reading a base", () => {
  assert.throws(
    () => createOverlayPlan({ root: baseRoot, patches: [] }),
    /Unknown REA overlay input/u,
  );
  assert.throws(
    () =>
      emitOverlay({
        validatedBaseRoot: baseRoot,
        freshOutputRoot: "/unused",
        expectedManifestSha256: "0".repeat(64),
      }),
    /Unknown REA overlay input/u,
  );
  assert.throws(
    () =>
      validateOverlay({ baseDescriptor: { root: baseRoot }, overlayRoot: "/unused", ignore: [] }),
    /Unknown REA overlay input/u,
  );
  assert.throws(
    () =>
      createOverlayPlan({
        get root() {
          throw new Error("getter executed");
        },
      }),
    /getters rejected/u,
  );
});

test("malformed immutable base fails without creating output", () => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-overlay-bad-base-"));
  try {
    fs.mkdirSync(path.join(scratch, "base"));
    fs.writeFileSync(path.join(scratch, "base", "manifest.json"), "{malformed");
    const output = path.join(scratch, "output");
    assert.throws(
      () => emitOverlay({ validatedBaseRoot: path.join(scratch, "base"), freshOutputRoot: output }),
      SyntaxError,
    );
    assert.equal(fs.existsSync(output), false);
    assert.equal(
      fs.readFileSync(path.join(scratch, "base", "manifest.json"), "utf8"),
      "{malformed",
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
