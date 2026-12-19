import { Platform } from "react-native";
import {
  quietFactoryDisplayFontStack,
  quietFactoryMonoFontStack,
  quietFactoryUiFontStack,
} from "./quiet-factory-fonts";
import { darkHighlightColors, lightHighlightColors } from "@openkals/highlight";

export const baseColors = {
  // Base colors
  white: "#ffffff",
  black: "#000000",

  // Zinc scale (primary gray palette)
  zinc: {
    50: "#fafafa",
    100: "#f4f4f5",
    200: "#e4e4e7",
    300: "#d4d4d8",
    400: "#a1a1aa",
    500: "#71717a",
    600: "#52525b",
    700: "#3f3f46",
    800: "#27272a",
    850: "#1a1a1d",
    900: "#18181b",
    950: "#121214",
  },

  // Gray scale
  gray: {
    50: "#f9fafb",
    100: "#f3f4f6",
    200: "#e5e7eb",
    300: "#d1d5db",
    400: "#9ca3af",
    500: "#6b7280",
    600: "#4b5563",
    700: "#374151",
    800: "#1f2937",
    900: "#111827",
  },

  // Slate scale
  slate: {
    200: "#e2e8f0",
  },

  // Blue scale
  blue: {
    50: "#eff6ff",
    100: "#dbeafe",
    200: "#bfdbfe",
    300: "#93c5fd",
    400: "#60a5fa",
    500: "#3b82f6",
    600: "#2563eb",
    700: "#1d4ed8",
    800: "#1e40af",
    900: "#1e3a8a",
    950: "#172554",
  },

  // Green scale
  green: {
    100: "#dcfce7",
    200: "#bbf7d0",
    400: "#4ade80",
    500: "#22c55e",
    600: "#16a34a",
    800: "#166534",
    900: "#14532d",
  },

  // Red scale
  red: {
    100: "#fee2e2",
    200: "#fecaca",
    300: "#fca5a5",
    500: "#ef4444",
    600: "#dc2626",
    800: "#991b1b",
    900: "#7f1d1d",
  },

  // Teal scale
  teal: {
    200: "#99f6e4",
  },

  // Amber scale
  amber: {
    500: "#f59e0b",
    700: "#b45309",
  },

  // Yellow scale
  yellow: {
    400: "#fbbf24",
  },

  // Purple scale
  purple: {
    500: "#a855f7",
    600: "#9333ea",
  },

  // Orange scale
  orange: {
    500: "#f97316",
    600: "#ea580c",
  },
} as const;

// Diff colors — the +/- inside a diff view, where the color *is* the signal and has to
// survive being scanned line by line, so it stays saturated. Light uses muted tones, dark
// uses the brighter palette values.
//
// A diff *stat* — the "+12 −3" footnote next to a title — is not this. It is a status
// signal, so it uses statusSuccess/statusDanger below rather than a tier of its own.
const lightDiffColors = {
  diffAddition: "#15803d", // green-700 — readable on white without screaming
  diffDeletion: "#b91c1c", // red-700
};

const darkDiffColors = {
  diffAddition: "#4ade80", // green-400
  diffDeletion: "#ef4444", // red-500
};

