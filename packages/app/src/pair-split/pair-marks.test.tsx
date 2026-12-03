/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  theme: null as unknown,
  pair: null as null | { color: number },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: { web?: unknown; default?: unknown }) => options.web },
  View: ({ style, testID }: { style?: unknown; testID?: string }) => (
    <div data-testid={testID} data-style={JSON.stringify(style)} />
  ),
}));

// Styles resolve against whichever theme the test picked, like Unistyles does on a theme switch.
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: unknown) => Record<string, unknown>) =>
      new Proxy({}, { get: (_target, key: string) => factory(holder.theme)[key] }),
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("./pair-context", () => ({ usePair: () => holder.pair }));

import { darkTheme, lightTheme, quietFactory } from "@/styles/theme";
import { PairPaneEdge, PairTabMark } from "./pair-marks";
import { pairColorOf } from "./pair-colors";
import { usePairSplitStore } from "./store";
import { PAIR_COLOR_COUNT } from "./state";

const SERVER = "srv";
const WORKSPACE = "wks";
const KEY = `${SERVER}:${WORKSPACE}`;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
}

function styleOf(testID: string): Record<string, unknown> | null {
  const element = container!.querySelector(`[data-testid="${testID}"]`);
  return element ? JSON.parse(element.getAttribute("data-style") ?? "null") : null;
}

function markColors(agentIds: string[]) {
  render(
    <>
      {agentIds.map((agentId) => (
        <PairTabMark
          key={agentId}
          serverId={SERVER}
          workspaceId={WORKSPACE}
          agentId={agentId}
          variant="underline"
        />
      ))}
    </>,
  );
  return Object.fromEntries(
    agentIds.map((agentId) => [
      agentId,
      (styleOf(`pair-tab-mark-${agentId}`)?.backgroundColor as string | undefined) ?? null,
    ]),
  );
}

function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(
    (index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255,
  );
  const max = Math.max(r!, g!, b!);
  const min = Math.min(r!, g!, b!);
  const delta = max - min;
  if (delta === 0) return 0;
  let raw = (r! - g!) / delta + 4;
  if (max === r) raw = ((g! - b!) / delta) % 6;
  else if (max === g) raw = (b! - r!) / delta + 2;
  return (raw * 60 + 360) % 360;
}

function contrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((channel) =>
        channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      );
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

describe("pair highlight colours", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    holder.theme = lightTheme;
    holder.pair = null;
    usePairSplitStore.setState({ pairs: {}, maxPairsPerWorkspace: 5 });
    const store = usePairSplitStore.getState();
    store.pair(KEY, "ada", "lin");
    store.pair(KEY, "kai", "mo");
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    vi.unstubAllGlobals();
  });

  it("gives both agents of a pair the same tab colour and each pair its own", () => {
    const colors = markColors(["ada", "lin", "kai", "mo", "solo"]);
    expect(colors.ada).toBe(lightTheme.colors.pairColors.sky.mark);
    expect(colors.lin).toBe(colors.ada);
    expect(colors.kai).toBe(lightTheme.colors.pairColors.violet.mark);
    expect(colors.mo).toBe(colors.kai);
    expect(colors.kai).not.toBe(colors.ada);
    expect(colors.solo).toBeNull();
  });

  it("keeps a pair's colour when another pair ends", () => {
    usePairSplitStore.getState().unpair(KEY, "ada");
    const colors = markColors(["ada", "kai", "mo"]);
    expect(colors.ada).toBeNull();
    expect(colors.kai).toBe(pairColorOf(lightTheme, 1).mark);
  });

  it("draws the dark theme's colours in dark", () => {
    holder.theme = darkTheme;
    const colors = markColors(["ada", "kai"]);
    expect(colors.ada).toBe(pairColorOf(darkTheme, 0).mark);
    expect(colors.kai).toBe(pairColorOf(darkTheme, 1).mark);
    expect(colors.ada).not.toBe(pairColorOf(lightTheme, 0).mark);
  });

  it("edges a paired pane in its pair's colour, and leaves other panes alone", () => {
    render(<PairPaneEdge />);
    expect(styleOf("pair-pane-edge")).toBeNull();
    act(() => root!.unmount());
    container!.remove();
    holder.pair = { color: 1 };
    render(<PairPaneEdge />);
    const style = styleOf("pair-pane-edge")!;
    const color = pairColorOf(lightTheme, 1);
    expect(style.boxShadow).toBe(`inset 0 0 0 1px ${color.edge}, inset 0 0 24px ${color.glow}`);
    expect(style.borderWidth).toBeUndefined();
  });

  it("defines one distinct colour per possible pair, none of them red or amber", () => {
    for (const theme of [lightTheme, darkTheme]) {
      const marks = Object.values(theme.colors.pairColors).map((color) => color.mark);
      expect(marks).toHaveLength(PAIR_COLOR_COUNT);
      expect(new Set(marks).size).toBe(PAIR_COLOR_COUNT);
      for (const mark of marks) {
        const h = hue(mark);
        // Red runs roughly 345–15 and amber/orange 15–55: both read as a warning.
        expect(h > 55 && h < 345, `${mark} has hue ${h.toFixed(0)}`).toBe(true);
      }
    }
  });

  it("keeps every tab mark visible against the theme's ground and panel", () => {
    for (const { mark } of Object.values(lightTheme.colors.pairColors)) {
      expect(contrast(mark, quietFactory.light.ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(mark, quietFactory.light.panel)).toBeGreaterThanOrEqual(3);
    }
    for (const { mark } of Object.values(darkTheme.colors.pairColors)) {
      expect(contrast(mark, quietFactory.dark.ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(mark, quietFactory.dark.panel)).toBeGreaterThanOrEqual(3);
    }
  });
});
