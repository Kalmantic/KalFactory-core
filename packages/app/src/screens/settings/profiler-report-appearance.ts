import type { Theme } from "@/styles/theme";
import { quietFactoryUiFontStack } from "@/styles/quiet-factory-fonts";

export function profilerReportAppearance(theme: Theme) {
  return {
    colorScheme: theme.colorScheme,
    surface: theme.colors.surface0,
    subtleSurface: theme.colors.surface1,
    mutedSurface: theme.colors.surface2,
    foreground: theme.colors.foreground,
    muted: theme.colors.foregroundMuted,
    caption: theme.colors.foregroundExtraMuted,
    border: theme.colors.border,
    uiFamily: theme.fontFamily.ui,
    monoFamily: theme.fontFamily.mono,
    baseSize: theme.fontSize.base,
    codeSize: theme.fontSize.code,
  };
}

export type ProfilerReportAppearance = ReturnType<typeof profilerReportAppearance>;

/** Native font registration does not cross into WebView's separate CSS document. */
export function nativeProfilerReportAppearance(
  appearance: ProfilerReportAppearance,
): ProfilerReportAppearance {
  const ui = appearance.uiFamily.trim();
  const mono = appearance.monoFamily.trim();
  let uiFamily = ui;
  if (ui === "System" || !ui) {
    uiFamily = quietFactoryUiFontStack("web");
  } else if (ui !== "sans-serif") {
    uiFamily = `${ui}, sans-serif`;
  }
  return {
    ...appearance,
    uiFamily,
    monoFamily: mono ? `${mono}, ui-monospace, monospace` : "ui-monospace, monospace",
  };
}

const STYLE_ID = "openfactory-profiler-appearance";

function cssValue(value: string): string {
  return value.replace(/[<>{};]/g, "").replace(/[\r\n]/g, " ");
}

function htmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** App-only presentation adapter; standalone report bytes and data palettes stay with AIDA. */
export function applyProfilerReportAppearance(
  html: string,
  appearance: ProfilerReportAppearance,
): string {
  if (!/<body\b/i.test(html) || !/<\/head\s*>/i.test(html)) return html;
  const baseSize = Number.isFinite(appearance.baseSize) ? Math.max(1, appearance.baseSize) : 14;
  const variables: Record<string, string> = {
    "--bg": appearance.surface,
    "--bg-subtle": appearance.subtleSurface,
    "--bg-muted": appearance.mutedSurface,
    "--fg": appearance.foreground,
    "--fg-strong": appearance.foreground,
    "--fg-muted": appearance.muted,
    "--fg-faint": appearance.caption,
    "--border": appearance.border,
    "--track": appearance.mutedSurface,
    "--sans": appearance.uiFamily,
    "--mono": appearance.monoFamily,
    "--openfactory-report-scale": String(baseSize / 15),
  };
  const declarations = Object.entries(variables)
    .map(([key, value]) => `${key}:${cssValue(value)}`)
    .join(";");
  // Inline body variables win over the report's OS-driven body selectors without
  // changing its series/status colors or needing same-origin access to the frame.
  const bodyStyle = `${declarations};color-scheme:${appearance.colorScheme};font-size:${baseSize}px`;
  let result = html.replace(new RegExp(`<style id="${STYLE_ID}">[\\s\\S]*?<\\/style>`, "i"), "");
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_, start: string, css: string, end: string) =>
      `${start}${css.replace(/font-size:\s*([\d.]+)px/g, "font-size:calc($1px * var(--openfactory-report-scale, 1))")}${end}`,
  );
  result = result.replace(/<body\b([^>]*)>/i, (_, attributes: string) => {
    const existingStyle = /\sstyle\s*=\s*(["'])(.*?)\1/i.exec(attributes)?.[2] ?? "";
    const remaining = attributes
      .replace(/\sstyle\s*=\s*(["'])(.*?)\1/i, "")
      .replace(/\sdata-openfactory-profiler-appearance(?:=["'][^"']*["'])?/i, "");
    return `<body${remaining} data-openfactory-profiler-appearance="true" style="${htmlAttribute(`${existingStyle};${bodyStyle}`)}">`;
  });
  result = result.replace(/<input\b[^>]*>/gi, (tag) => {
    const id = /\sid\s*=\s*["'](t-(?:auto|light|dark))["']/i.exec(tag)?.[1];
    if (!id) return tag;
    const unchecked = tag.replace(/\schecked(?:\s*=\s*(?:["'][^"']*["']|[^\s>]+))?/gi, "");
    return id === `t-${appearance.colorScheme}` ? unchecked.replace(/>$/, " checked>") : unchecked;
  });
  const focusRules = Array.from({ length: 9 }, (_, index) => {
    const id = `p${index + 1}`;
    return `#${id}:focus-visible~nav label[for="${id}"]`;
  }).join(",");
  const style = `<style id="${STYLE_ID}">
input.t,.themer{display:none}
.wrap{width:100%;max-width:1040px;padding:32px 24px 48px}
.arche .body{min-width:0;overflow-wrap:anywhere}
.grid2{grid-template-columns:repeat(auto-fit,minmax(min(100%,285px),1fr))}
.grid3{grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))}
.split{grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}
.tiles{grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr))}
${focusRules}{outline:2px solid var(--fg);outline-offset:2px}
pre,code{font-family:var(--mono);font-size:${appearance.codeSize}px}
@media(max-width:560px){
 .wrap{padding:24px 16px 40px}
 .arche{padding:20px 16px;gap:16px;flex-direction:column;align-items:flex-start}
 .arche .body{width:100%;min-width:0}
 .tabhead .th{align-items:flex-start}
 nav label{white-space:normal;overflow-wrap:anywhere}
 .table{max-width:100%;overflow-x:auto}
}
</style>`;
  return result.replace(/<\/head\s*>/i, `${style}</head>`);
}
