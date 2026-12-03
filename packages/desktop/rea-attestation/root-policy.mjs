// Pure finite recognition only. These facts are forgeable data, never signature
// authentication, a signing capability, or packaged-runtime readiness.
import { createHash } from "node:crypto";
/** @typedef {'invalid_input'|'capture_too_large'|'invalid_utf8'|'unsupported_controls'|'display_stream'|'display_dialect'|'display_fields'|'identity_mismatch'|'requirements_dialect'} FailureCode */
/** @typedef {{bytes:number,sha256:string}} StreamSummary */
/** @typedef {{schemaVersion:1,kind:'rea-root-policy-facts-v1',identifier:string,teamIdentifier:string,flags:65536,runtimeVersion:string,internalRequirementCount:1,requirementsSource:string,requirementsSourceSha256:string,requirementsSourceBytes:number,streams:{displayStdout:StreamSummary,displayStderr:StreamSummary,requirementsStdout:StreamSummary,requirementsStderr:StreamSummary}}} RootFacts */
/** @typedef {{ok:true,facts:RootFacts}|{ok:false,code:FailureCode}} Recognition */
const FIELDS = ["displayStdout", "displayStderr", "requirementsStdout", "requirementsStderr"];
const OPTIONAL = [
  "Executable=",
  "Format=",
  "VersionPlatform=",
  "VersionMin=",
  "VersionSDK=",
  "Hash type=",
  "CandidateCDHash ",
  "CandidateCDHashFull ",
  "Hash choices=",
  "CMSDigest=",
  "CMSDigestType=",
  "Page size=",
  "CDHash=",
  "Signature size=",
  "Timestamp=",
  "Notarization Ticket=",
  "Info.plist entries=",
  "Sealed Resources ",
  "Executable Segment base=",
  "Executable Segment limit=",
  "Executable Segment flags=",
  "Total signatures=",
  "Chosen signature=",
];
const byteLengthGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)?.get;
/** @param {unknown} value @param {string[]} names @returns {Record<string,unknown>|null} */
function dataRecord(value, names) {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    return null;
  const descriptors = Object.getOwnPropertyDescriptors(value),
    keys = Reflect.ownKeys(descriptors);
  if (keys.length !== names.length || keys.some((k) => typeof k !== "string" || !names.includes(k)))
    return null;
  /** @type {Record<string,unknown>} */ const record = {};
  for (const name of names) {
    const d = descriptors[name];
    if (!d || !("value" in d)) return null;
    record[name] = d.value;
  }
  return record;
}
/** @param {Uint8Array} bytes */
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** @param {FailureCode} code @returns {Recognition} */
const refuse = (code) => Object.freeze({ ok: false, code });
/** @param {string} text */
const controls = (text) =>
  [...text].some((ch) => {
    const n = ch.codePointAt(0);
    return (
      n !== undefined && ((n < 32 && n !== 9 && n !== 10) || (n >= 127 && n <= 159) || n === 65279)
    );
  });