// Status colors — semantic signals for success/danger/warning/merged. There is exactly one
// token per signal, and every status surface uses it: PR state icons, CI check icons and
// pies, diff stats, file-change icons, status badges, usage bars. Status *dots* are the
// exception and have their own band below. A surface does not otherwise get a quieter or
// louder variant of a status color because of where it sits — if a dense list feels loud,
// that is a density or weight problem, not a color problem.
//
// The level is set by the densest consumer, the sidebar workspace list: quiet enough that a
// column of green checks reads as one line of subtitle and the single red row still stands
// out, saturated enough to name the state on its own. Every other surface follows it.
//
// Normalized, not hand-picked. Every color below shares one lightness and one chroma; only
// the hue changes, and each hue is the one that family already had. Chroma is a fixed
// fraction of what sRGB allows at that lightness and hue, because the gamut is lopsided —
// amber runs out of room long before red does, so a literal equal-chroma set leaves amber
// flat and red screaming. Equal fractions is what makes four hues read as one family.
// Regenerate with the same rule rather than nudging one value.
//
// Hues are fixed per family across both themes: success 150, danger 27, warning 70.5,
// merged 300.
const lightStatusColors = {
  // L=0.50, chroma 60% of gamut max
  statusSuccess: "#3e704a",
  statusDanger: "#9d433b",
  statusWarning: "#7b5d39",
  statusMerged: "#7347af",
  // Fixed semantic text colors for the Factory's #111 terminal surface.
  statusOnDarkSuccess: "#77D88A",
  statusOnDarkWarning: "#FFD166",
  statusOnDarkDanger: "#FF8A80",
};

const darkStatusColors = {
  // L=0.70, chroma 55% of gamut max
  statusSuccess: "#6cb17b",
  statusDanger: "#d8847b",
  statusWarning: "#c09664",
  statusMerged: "#a890d5",
  statusOnDarkSuccess: "#77D88A",
  statusOnDarkWarning: "#FFD166",
  statusOnDarkDanger: "#FF8A80",
};

// Status *dot* colors — the small filled discs on a sidebar row, and the glyphs that stand in
// for them. Success, danger, and warning share the generation rule as the status colors above,
// but their own band, because a dot is doing a different job than a check icon or a host badge.
//
// A dot is 6pt of solid color with no shape to read and no label attached. At the status
// band's lightness the dots read dimmer than the static text and icons beside them on the same
// row, which is backwards — the dot is the row's state. The loudness comes from chroma: 90% of
// gamut max against the status family's 55-60%.
//
// Lightness is set by hue separation, not by distance from the surface. A dark dot on a light
// surface has plenty of contrast but success, danger, and warning collapse into each other at
// 6pt — dark green, dark red, and dark amber all read as "dark blob", and the point of the
// generated dots is telling those states apart at a glance. So the light band runs as bright
// as the contrast floor allows: L=0.62 is the last step where the generated three clear 3:1
// against a light sidebar (success is the binding one at 3.10, and drops under 3 by L=0.64),
// which is WCAG's non-text minimum for a control that carries state.
//
// Success, danger, and warning move together. Running is the brand live color, not another
// status-family hue — a working row should read as live, not as a fourth sibling.
//
// 90% and not 100%: at the gamut edge the lopsidedness is worst — green reaches C=0.215 while
// blue manages 0.116 — so the set stops reading as one family and green wins. Red running out
// of chroma as lightness climbs is what caps the dark band at L=0.72; higher turns the failed
// dot pink, and the light band pastels out the same way just above its own cap.
const lightStatusDotColors = {
  // L=0.62, chroma 90% of gamut max — running is darker teal so a 6pt disc still clears 3:1
  // against cream chrome.
  statusDotSuccess: "#299f51",
  statusDotDanger: "#f12e2f",
  statusDotWarning: "#b37824",
  statusDotRunning: "#246366",
};

const darkStatusDotColors = {
  // L=0.72, chroma 90% of gamut max — running is mint on navy/charcoal.
  statusDotSuccess: "#35c264",
  statusDotDanger: "#f7796d",
  statusDotWarning: "#db932e",
  statusDotRunning: "#7AE2CF",
};

