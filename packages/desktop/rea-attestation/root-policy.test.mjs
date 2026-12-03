import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { recognizeRootPolicy } from "./root-policy.mjs";
const expected = { identifier: "app.fixture.desktop", teamIdentifier: "FIXTURE123" };
const source = `designated => identifier "${expected.identifier}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${expected.teamIdentifier}\n`;
const display = `Executable=/owned/Fixture.app\nIdentifier=${expected.identifier}\nFormat=app bundle with Mach-O thin (arm64)\nCodeDirectory v=20500 size=99 flags=0x10000(runtime) hashes=2+7 location=embedded\nAuthority=Fixture leaf\nAuthority=Fixture intermediate\nTeamIdentifier=${expected.teamIdentifier}\nRuntime Version=14.4.0\nInternal requirements count=1 size=88\n`;
function fixture() {
  return {
    displayStdout: Buffer.alloc(0),
    displayStderr: Buffer.from(display),
    requirementsStdout: Buffer.from(source),
    requirementsStderr: Buffer.from("owned metadata\n"),
  };
}
/** @param {unknown} input @param {unknown} [want] */
function refused(input, want = expected) {
  const r = recognizeRootPolicy(input, want);
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r).sort(), ["code", "ok"]);
  assert(Object.isFrozen(r));
  assert(!JSON.stringify(r).includes("SECRET_SENTINEL"));
  return r;
}
test("finite observed-shape synthetic document returns exact original source and byte digests", () => {
  const input = fixture(),
    r = recognizeRootPolicy(input, expected);
  assert(r.ok);
  assert.equal(r.facts.requirementsSource, source);
  assert.equal(r.facts.runtimeVersion, "14.4.0");
  assert.equal(r.facts.flags, 65536);
  assert.equal(r.facts.requirementsSourceBytes, Buffer.byteLength(source));
  assert.equal(
    r.facts.requirementsSourceSha256,
    createHash("sha256").update(input.requirementsStdout).digest("hex"),
  );
  assert(
    Object.isFrozen(r.facts) &&
      Object.isFrozen(r.facts.streams) &&
      Object.isFrozen(r.facts.streams.requirementsStdout),
  );
  input.requirementsStdout.fill(0);
  input.displayStderr.fill(0);
  assert.equal(r.facts.requirementsSource, source);
  const stdout = fixture();
  stdout.displayStdout = stdout.displayStderr;
  stdout.displayStderr = Buffer.alloc(0);
  assert(recognizeRootPolicy(stdout, expected).ok);
});
test("all four streams are bounded snapshots with fatal UTF8 and closed control refusal", () => {
  for (const field of /** @type {const} */ ([
    "displayStdout",
    "displayStderr",
    "requirementsStdout",
    "requirementsStderr",
  ])) {
    for (const bytes of [
      Buffer.alloc(65537),
      Buffer.from([0xc3, 0x28]),
      Buffer.from("SECRET_SENTINEL\0"),
      Buffer.from("\r"),
      Buffer.from([0xc2, 0x85]),
    ]) {
      const input = fixture();
      input[field] = bytes;
      refused(input);
    }
  }
});
test("leading BOM is preserved by decoder and refused rather than normalized away", () => {
  for (const field of /** @type {const} */ (["displayStderr", "requirementsStdout"])) {
    const input = fixture();
    input[field] = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), input[field]]);
    refused(input);
  }
});
test("display source must occupy exactly one stream", () => {
  const empty = fixture();
  empty.displayStderr = Buffer.alloc(0);
  refused(empty);
  const both = fixture();
  both.displayStdout = Buffer.from(display);
  refused(both);
});
test("missing duplicate unknown roles and competing policy fields refuse", () => {
  const documents = [
    display.replace("Runtime Version=14.4.0\n", ""),
    display + "Identifier=" + expected.identifier + "\n",
    display + "SECRET_SENTINEL=anything\n",
    display.replace("flags=0x10000(runtime)", "flags=0x10001(runtime)"),
    display.replace("count=1", "count=2"),
    display + "Internal requirements count=1 size=1\n",
    display.replace("14.4.0", "14"),
    display.replace("14.4.0", "1.".repeat(20) + "0"),
    display.replace("Identifier=" + expected.identifier, "Identifier=wrong"),
    display.replace("TeamIdentifier=" + expected.teamIdentifier, "TeamIdentifier=WRONG12345"),
    display + "Runtime Version=14.4.0\n",
    display + "\n",
    display + "Executable=duplicate\n",
    display + "Authority=x\n".repeat(7),
  ];
  for (const doc of documents) {
    const input = fixture();
    input.displayStderr = Buffer.from(doc);
    refused(input);
  }
});
test("all optional known roles are singleton metadata, never identity authority", () => {
  const input = fixture();
  input.displayStderr = Buffer.from(
    display +
      "VersionPlatform=1\nVersionMin=1\nVersionSDK=1\nHash type=sha256 size=32\nCandidateCDHash sha256=fixture\nCandidateCDHashFull sha256=fixture\nHash choices=sha256\nCMSDigest=fixture\nCMSDigestType=2\nPage size=4096\nCDHash=fixture\nSignature size=1\nTimestamp=fixture\nNotarization Ticket=stapled\nInfo.plist entries=1\nSealed Resources version=2 rules=1 files=1\nExecutable Segment base=0\nExecutable Segment limit=1\nExecutable Segment flags=0\nTotal signatures=1\nChosen signature=0\n",
  );
  assert(recognizeRootPolicy(input, expected).ok);
});
test("complete explicit single requirement witness only; no language generalization", () => {
  const variants = [
    source.trimEnd(),
    source + "\n",
    source + "designated => true\n",
    "# " + source,
    source.replace("designated =>", "designated => /* implied */"),
    source.replace(" and anchor", " or anchor"),
    source.replace("apple generic", "apple"),
    source.replace("6.2.6", "6.2.7"),
    source.replace("6.1.13", "6.1.14"),
    source.replace(" /* exists */", ""),
    source.replace("/* exists */", "/* other */"),
    source.replace(" and certificate 1", "\nand certificate 1"),
    source.replace(expected.teamIdentifier, '"' + expected.teamIdentifier + '"'),
    source.replace('"app.fixture.desktop"', '"app.fixture.\\desktop"'),
    source.replace('identifier "' + expected.identifier + '"', 'identifier "other"'),
    source.replace(expected.teamIdentifier, "OTHERTEAM1"),
    source.replace(" and anchor apple generic and certificate", " and certificate"),
    source.replace("\n", " trailing\n"),
  ];
  for (const text of variants) {
    const input = fixture();
    input.requirementsStdout = Buffer.from(text);
    refused(input);
  }
});
test("own-data exact records and trusted tokens; getters never intentionally invoked", () => {
  let called = false;
  const input = fixture();
  Object.defineProperty(input, "displayStdout", {
    get() {
      called = true;
      throw Error("SECRET_SENTINEL");
    },
  });
  refused(input);
  assert.equal(called, false);
  for (const value of [
    null,
    [],
    { ...fixture(), extra: Buffer.alloc(0) },
    { ...fixture(), displayStdout: "text" },
    Object.create(fixture()),
  ])
    refused(value);
  for (const value of [
    { ...expected, extra: 1 },
    { identifier: 'bad "token', teamIdentifier: "FIXTURE123" },
    { identifier: "--option", teamIdentifier: "FIXTURE123" },
    { identifier: "app.fixture", teamIdentifier: "lowercase1" },
    { identifier: "app.fixture", teamIdentifier: "SHORT" },
    null,
  ])
    refused(fixture(), value);
  const trapped = new Proxy(
    {},
    {
      ownKeys() {
        throw Error("SECRET_SENTINEL");
      },
    },
  );
  refused(trapped);
});
test("byte boundary does not invoke overridden typed-array byteLength or iterator getters", () => {
  const input = fixture();
  let calls = 0;
  Object.defineProperty(input.requirementsStdout, "byteLength", {
    get() {
      calls++;
      throw Error();
    },
  });
  Object.defineProperty(input.requirementsStdout, Symbol.iterator, {
    get() {
      calls++;
      throw Error();
    },
  });
  assert(recognizeRootPolicy(input, expected).ok);
  assert.equal(calls, 0);
});
