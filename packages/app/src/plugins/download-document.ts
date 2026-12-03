import type { PluginDocument } from "@openkals/plugin";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { decodePluginDocument } from "./document-bytes";

export async function downloadPluginDocument(document: PluginDocument): Promise<void> {
  if (!(await Sharing.isAvailableAsync()))
    throw new Error("Document sharing is unavailable on this device.");
  const directory = new Directory(
    Paths.cache,
    `coworker-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  directory.create();
  const file = new File(directory, document.fileName.replace(/[\\/:*?"<>|]/g, "_") || "document");
  file.write(decodePluginDocument(document));
  await Sharing.shareAsync(file.uri, {
    mimeType: document.mimeType,
    dialogTitle: document.fileName,
  });
}