// Pair colors — which agents of a workspace are paired side by side (docs/pair-split.md). Each
// pair takes one entry: `mark` underlines both agents' tabs, `edge` and `glow` tint both chat
// panes. Identity, not status: no red or amber, and none of these may carry a state.
//
// Generated like the status bands: one lightness and chroma, only the hue changes — sky 240,
// violet 295, teal 190, orchid 335, sage 140. Light marks sit at L=0.62 C=0.11 so a 2px mark
// clears 3:1 on Ground and Panel; dark marks at L=0.78 C=0.10. Order (`PAIR_COLOR_NAMES`) is the order pairs take
// them, so the first two pairs are sky and violet. Five entries is the most pairs a workspace
// may hold (`MAX_PAIRS_PER_WORKSPACE`).
// A record, not an array: Unistyles hands web styles a theme whose arrays lose their length.
export const PAIR_COLOR_NAMES = ["sky", "violet", "teal", "orchid", "sage"] as const;
export type PairColorName = (typeof PAIR_COLOR_NAMES)[number];

interface PairColor {
  mark: string;
  edge: string;
  glow: string;
}

const lightPairColors: Record<PairColorName, PairColor> = {
  sky: { mark: "#3e8ec1", edge: "#3e8ec166", glow: "#3e8ec124" },
  violet: { mark: "#8b78c1", edge: "#8b78c166", glow: "#8b78c124" },
  teal: { mark: "#009a94", edge: "#009a9466", glow: "#009a9424" },
  orchid: { mark: "#af6ca0", edge: "#af6ca066", glow: "#af6ca024" },
  sage: { mark: "#619655", edge: "#61965566", glow: "#61965524" },
};

const darkPairColors: Record<PairColorName, PairColor> = {
  sky: { mark: "#79c0f1", edge: "#79c0f159", glow: "#79c0f12e" },
  violet: { mark: "#bcabf1", edge: "#bcabf159", glow: "#bcabf12e" },
  teal: { mark: "#60ccc5", edge: "#60ccc559", glow: "#60ccc52e" },
  orchid: { mark: "#e09fd1", edge: "#e09fd159", glow: "#e09fd12e" },
  sage: { mark: "#95c78a", edge: "#95c78a59", glow: "#95c78a2e" },
};

// Quiet factory roles. Brand colors stay the same in both themes.
// Ground, panel, and neutral text swap. Terminal, diff, and syntax stay outside these roles.
export const quietFactory = {
  ink: "#14120D",
  paper: "#FAFDF7",
  lemon: "#F5C518",
  // Factory screens use a warm ground and one indigo action. Host chrome stays Lemon.
  factoryIndigo: "#2C3A8C",
  factoryIndigoDark: "#9AABF0",
  tangerine: "#FF5A1F",
  rust: "#C2410C",
  shop: "#2A2519",
  light: {
    ground: "#FAFDF7",
    panel: "#F1F4EB",
    text: "#14120D",
    body: "#41443B",
    caption: "#666A5C",
    hairline: "#DEE3D5",
    sendbackText: "#C2410C",
  },
  dark: {
    ground: "#14120D",
    panel: "#2A2519",
    text: "#FAFDF7",
    body: "#D2CDBD",
    caption: "#A39D8A",
    hairline: "#3A3628",
    sendbackText: "#FF5A1F",
  },
} as const;
const brand = {
  paper: "#F9F8F6",
  hover: "#F2F0EB",
  raised: "#EBE8E1",
  pressed: "#E0DCD3",
  strong: "#D2CDC3",
  line: "#E5E2DA",
  lineSoft: "#EEECE6",
  muted: "#7C7575",
  extraMuted: "#B5B1A8",
  teal: "#76ABAE",
  charcoal: "#303841",
  charcoalBright: "#4A525C",
  yellow: "#FDEB9E",
  mint: "#7AE2CF",
  navy: "#06202B",
} as const;

// Semantic color tokens - Layer-based system
const lightSurfaces = {
  surface0: quietFactory.light.ground,
  surface1: quietFactory.light.panel,
  surface2: quietFactory.light.panel,
  surface3: quietFactory.light.panel,
  surface4: quietFactory.light.hairline,
} as const;

