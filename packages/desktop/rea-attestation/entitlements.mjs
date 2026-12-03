import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DOMParser } from "@xmldom/xmldom";
const DOCTYPES = [
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">',
];
/** @typedef {['dict',[string,Tree][]]|['array',Tree[]]|['string',string]|['boolean',boolean]|['integer',string]} Tree */
/** @param {string} value */
function text(value) {
  assert(
    Buffer.byteLength(value) <= 4096 &&
      Array.from(value).every((c) => {
        const n = c.charCodeAt(0);
        return n === 9 || n === 10 || n === 13 || (n >= 32 && n !== 127);
      }),
  );
  for (let i = 0; i < value.length; i++) {
    const n = value.charCodeAt(i);
    if (n >= 0xd800 && n <= 0xdbff) {
      const m = value.charCodeAt(++i);
      assert(m >= 0xdc00 && m <= 0xdfff);
    } else assert(n < 0xdc00 || n > 0xdfff);
  }
  return value;
}
/** Bounded lexical guard before DOM construction: no declarations/entities/recovery.
 * @param {string} xml */
function guard(xml) {
  let source = xml.replace(/^<\?xml version="1\.0"(?: encoding="UTF-8")?\?>\s*/u, "");
  const doctype = DOCTYPES.find((value) => source.includes(value));
  if (doctype !== undefined) source = source.replace(doctype, "");
  assert(!source.includes("<!") && !source.includes("<?") && !source.includes("\0"));
  assert(!/&(?!(?:amp|lt|gt|quot|apos);)/u.test(source));
  let depth = 0,
    nodes = 0,
    offset = 0;
  const tags = /<[^>]*>/gu;
  for (const match of source.matchAll(tags)) {
    assert(!source.slice(offset, match.index).includes("<"));
    offset = match.index + match[0].length;
    assert(++nodes <= 512);
    const tag = match[0];
    assert(
      /^<\/?(?:plist|dict|array|key|string|integer|true|false)(?: version="1\.0")?\s*\/?>$/u.test(
        tag,
      ),
    );
    if (tag.startsWith("</")) assert(--depth >= 0);
    else if (!tag.endsWith("/>")) assert(++depth <= 8);
  }
  assert(depth === 0 && !source.slice(offset).includes("<"));
}
/** @param {Element} element */
function children(element) {
  /** @type {Element[]} */ const values = [];
  for (let i = 0; i < element.childNodes.length; i++) {
    const n = element.childNodes.item(i);
    assert(n);
    if (n.nodeType === 1) values.push(/** @type {Element} */ (n));
    else assert(n.nodeType === 3 && /^\s*$/u.test(n.nodeValue ?? ""));
  }
  return values;
}
/** @param {Element} node @param {number} depth @returns {Tree} */
function walk(node, depth) {
  assert(depth <= 8 && node.attributes.length === 0);
  const tag = node.tagName;
  if (tag === "dict") {
    const list = children(node);
    assert(list.length % 2 === 0 && list.length <= 256);
    /** @type {[string,Tree][]} */ const pairs = [];
    const keys = new Set();
    for (let i = 0; i < list.length; i += 2) {
      const key = list[i];
      assert(
        key.tagName === "key" &&
          key.attributes.length === 0 &&
          Array.from(
            { length: key.childNodes.length },
            (_, j) => key.childNodes.item(j)?.nodeType,
          ).every((n) => n === 3),
      );
      const value = text(key.textContent ?? "");
      assert(value.length && Buffer.byteLength(value) <= 256 && !keys.has(value));
      keys.add(value);
      pairs.push([value, walk(list[i + 1], depth + 1)]);
    }
    pairs.sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));
    return ["dict", pairs];
  }
  if (tag === "array") return ["array", children(node).map((n) => walk(n, depth + 1))];
  for (let i = 0; i < node.childNodes.length; i++) assert(node.childNodes.item(i)?.nodeType === 3);
  const value = text(node.textContent ?? "");
  if (tag === "string") return ["string", value];
  if (tag === "true" || tag === "false") {
    assert(value === "");
    return ["boolean", tag === "true"];
  }
  assert(
    tag === "integer" &&
      /^(?:0|-?[1-9][0-9]*)$/u.test(value) &&
      Number.isSafeInteger(Number(value)),
  );
  return ["integer", value];
}
/** Empty extracted output means no entitlements. Errors contain no input.
 * @param {Uint8Array|string} input */
export function canonicalEntitlements(input) {
  try {
    if (typeof input === "string") {
      assert(input.length <= 65536);
      for (let i = 0; i < input.length; i++) {
        const n = input.charCodeAt(i);
        if (n >= 0xd800 && n <= 0xdbff) {
          const m = input.charCodeAt(++i);
          assert(m >= 0xdc00 && m <= 0xdfff);
        } else assert(n < 0xdc00 || n > 0xdfff);
      }
    }
    const bytes = Buffer.from(input);
    assert(bytes.length <= 65536);
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    /** @type {Tree} */ let tree = ["dict", []];
    if (xml.length) {
      guard(xml);
      let invalid = false;
      const doc = new DOMParser({
        errorHandler: {
          warning: () => {
            invalid = true;
          },
          error: () => {
            invalid = true;
          },
          fatalError: () => {
            invalid = true;
          },
        },
      }).parseFromString(xml, "text/xml");
      assert(!invalid && doc.documentElement.tagName === "plist");
      const root = doc.documentElement;
      assert(root.attributes.length === 1 && root.getAttribute("version") === "1.0");
      for (let i = 0; i < doc.childNodes.length; i++) {
        const n = doc.childNodes.item(i);
        assert(n);
        assert(
          n === root ||
            n.nodeType === 7 ||
            n.nodeType === 10 ||
            (n.nodeType === 3 && /^\s*$/u.test(n.nodeValue ?? "")),
        );
      }
      const list = children(root);
      assert(list.length === 1 && list[0].tagName === "dict");
      tree = walk(list[0], 1);
    }
    const canonical = JSON.stringify(tree);
    return Object.freeze({
      canonical,
      sha256: createHash("sha256").update(canonical).digest("hex"),
    });
  } catch {
    throw new Error("invalid-entitlements");
  }
}
