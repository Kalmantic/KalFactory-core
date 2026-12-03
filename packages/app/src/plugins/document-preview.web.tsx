import { useEffect, useState } from "react";
import type { PluginDocument } from "@openkals/plugin";
import { Text } from "react-native";
import { isWeb } from "@/constants/platform";
import { decodePluginDocument } from "./document-bytes";
import { PluginTextDocumentPreview } from "./document-preview-shared";

const frameStyle = { border: 0, width: "100%", height: "100%", flex: 1 } as const;
function PdfPreview({ document }: { document: PluginDocument }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!isWeb) return;
    let next: string | null = null;
    try {
      next = URL.createObjectURL(
        new Blob([new Uint8Array(decodePluginDocument(document))], { type: "application/pdf" }),
      );
      setUrl(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    return () => {
      if (next) URL.revokeObjectURL(next);
    };
  }, [document]);
  if (error) return <Text>{error}</Text>;
  if (!isWeb || !url) return <Text>Preparing preview…</Text>;
  return (
    <object aria-label={document.fileName} data={url} type="application/pdf" style={frameStyle}>
      <Text>PDF preview unavailable in this browser. Download the original document.</Text>
    </object>
  );
}
export function PluginDocumentPreview({ document }: { document: PluginDocument }) {
  return document.mimeType === "application/pdf" ? (
    <PdfPreview document={document} />
  ) : (
    <PluginTextDocumentPreview document={document} />
  );
}
