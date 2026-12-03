export const QUIET_FACTORY_FONTS = {
  ui: "Instrument Sans",
  mono: "IBM Plex Mono",
  display: "Young Serif",
} as const;

export function quietFactoryUiFontStack(os: string): string {
  if (os === "web") {
    return "system-ui, sans-serif";
  }
  return os === "ios" ? "System" : "sans-serif";
}

export function quietFactoryMonoFontStack(os: string): string {
  if (os === "web") {
    return `"${QUIET_FACTORY_FONTS.mono}", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  }
  return QUIET_FACTORY_FONTS.mono;
}

export function quietFactoryDisplayFontStack(os: string): string {
  if (os === "web") {
    return "Georgia, serif";
  }
  return os === "ios" ? "Georgia" : "serif";
}