const lightSemanticColors = {
  ...lightSurfaces,
  surfaceDiffEmpty: brand.hover,
  surfaceSidebar: quietFactory.light.panel,
  surfaceSidebarHover: quietFactory.light.ground,
  surfaceSidebarSelected: quietFactory.light.panel,
  surfaceWorkspace: quietFactory.light.ground,

  foreground: quietFactory.light.text,
  foregroundMuted: quietFactory.light.body,
  foregroundExtraMuted: quietFactory.light.caption,

  border: quietFactory.light.hairline,
  borderAccent: quietFactory.light.hairline,

  accent: quietFactory.lemon,
  accentBright: quietFactory.lemon,
  accentForeground: quietFactory.ink,
  factoryGround: "#F6F1E8",
  factoryPanel: "#EFE8DC",
  factoryAccent: quietFactory.factoryIndigo,
  factoryAccentForeground: "#F6F1E8",

  destructive: quietFactory.tangerine,
  destructiveForeground: quietFactory.ink,
  success: brand.teal,
  successForeground: brand.navy,
  sendbackText: quietFactory.light.sendbackText,

  ...lightDiffColors,
  ...lightStatusColors,
  ...lightStatusDotColors,
  pairColors: lightPairColors,

  terminal: {
    background: "#06202B",
    foreground: "#d4d4d8",
    cursor: "#d4d4d8",
    cursorAccent: "#06202B",
    selectionBackground: "rgba(250, 250, 250, 0.18)",
    selectionForeground: "#fafafa",

    black: "#1a1a1a",
    red: "#e07070",
    green: "#5dba80",
    yellow: "#d4a44a",
    blue: "#6a9de0",
    magenta: "#b07ad0",
    cyan: brand.mint,
    white: "#d4d4d8",

    brightBlack: "#3f3f46",
    brightRed: "#e89090",
    brightGreen: "#7ecf9a",
    brightYellow: "#e0be6e",
    brightBlue: "#8ab4e8",
    brightMagenta: "#c49ae0",
    brightCyan: "#4DE8EB",
    brightWhite: "#f0f0f2",
  },
} as const;

// ---------------------------------------------------------------------------
// Dark theme variant builder
// ---------------------------------------------------------------------------

interface DarkThemeConfig {
  surface0: string;
  surface1: string;
  surface2: string;
  surface3: string;
  surface4: string;
  surfaceDiffEmpty: string;
  surfaceSidebar: string;
  surfaceSidebarHover?: string;
  surfaceWorkspace?: string;
  foreground?: string;
  foregroundMuted: string;
  foregroundExtraMuted: string;
  border: string;
  borderAccent: string;
  accent: string;
  accentBright: string;
  accentForeground?: string;
  factoryGround?: string;
  factoryPanel?: string;
  factoryAccent?: string;
  factoryAccentForeground?: string;
  success?: string;
  successForeground?: string;
  destructive: string;
  destructiveForeground?: string;
  sendbackText?: string;
  terminalBlack: string;
  terminalBrightBlack: string;
}

const darkTerminalAnsi = {
  red: "#e07070",
  green: "#5dba80",
  yellow: "#d4a44a",
  blue: "#6a9de0",
  magenta: "#b07ad0",
  cyan: brand.mint,
  white: "#d4d4d8",
  brightRed: "#e89090",
  brightGreen: "#7ecf9a",
  brightYellow: "#e0be6e",
  brightBlue: "#8ab4e8",
  brightMagenta: "#c49ae0",
  brightCyan: "#4DE8EB",
  brightWhite: "#f0f0f2",
} as const;

