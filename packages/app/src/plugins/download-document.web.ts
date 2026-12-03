import type { PluginDocument } from "@openkals/plugin";
import { isWeb } from "@/constants/platform";
import { decodePluginDocument } from "./document-bytes";

export async function downloadPluginDocument(document: PluginDocument): Promise<void> {
  if (!isWeb) throw new Error("Document download is unavailable.");
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(decodePluginDocument(document))], { type: document.mimeType }),
  );
  try {
    const link = window.document.createElement("a");
    link.href = url;
    link.download = document.fileName.replace(/[\\/]/g, "_");
    window.document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
