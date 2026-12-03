import MarkdownIt from "markdown-it";
import type { PluginTheme } from "@openkals/plugin";

const markdown = new MarkdownIt({ html: false, linkify: false });
// Instructions never load resources while they are being configured.
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content ?? "");
export function instructionEditorValue(
  value: string,
  readOnly: boolean,
  theme: PluginTheme,
  replace = true,
) {
  return {
    type: "value",
    value,
    html: replace ? markdown.render(value) : "",
    replace,
    readOnly,
    colors: theme.colors,
  };
}

export { INSTRUCTION_EDITOR_DOCUMENT } from "./instruction-editor-html";