function buildDarkSemanticColors(tint: DarkThemeConfig) {
  const foreground = tint.foreground ?? "#fafafa";
  return {
    surface0: tint.surface0,
    surface1: tint.surface1,
    surface2: tint.surface2,
    surface3: tint.surface3,
    surface4: tint.surface4,
    surfaceDiffEmpty: tint.surfaceDiffEmpty,
    surfaceSidebar: tint.surfaceSidebar,
    surfaceSidebarHover: tint.surfaceSidebarHover ?? tint.surface1,
    surfaceSidebarSelected: tint.surface2,
    surfaceWorkspace: tint.surfaceWorkspace ?? tint.surface1,

    foreground,
    foregroundMuted: tint.foregroundMuted,
    foregroundExtraMuted: tint.foregroundExtraMuted,

    border: tint.border,
    borderAccent: tint.borderAccent,

    accent: tint.accent,
    accentBright: tint.accentBright,
    accentForeground: tint.accentForeground ?? "#ffffff",
    factoryGround: tint.surface0,
    factoryPanel: tint.surface1,
    factoryAccent: quietFactory.factoryIndigoDark,
    factoryAccentForeground: "#14120D",

    destructive: tint.destructive,
    destructiveForeground: tint.destructiveForeground ?? "#ffffff",
    sendbackText: tint.sendbackText ?? tint.destructive,
    success: tint.success ?? tint.accent,
    successForeground: tint.successForeground ?? "#ffffff",

    ...darkDiffColors,
    ...darkStatusColors,
    ...darkStatusDotColors,
    pairColors: darkPairColors,

    terminal: {
      background: tint.surface0,
      foreground,
      cursor: foreground,
      cursorAccent: tint.surface0,
      selectionBackground: "rgba(255, 255, 255, 0.2)",
      selectionForeground: foreground,
      black: tint.terminalBlack,
      ...darkTerminalAnsi,
      brightBlack: tint.terminalBrightBlack,
    },
  };
}

// ---------------------------------------------------------------------------
// Dark tint definitions
// ---------------------------------------------------------------------------

// Default dark: Ink ground, Shop panels, Paper text, Lemon actions.
const openkalsDarkColors = buildDarkSemanticColors({
  surface0: quietFactory.dark.ground,
  surface1: quietFactory.dark.panel,
  surface2: quietFactory.dark.panel,
  surface3: quietFactory.dark.panel,
  surface4: quietFactory.dark.hairline,
  surfaceDiffEmpty: "#142833",
  surfaceSidebar: quietFactory.dark.panel,
  surfaceSidebarHover: quietFactory.dark.ground,
  surfaceWorkspace: quietFactory.dark.ground,
  foreground: quietFactory.dark.text,
  foregroundMuted: quietFactory.dark.body,
  foregroundExtraMuted: quietFactory.dark.caption,
  border: quietFactory.dark.hairline,
  borderAccent: quietFactory.dark.hairline,
  accent: quietFactory.lemon,
  accentBright: quietFactory.lemon,
  accentForeground: quietFactory.ink,
  factoryGround: "#1C1914",
  factoryPanel: "#2A251C",
  factoryAccent: quietFactory.factoryIndigoDark,
  factoryAccentForeground: "#14120D",
  success: brand.mint,
  successForeground: quietFactory.ink,
  destructive: quietFactory.tangerine,
  destructiveForeground: quietFactory.ink,
  sendbackText: quietFactory.dark.sendbackText,
  terminalBlack: "#041A24",
  terminalBrightBlack: "#4A525C",
});

// Neutral — gray, no tint
const neutralDarkColors = buildDarkSemanticColors({
  surface0: "#18181b",
  surface1: "#1f1f22",
  surface2: "#27272a",
  surface3: "#3f3f46",
  surface4: "#52525b",
  surfaceDiffEmpty: "#242427",
  surfaceSidebar: "#131316",
  foregroundMuted: "#a1a1aa",
  foregroundExtraMuted: "#71717a",
  border: "#27272a",
  borderAccent: "#303036",
  accent: "#e4e4e7",
  accentBright: "#fafafa",
  accentForeground: "#18181b", // monochrome accent is near-white — needs dark text
  destructive: "#c44a4a", // neutral red, hue 0 — clearly red without screaming
  terminalBlack: "#131316",
  terminalBrightBlack: "#3f3f46",
});