/** @param {string} line @param {string} identifier @param {string} team @returns {{role:string,runtimeVersion?:string}|FailureCode} */
function displayLine(line, identifier, team) {
  if (line.startsWith("Identifier="))
    return line === "Identifier=" + identifier ? { role: "Identifier" } : "identity_mismatch";
  if (line.startsWith("TeamIdentifier="))
    return line === "TeamIdentifier=" + team ? { role: "TeamIdentifier" } : "identity_mismatch";
  if (line.startsWith("CodeDirectory "))
    return /^CodeDirectory v=[0-9]+ size=[0-9]+ flags=0x10000\(runtime\) hashes=[0-9]+\+[0-9]+ location=embedded$/u.test(
      line,
    )
      ? { role: "CodeDirectory" }
      : "display_fields";
  if (line.startsWith("Runtime Version=")) {
    const runtimeVersion = line.slice("Runtime Version=".length);
    if (runtimeVersion.length > 32 || !/^[0-9]+(?:\.[0-9]+)+$/u.test(runtimeVersion))
      return "display_fields";
    return { role: "Runtime Version", runtimeVersion };
  }
  if (line.startsWith("Internal requirements "))
    return /^Internal requirements count=1 size=[0-9]+$/u.test(line)
      ? { role: "Internal requirements" }
      : "display_fields";
  if (line.startsWith("Authority="))
    return line.length > "Authority=".length ? { role: "Authority" } : "display_dialect";
  const role = OPTIONAL.find((prefix) => line.startsWith(prefix));
  if (!role || line.length === role.length) return "display_dialect";
  return { role };
}
/** @param {string} stdout @param {string} stderr @param {string} identifier @param {string} team @returns {{runtimeVersion:string}|FailureCode} */
function displayDocument(stdout, stderr, identifier, team) {
  if (Boolean(stdout) === Boolean(stderr)) return "display_stream";
  const document = stdout || stderr,
    lines = (document.endsWith("\n") ? document.slice(0, -1) : document).split("\n");
  const seen = new Set();
  let authorities = 0,
    runtimeVersion = "";
  for (const line of lines) {
    const parsed = displayLine(line, identifier, team);
    if (typeof parsed === "string") return parsed;
    if (parsed.role === "Authority") {
      if (++authorities > 8) return "display_dialect";
      continue;
    }
    if (seen.has(parsed.role)) return "display_fields";
    seen.add(parsed.role);
    if (parsed.runtimeVersion !== undefined) runtimeVersion = parsed.runtimeVersion;
  }
  if (authorities < 1) return "display_fields";
  for (const role of [
    "Identifier",
    "TeamIdentifier",
    "CodeDirectory",
    "Runtime Version",
    "Internal requirements",
  ])
    if (!seen.has(role)) return "display_fields";
  return { runtimeVersion };
}
/** @param {unknown} captures @param {unknown} expected @returns {Recognition} */
export function recognizeRootPolicy(captures, expected) {
  try {
    const input = dataRecord(captures, FIELDS),
      wanted = dataRecord(expected, ["identifier", "teamIdentifier"]);
    if (!input || !wanted) return refuse("invalid_input");
    const identifier = wanted.identifier,
      teamIdentifier = wanted.teamIdentifier;
    if (
      typeof identifier !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(identifier) ||
      typeof teamIdentifier !== "string" ||
      !/^[A-Z0-9]{10}$/u.test(teamIdentifier)
    )
      return refuse("invalid_input");
    /** @type {Record<string,Uint8Array>} */ const snapshots = {};
    for (const name of FIELDS) {
      const value = input[name];
      if (!(value instanceof Uint8Array) || !byteLengthGetter) return refuse("invalid_input");
      const bytes = Reflect.apply(byteLengthGetter, value, []);
      if (bytes > 65536) return refuse("capture_too_large");
      const copy = new Uint8Array(bytes);
      Uint8Array.prototype.set.call(copy, value);
      snapshots[name] = copy;
    }
    /** @type {Record<string,string>} */ const text = {};
    for (const name of FIELDS) {
      try {
        text[name] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          snapshots[name],
        );
      } catch {
        return refuse("invalid_utf8");
      }
      if (controls(text[name])) return refuse("unsupported_controls");
    }
    const display = displayDocument(
      text.displayStdout,
      text.displayStderr,
      identifier,
      teamIdentifier,
    );
    if (typeof display === "string") return refuse(display);
    const runtimeVersion = display.runtimeVersion;
    const source = text.requirementsStdout;
    const witness = `designated => identifier "${identifier}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${teamIdentifier}\n`;
    if (source !== witness) return refuse("requirements_dialect");
    /** @param {string} name @returns {StreamSummary} */
    const summary = (name) =>
      Object.freeze({ bytes: snapshots[name].byteLength, sha256: sha(snapshots[name]) });
    const streams = Object.freeze({
      displayStdout: summary("displayStdout"),
      displayStderr: summary("displayStderr"),
      requirementsStdout: summary("requirementsStdout"),
      requirementsStderr: summary("requirementsStderr"),
    });
    const facts = Object.freeze({
      schemaVersion: /** @type {const} */ (1),
      kind: /** @type {const} */ ("rea-root-policy-facts-v1"),
      identifier,
      teamIdentifier,
      flags: /** @type {const} */ (65536),
      runtimeVersion,
      internalRequirementCount: /** @type {const} */ (1),
      requirementsSource: source,
      requirementsSourceSha256: streams.requirementsStdout.sha256,
      requirementsSourceBytes: streams.requirementsStdout.bytes,
      streams,
    });
    return Object.freeze({ ok: true, facts });
  } catch {
    return refuse("invalid_input");
  }
}
