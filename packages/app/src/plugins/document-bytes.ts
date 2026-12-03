import { Buffer } from "buffer";
import type { PluginDocument } from "@openkals/plugin";

export function decodePluginDocument(document: PluginDocument): Uint8Array {
  if (document.base64.length > 11_184_812) throw new Error("The document exceeds 8 MiB.");
  const bytes = Buffer.from(document.base64, "base64");
  if (bytes.toString("base64") !== document.base64)
    throw new Error("The document could not be decoded.");
  if (bytes.byteLength > 8 * 1024 * 1024) throw new Error("The document exceeds 8 MiB.");
  return bytes;
}