// Midnight — subtle blue tint
const midnightDarkColors = buildDarkSemanticColors({
  surface0: "#161820",
  surface1: "#1c1e27",
  surface2: "#252731",
  surface3: "#3c3e4c",
  surface4: "#535564",
  surfaceDiffEmpty: "#222430",
  surfaceSidebar: "#121420",
  foregroundMuted: "#9a9db0",
  foregroundExtraMuted: "#6b6e82",
  border: "#242636",
  borderAccent: "#2e3040",
  accent: "#3b6fcf",
  accentBright: "#7eaaeb",
  destructive: "#c44a52", // red with a hint of cool lean against the blue tint
  terminalBlack: "#121420",
  terminalBrightBlack: "#3c3e4c",
});

// Warm — warm neutral with a subtle orange undertone
const warmDarkColors = buildDarkSemanticColors({
  surface0: "#1f1f1e",
  surface1: "#262523",
  surface2: "#2f2d2b",
  surface3: "#4a4745",
  surface4: "#605d5b",
  surfaceDiffEmpty: "#2a2826",
  surfaceSidebar: "#1a1918",
  foregroundMuted: "#ada9a5",
  foregroundExtraMuted: "#78746f",
  border: "#2c2a27",
  borderAccent: "#36332f",
  accent: "#d97757",
  accentBright: "#e89a7f",
  destructive: "#cf513e", // warm orange-red, hue ~10 — sits with the orange accent
  terminalBlack: "#1a1918",
  terminalBrightBlack: "#4a4745",
});

// Slate — blue-tinted dark
const slateDarkColors = buildDarkSemanticColors({
  surface0: "#282c34",
  surface1: "#2f333d",
  surface2: "#383c48",
  surface3: "#4a4f5e",
  surface4: "#5b6175",
  surfaceDiffEmpty: "#323643",
  surfaceSidebar: "#21252d",
  foregroundMuted: "#c8ccd8",
  foregroundExtraMuted: "#a0a4b2",
  border: "#353a47",
  borderAccent: "#3f4454",
  accent: "#89b4fa",
  accentBright: "#b4d0fc",
  destructive: "#c44a55", // red with slight cool lean against the slate-blue surfaces
  terminalBlack: "#21252d",
  terminalBrightBlack: "#4a4f5e",
});

export const SPACING = {
  0: 0,
  0.5: 2,
  1: 4,
  1.5: 6,
  2: 8,
  3: 12,
  4: 16,
  6: 24,
  8: 32,
  12: 48,
  16: 64,
  20: 80,
  24: 96,
  32: 128,
} as const;

export const FONT_SIZE = {
  code: 12,
  sm: 12,
  base: 14,
  lg: 16,
  xl: 18,
  "2xl": 20,
  "3xl": 22,
  "4xl": 26,
} as const;

export const LINE_HEIGHT = {
  diff: 22,
} as const;

export const ICON_SIZE = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
} as const;

export const FONT_WEIGHT = {
  normal: "normal" as const,
  medium: "500" as const,
  semibold: "600" as const,
  bold: "bold" as const,
} as const;

export const BORDER_RADIUS = {
  none: 0,
  sm: 4,
  base: 0,
  md: 8,
  lg: 8,
  xl: 12,
  "2xl": 0,
  full: 9999,
} as const;

export const BORDER_WIDTH = {
  0: 0,
  1: 1,
  2: 2,
} as const;

export const OPACITY = {
  0: 0,
  50: 0.5,
  100: 1,
} as const;

// Platform defaults seed the common font roles. Empty interface/code preferences
// resolve to their defaults; display remains independent of those preferences.
export const DEFAULT_UI_FONT_STACK: string = quietFactoryUiFontStack(Platform.OS);

export const DEFAULT_MONO_FONT_STACK: string = quietFactoryMonoFontStack(Platform.OS);

export const DEFAULT_DISPLAY_FONT_STACK: string = quietFactoryDisplayFontStack(Platform.OS);

