import { Buffer } from "buffer";
import type { PluginDocument } from "@openkals/plugin";
import { ScrollView, Text } from "react-native";
import { FileMarkdownPreview } from "@/file-pane/markdown-preview";
import { StyleSheet } from "react-native-unistyles";
import { decodePluginDocument } from "./document-bytes";

export function PluginTextDocumentPreview({ document }: { document: PluginDocument }) {
  try {
    if (document.mimeType !== "text/markdown" && document.mimeType !== "text/plain")
      return (
        <Text style={styles.text}>
          Preview unavailable for this format. Download the original document.
        </Text>
      );
    const bytes = decodePluginDocument(document);
    const source = Buffer.from(bytes).toString("utf8");
    if (!Buffer.from(source, "utf8").equals(Buffer.from(bytes)))
      return (
        <Text style={styles.text}>
          Text encoding could not be read. Download the original document.
        </Text>
      );
    return (
      <ScrollView style={styles.scroll}>
        <FileMarkdownPreview source={source} />
      </ScrollView>
    );
  } catch (error) {
    return (
      <Text style={styles.text}>{error instanceof Error ? error.message : String(error)}</Text>
    );
  }
}

const styles = StyleSheet.create((theme) => ({
  scroll: { flex: 1 },
  text: { color: theme.colors.foreground },
}));
