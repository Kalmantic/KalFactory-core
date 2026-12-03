import test from "node:test";
import assert from "node:assert/strict";
import { canonicalEntitlements as parse } from "./entitlements.mjs";
const xml = (s) =>
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${s}</dict></plist>`;
test("canonical UTF8 key order and typed values are independent of XML ordering", () => {
  const a = parse(
    xml(
      "<key>z</key><true/><key>a</key><array><integer>-2</integer><string>x&amp;y</string></array>",
    ),
  );
  assert.equal(
    a.canonical,
    '["dict",[["a",["array",[["integer","-2"],["string","x&y"]]]],["z",["boolean",true]]]]',
  );
  assert.equal(
    a.sha256,
    parse(
      xml(
        "<key>a</key><array><integer>-2</integer><string>x&amp;y</string></array><key>z</key><true/>",
      ),
    ).sha256,
  );
  assert.equal(parse("").canonical, '["dict",[]]');
});
test("duplicate odd dictionaries, unsupported tags, entities, malformed and oversize refuse privately", () => {
  for (const body of [
    "<key>SENTINEL</key><true/><key>SENTINEL</key><false/>",
    "<key>SENTINEL</key>",
    "<key>x</key><data>SENTINEL</data>",
    "<key>x</key><string>&secret;</string>",
    "<key>x</key><integer>01</integer>",
  ])
    assert.throws(
      () => parse(xml(body)),
      (e) => e.message === "invalid-entitlements" && !e.message.includes("SENTINEL"),
    );
  for (const s of [
    '<!DOCTYPE x [<!ENTITY secret "SENTINEL">]>' + xml(""),
    xml("<key>x</key>" + "<array>".repeat(10) + "</array>".repeat(10)),
    xml("") + "<bad/>",
    "x".repeat(65537),
    Buffer.from([255]),
  ])
    assert.throws(() => parse(s), /invalid-entitlements/);
});

test("UTF8 ordering differs from UTF16 and source policy bytes are not canonical digests", () => {
  const result = parse(xml("<key>𐀀</key><true/><key></key><false/>"));
  assert.equal(result.canonical, '["dict",[["",["boolean",false]],["𐀀",["boolean",true]]]]');
  assert.equal(parse(xml("")).sha256, parse("").sha256);
  assert.throws(
    () => parse(xml("<key>x</key><string>") + "\ud800" + xml("")),
    /invalid-entitlements/,
  );
});

test("exact Apple HTTP and HTTPS DOCTYPEs share canonical entitlements", () => {
  const http = xml("<key>com.apple.security.cs.allow-jit</key><true/>");
  const https = http.replace("http://www.apple.com/", "https://www.apple.com/");
  assert.deepEqual(parse(https), parse(http));
  for (const invalid of [
    https.replace("www.apple.com", "example.com"),
    https.replace("PropertyList-1.0.dtd", "Other.dtd"),
    https.replace(
      "<plist",
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist',
    ),
    https.replace(
      "<plist",
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist',
    ),
    https.replace("<plist", '<!ENTITY secret "SENTINEL"><plist'),
  ])
    assert.throws(() => parse(invalid), /invalid-entitlements/);
});