// `fontSize`, `fontFamily`, and `lineHeight` are deliberately widened to plain
// `number`/`string` (not narrowed by `as const`) so the appearance updater can patch
// them at runtime via `UnistylesRuntime.updateTheme`. The remaining tokens keep their
// literal types.
interface CommonTheme {
  spacing: typeof SPACING;
  fontSize: Record<keyof typeof FONT_SIZE, number>;
  fontFamily: { ui: string; mono: string; display: string };
  lineHeight: Record<keyof typeof LINE_HEIGHT, number>;
  iconSize: typeof ICON_SIZE;
  fontWeight: typeof FONT_WEIGHT;
  borderRadius: typeof BORDER_RADIUS;
  borderWidth: typeof BORDER_WIDTH;
  opacity: typeof OPACITY;
}

const commonTheme: CommonTheme = {
  spacing: SPACING,
  fontSize: FONT_SIZE,
  fontFamily: {
    ui: DEFAULT_UI_FONT_STACK,
    mono: DEFAULT_MONO_FONT_STACK,
    display: DEFAULT_DISPLAY_FONT_STACK,
  },
  lineHeight: LINE_HEIGHT,
  iconSize: ICON_SIZE,
  fontWeight: FONT_WEIGHT,
  borderRadius: BORDER_RADIUS,
  borderWidth: BORDER_WIDTH,
  opacity: OPACITY,
};

const quietShadow = {
  sm: {
    shadowColor: "transparent",
    shadowOffset: { width: 0, height: 0 },
    shadowRadius: 0,
    elevation: 0,
  },
  md: {
    shadowColor: "transparent",
    shadowOffset: { width: 0, height: 0 },
    shadowRadius: 0,
    elevation: 0,
  },
  lg: {
    shadowColor: "transparent",
    shadowOffset: { width: 0, height: 0 },
    shadowRadius: 0,
    elevation: 0,
  },
} as const;

function buildDarkTheme(semanticColors: ReturnType<typeof buildDarkSemanticColors>) {
  return {
    colorScheme: "dark" as const,
    colors: {
      ...semanticColors,
      palette: baseColors,
      syntax: darkHighlightColors,
    },
    shadow: quietShadow,
    ...commonTheme,
  } as const;
}

export const darkTheme = buildDarkTheme(openkalsDarkColors);
export const darkNeutralTheme = buildDarkTheme(neutralDarkColors);
export const darkMidnightTheme = buildDarkTheme(midnightDarkColors);
export const darkWarmTheme = buildDarkTheme(warmDarkColors);
export const darkSlateTheme = buildDarkTheme(slateDarkColors);

// Black — zero-luminance background with high-contrast surfaces.
const blackDarkColors = buildDarkSemanticColors({
  surface0: "#000000",
  surface1: "#0a0a0a",
  surface2: "#111111",
  surface3: "#202020",
  surface4: "#2d2d2d",
  surfaceDiffEmpty: "#0c0c0c",
  surfaceSidebar: "#000000",
  foregroundMuted: "#a1a1aa",
  foregroundExtraMuted: "#71717a",
  border: "#1c1c1c",
  borderAccent: "#242424",
  accent: "#F9F8F6",
  accentBright: "#ffffff",
  accentForeground: "#000000",
  success: "#7AE2CF",
  successForeground: "#06202B",
  destructive: "#c44a4a",
  terminalBlack: "#595959",
  terminalBrightBlack: "#8a8a8a",
});

export const darkBlackTheme = buildDarkTheme(blackDarkColors);

export const lightTheme = {
  colorScheme: "light" as const,
  colors: {
    ...lightSemanticColors,
    palette: baseColors,
    syntax: lightHighlightColors,
  },
  shadow: quietShadow,
  ...commonTheme,
} as const;

// Keep compatibility with existing code
export const theme = lightTheme;

