export const MARKDOWN_COPY_TAG_ATTRIBUTE = "data-openkals-markdown-tag";
export const MARKDOWN_COPY_IGNORE_ATTRIBUTE = "data-openkals-markdown-ignore";
export const MARKDOWN_COPY_LIST_MARKER_ATTRIBUTE = "data-openkals-markdown-list-marker";
export const MARKDOWN_COPY_UNWRAP_ATTRIBUTE = "data-openkals-markdown-unwrap";
export const MARKDOWN_COPY_LIST_START_ATTRIBUTE = "data-openkals-markdown-list-start";
export const MARKDOWN_COPY_LANGUAGE_ATTRIBUTE = "data-openkals-markdown-language";
export const MARKDOWN_COPY_ALIGN_ATTRIBUTE = "data-openkals-markdown-align";

/**
 * Trailing line breaks, with any indentation that followed the last one.
 *
 * Both ways of copying code strip these, for the same reason: pasting a trailing
 * newline into a terminal runs the last line. A fence body always ends in one, and
 * ends in several when the author left blank lines before the closing fence; a
 * selection picks one up whenever it overshoots the end of a rendered line.
 */
export const TRAILING_CODE_LINE_BREAKS = /(\r?\n[ \t]*)+$/;

export const markdownCopyDataSet = {
  blockquote: { openkalsMarkdownTag: "blockquote" },
  br: { openkalsMarkdownTag: "br" },
  code: { openkalsMarkdownTag: "code" },
  h1: { openkalsMarkdownTag: "h1" },
  h2: { openkalsMarkdownTag: "h2" },
  h3: { openkalsMarkdownTag: "h3" },
  h4: { openkalsMarkdownTag: "h4" },
  h5: { openkalsMarkdownTag: "h5" },
  h6: { openkalsMarkdownTag: "h6" },
  hr: { openkalsMarkdownTag: "hr" },
  ignore: { openkalsMarkdownIgnore: "true" },
  li: { openkalsMarkdownTag: "li" },
  listMarker: { openkalsMarkdownIgnore: "true", openkalsMarkdownListMarker: "true" },
  ol: { openkalsMarkdownTag: "ol" },
  p: { openkalsMarkdownTag: "p" },
  pre: { openkalsMarkdownTag: "pre" },
  s: { openkalsMarkdownTag: "s" },
  strong: { openkalsMarkdownTag: "strong" },
  em: { openkalsMarkdownTag: "em" },
  table: { openkalsMarkdownTag: "table" },
  tbody: { openkalsMarkdownTag: "tbody" },
  td: { openkalsMarkdownTag: "td" },
  th: { openkalsMarkdownTag: "th" },
  thead: { openkalsMarkdownTag: "thead" },
  tr: { openkalsMarkdownTag: "tr" },
  ul: { openkalsMarkdownTag: "ul" },
  unwrap: { openkalsMarkdownUnwrap: "true" },
} as const;

export type MarkdownCopyInlineTag = "br" | "code" | "em" | "s" | "strong";

export function markdownCopyOrderedListDataSet(start: unknown) {
  return {
    ...markdownCopyDataSet.ol,
    openkalsMarkdownListStart: String(start ?? 1),
  } as const;
}

export function markdownCopyCodeBlockDataSet(language: string | null | undefined) {
  const fenceLanguage = language?.trim().split(/\s+/)[0];
  return {
    ...markdownCopyDataSet.pre,
    ...(fenceLanguage ? { openkalsMarkdownLanguage: fenceLanguage } : {}),
  } as const;
}

export function markdownCopyTableCellDataSet(tag: "td" | "th", style: unknown) {
  const alignment =
    typeof style === "string"
      ? style.match(/(?:^|;)\s*text-align\s*:\s*(left|right|center)/i)?.[1]
      : null;
  return {
    ...markdownCopyDataSet[tag],
    ...(alignment ? { openkalsMarkdownAlign: alignment.toLowerCase() } : {}),
  } as const;
}