export const DEFAULT_THEME_FAMILY = {
  name: "Quiet Factory — Lemon",
  defaultPreference: "auto",
  systemThemes: {
    light: "light",
    dark: "dark",
  },
} as const;

export const THEME_OPTIONS = [
  {
    name: "light",
    group: "primary",
    family: DEFAULT_THEME_FAMILY.name,
    unistylesName: "light",
    theme: lightTheme,
    swatch: quietFactory.lemon,
  },
  {
    name: "dark",
    group: "primary",
    family: DEFAULT_THEME_FAMILY.name,
    unistylesName: "dark",
    theme: darkTheme,
    swatch: quietFactory.ink,
  },
  { name: "auto", group: "primary", family: DEFAULT_THEME_FAMILY.name },
  {
    name: "neutral",
    group: "variant",
    unistylesName: "darkNeutral",
    theme: darkNeutralTheme,
    swatch: "#808080",
  },
  {
    name: "midnight",
    group: "variant",
    unistylesName: "darkMidnight",
    theme: darkMidnightTheme,
    swatch: "#4A6BA8",
  },
  {
    name: "warm",
    group: "variant",
    unistylesName: "darkWarm",
    theme: darkWarmTheme,
    swatch: "#D97757",
  },
  {
    name: "slate",
    group: "variant",
    unistylesName: "darkSlate",
    theme: darkSlateTheme,
    swatch: "#8caaee",
  },
  {
    name: "black",
    group: "variant",
    unistylesName: "darkBlack",
    theme: darkBlackTheme,
    swatch: "#000000",
  },
] as const;

export type ThemePreference = (typeof THEME_OPTIONS)[number]["name"];

export const THEME_ID_ALIASES: Record<string, ThemePreference> = {
  // COMPAT(themeIds): stored ids before the settings-ui rename.
  zinc: "neutral",
  claude: "warm",
  ghostty: "slate",
  pureBlack: "black",
};

const VALID_THEME_PREFERENCES = new Set<string>(THEME_OPTIONS.map((option) => option.name));

export function resolveThemePreference(value: string): ThemePreference | null {
  const resolved = THEME_ID_ALIASES[value] ?? value;
  return VALID_THEME_PREFERENCES.has(resolved) ? (resolved as ThemePreference) : null;
}

export type ThemeName = Exclude<ThemePreference, "auto">;
type ConcreteThemeOption = Exclude<(typeof THEME_OPTIONS)[number], { name: "auto" }>;
export type Theme = ConcreteThemeOption["theme"];

const CONCRETE_THEME_OPTIONS = THEME_OPTIONS.filter(
  (option): option is ConcreteThemeOption => option.name !== "auto",
);

type ThemeToUnistyles = {
  [Name in ThemeName]: Extract<ConcreteThemeOption, { name: Name }>["unistylesName"];
};

type ThemeSwatches = {
  [Name in ThemeName]: Extract<ConcreteThemeOption, { name: Name }>["swatch"];
};

type RegisteredThemes = {
  [Option in ConcreteThemeOption as Option["unistylesName"]]: Option["theme"];
};

export const THEME_TO_UNISTYLES = Object.fromEntries(
  CONCRETE_THEME_OPTIONS.map((option) => [option.name, option.unistylesName]),
) as ThemeToUnistyles;

export const THEME_SWATCHES = Object.fromEntries(
  CONCRETE_THEME_OPTIONS.map((option) => [option.name, option.swatch]),
) as ThemeSwatches;

export const REGISTERED_THEMES = Object.fromEntries(
  CONCRETE_THEME_OPTIONS.map((option) => [option.unistylesName, option.theme]),
) as RegisteredThemes;

export function getNextThemePreference(current: ThemePreference): ThemePreference {
  const currentIndex = THEME_OPTIONS.findIndex((option) => option.name === current);
  const nextIndex = (currentIndex + 1) % THEME_OPTIONS.length;
  return THEME_OPTIONS[nextIndex]?.name ?? THEME_OPTIONS[0].name;
}
