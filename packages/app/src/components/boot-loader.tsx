import brandMark from "../../assets/brand/kal-factory.json";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  type PressableStateCallbackType,
  Text,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import Svg, { G, Path, Polygon } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import { useEarliestOnlineHostServerId, useHostRuntimeBootstrapState } from "@/app/_layout";
import { QuietFactoryMark } from "@/components/quiet-factory-lockup";
import { APP_BRAND_NAME } from "@/constants/distribution";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useInstalledPlugins } from "@/plugins/registry";
import { useIsLastWorkspaceSelectionHydrated } from "@/stores/navigation-active-workspace-store";

/**
 * The boot loader. Each slab is one startup phase the app can observe, built
 * from the bottom up; it never animates progress it cannot see, and it never
 * holds the app: navigation leaves it whenever the route is ready. A start that
 * is ready within SHOW_AFTER_MS shows only the mark, so a warm start never
 * flashes a loader.
 *
 * design/boot-loader/index.html is the reference, and its numbers are used as
 * they are: the slab geometry, the type sizes, the 1080 px window and the
 * motion (slabs drop 14 px over 550 ms on the prototype's ease, the active slab
 * breathes over 1.6 s, the spinner turns every 0.9 s).
 */
const SHOW_AFTER_MS = 400;
const SLOW_AFTER_MS = 6000;

export type BootPhaseId = "host" | "connect" | "factory" | "workspace";
export type BootPhaseState = "pending" | "active" | "done";

const PHASES: readonly BootPhaseId[] = ["host", "connect", "factory", "workspace"];

function phaseState(done: boolean, previousDone: boolean): BootPhaseState {
  if (!previousDone) return "pending";
  return done ? "done" : "active";
}

/** Each phase reads one real signal; a phase is active once the one below it is done. */
function useBootPhases(): Record<BootPhaseId, BootPhaseState> {
  const bootstrap = useHostRuntimeBootstrapState();
  const onlineHost = useEarliestOnlineHostServerId();
  const plugins = useInstalledPlugins();
  const workspaceHydrated = useIsLastWorkspaceSelectionHydrated();
  const done: Record<BootPhaseId, boolean> = {
    host: bootstrap.startupBlocker.kind !== "managed-daemon-starting",
    connect: onlineHost !== null,
    factory: onlineHost !== null && plugins.some((plugin) => plugin.serverId === onlineHost),
    workspace: workspaceHydrated,
  };
  const states = {} as Record<BootPhaseId, BootPhaseState>;
  let previousDone = true;
  for (const id of PHASES) {
    states[id] = phaseState(done[id], previousDone);
    previousDone = states[id] === "done";
  }
  return states;
}

// Isometric slabs in the prototype's 340×330 box: a = half width, b = half depth, t = thickness.
const BOX_W = 340;
const BOX_H = 330;
// The bottom slab reaches y = 350; the prototype lets it overflow its 330 box, and so does this.
const DRAW_H = 352;
const CX = 170;
const A = 120;
const B = 52;
const T = 18;
const STEP = T + 12;
const BASE_Y = 228;

function faces(index: number) {
  const y = BASE_Y - index * STEP;
  return {
    top: `${CX},${y} ${CX + A},${y + B} ${CX},${y + 2 * B} ${CX - A},${y + B}`,
    left: `${CX - A},${y + B} ${CX},${y + 2 * B} ${CX},${y + 2 * B + T} ${CX - A},${y + B + T}`,
    right: `${CX},${y + 2 * B} ${CX + A},${y + B} ${CX + A},${y + B + T} ${CX},${y + 2 * B + T}`,
    // A 24 px icon laid flat on the top face.
    icon: `translate(${CX} ${y + B}) matrix(0.866 0.5 -0.866 0.5 0 0) scale(1.15) translate(-12 -12)`,
  };
}

// Lucide paths (24×24), drawn as strokes, shared by the slab faces and the phase list.
const ICON: Record<BootPhaseId | "check" | "list", string> = {
  host: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  connect:
    "M12 8V4H8M4 12a8 8 0 0 0 8 8M2 14h2M20 14h2M15 13v2M9 13v2M6 8h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z",
  factory:
    "M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2ZM17 18h1M12 18h1M7 18h1",
  workspace:
    "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
  check: "M20 6 9 17l-5-5",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
};

/** The prototype's --ease. */
const ease = () => Easing.bezier(0.32, 0.72, 0, 1);

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (alive) setReduced(value);
      return value;
    });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

interface Faces {
  top: string;
  left: string;
  right: string;
  icon: string;
  iconOpacity: number;
}

interface BootPalette {
  pending: Faces;
  active: Faces;
  done: Faces;
  glyph: string;
  fg: string;
  body: string;
  caption: string;
  hairline: string;
  teal: string;
}

// The prototype's slab faces; the ground, type and hairline come from the theme.
function bootPalette(theme: Theme): BootPalette {
  const dark = theme.colorScheme === "dark";
  const caption = theme.colors.foregroundExtraMuted;
  return {
    pending: dark
      ? { top: "#24201A", left: "#1D1A14", right: "#191611", icon: caption, iconOpacity: 0 }
      : { top: "#F1F4EB", left: "#E6EADD", right: "#DDE2D2", icon: caption, iconOpacity: 0 },
    active: {
      top: "#F5C518",
      left: "#D9AD12",
      right: "#C29A0C",
      icon: "#14120D",
      iconOpacity: 0.85,
    },
    done: dark
      ? { top: "#3A3628", left: "#2F2B20", right: "#27241B", icon: caption, iconOpacity: 0.9 }
      : { top: "#E3E8D8", left: "#D3D9C6", right: "#C6CDB8", icon: caption, iconOpacity: 0.9 },
    glyph: theme.colors.foreground,
    fg: theme.colors.foreground,
    body: theme.colors.foregroundMuted,
    caption,
    hairline: theme.colors.border,
    teal: dark ? "#8FC3C6" : "#4F8F93",
  };
}

/** One slab: invisible until its phase starts, then it drops into place. */
function Slab({
  index,
  id,
  state,
  reduced,
  palette,
  width,
  height,
}: {
  index: number;
  id: BootPhaseId;
  state: BootPhaseState;
  reduced: boolean;
  palette: BootPalette;
  width: number;
  height: number;
}) {
  const entered = state !== "pending";
  const opacity = useRef(new Animated.Value(entered && reduced ? 1 : 0)).current;
  const drop = useRef(new Animated.Value(entered && reduced ? 0 : -14)).current;
  const breathe = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!entered) return;
    const animation = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: reduced ? 0 : 450,
        easing: ease(),
        useNativeDriver: false,
      }),
      Animated.timing(drop, {
        toValue: 0,
        duration: reduced ? 0 : 550,
        easing: ease(),
        useNativeDriver: false,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [drop, entered, opacity, reduced]);
  useEffect(() => {
    if (state !== "active" || reduced) {
      breathe.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, {
          toValue: -3,
          duration: 800,
          easing: ease(),
          useNativeDriver: false,
        }),
        Animated.timing(breathe, {
          toValue: 0,
          duration: 800,
          easing: ease(),
          useNativeDriver: false,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [breathe, reduced, state]);
  const shape = faces(index);
  const colors = palette[state];
  const style = useMemo(
    () => [styles.slabLayer, { opacity, transform: [{ translateY: Animated.add(drop, breathe) }] }],
    [breathe, drop, opacity],
  );
  return (
    <Animated.View pointerEvents="none" style={style}>
      <Svg width={width} height={height} viewBox={`0 0 ${BOX_W} ${DRAW_H}`}>
        <Polygon points={shape.left} fill={colors.left} />
        <Polygon points={shape.right} fill={colors.right} />
        <Polygon points={shape.top} fill={colors.top} />
        <G transform={shape.icon} opacity={colors.iconOpacity}>
          <Path
            d={ICON[id]}
            fill="none"
            stroke={colors.icon}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </G>
      </Svg>
    </Animated.View>
  );
}

/** The mark lands on top of the stack once every phase is done. */
function StackMark({
  ready,
  reduced,
  palette,
  width,
  height,
}: {
  ready: boolean;
  reduced: boolean;
  palette: BootPalette;
  width: number;
  height: number;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!ready) return;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: reduced ? 0 : 600,
      easing: ease(),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, ready, reduced]);
  const topY = BASE_Y - (PHASES.length - 1) * STEP;
  const style = useMemo(
    () => [
      styles.slabLayer,
      {
        opacity: progress,
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
        ],
      },
    ],
    [progress],
  );
  return (
    <Animated.View pointerEvents="none" style={style}>
      <Svg width={width} height={height} viewBox={`0 0 ${BOX_W} ${DRAW_H}`}>
        <G transform={`translate(${CX - 24} ${topY - 64}) scale(2)`}>
          <Path
            d={`${brandMark.outline} ${brandMark.monogram}`}
            fill="none"
            stroke={palette.glyph}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </G>
      </Svg>
    </Animated.View>
  );
}

function BootStackView({
  phases,
  reduced,
  compact,
  palette,
}: {
  phases: Record<BootPhaseId, BootPhaseState>;
  reduced: boolean;
  compact: boolean;
  palette: BootPalette;
}) {
  const width = compact ? 240 : BOX_W;
  const scale = width / BOX_W;
  const height = Math.round(BOX_H * scale);
  const drawHeight = Math.round(DRAW_H * scale);
  const ready = PHASES.every((id) => phases[id] === "done");
  const boxStyle = useMemo(() => ({ width, height }), [width, height]);
  return (
    <View
      style={boxStyle}
      accessibilityRole="image"
      accessibilityLabel={`${APP_BRAND_NAME} starting`}
    >
      {PHASES.map((id, index) => (
        <Slab
          key={id}
          index={index}
          id={id}
          state={phases[id]}
          reduced={reduced}
          palette={palette}
          width={width}
          height={drawHeight}
        />
      ))}
      <StackMark
        ready={ready}
        reduced={reduced}
        palette={palette}
        width={width}
        height={drawHeight}
      />
    </View>
  );
}

const BootStack = withUnistyles(BootStackView, (theme: Theme) => ({ palette: bootPalette(theme) }));

function SpinnerView({ palette }: { palette: BootPalette }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: 900,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const style = useMemo(
    () => [
      styles.spinner,
      {
        borderColor: palette.hairline,
        borderTopColor: palette.fg,
        transform: [
          { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) },
        ],
      },
    ],
    [palette.fg, palette.hairline, turn],
  );
  return <Animated.View style={style} />;
}

const Spinner = withUnistyles(SpinnerView, (theme: Theme) => ({ palette: bootPalette(theme) }));

function LineIconView({
  d,
  color,
  size,
  strokeWidth,
}: {
  d: string;
  color: string;
  size: number;
  strokeWidth: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function phaseIconColor(state: BootPhaseState, palette: BootPalette): string {
  if (state === "pending") return palette.caption;
  if (state === "done") return palette.body;
  return palette.fg;
}

function PhaseTick({ state }: { state: BootPhaseState }) {
  if (state === "done") return <TealCheck />;
  if (state === "active") return <Spinner />;
  return null;
}

const PhaseIcon = withUnistyles(
  ({ id, state, palette }: { id: BootPhaseId; state: BootPhaseState; palette: BootPalette }) => (
    <LineIconView d={ICON[id]} color={phaseIconColor(state, palette)} size={18} strokeWidth={1.7} />
  ),
  (theme: Theme) => ({ palette: bootPalette(theme) }),
);

const TealCheck = withUnistyles(
  ({ palette }: { palette: BootPalette }) => (
    <LineIconView d={ICON.check} color={palette.teal} size={16} strokeWidth={2.2} />
  ),
  (theme: Theme) => ({ palette: bootPalette(theme) }),
);

const ListIcon = withUnistyles(
  ({ palette }: { palette: BootPalette }) => (
    <LineIconView d={ICON.list} color={palette.fg} size={16} strokeWidth={1.8} />
  ),
  (theme: Theme) => ({ palette: bootPalette(theme) }),
);

function PhaseRow({ id, state }: { id: BootPhaseId; state: BootPhaseState }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.row, state === "active" ? styles.rowActive : null]}>
      <View style={styles.rowIcon}>
        <PhaseIcon id={id} state={state} />
      </View>
      <View style={styles.rowText}>
        <Text
          style={[
            styles.rowLabel,
            state === "pending" ? styles.rowLabelPending : null,
            state === "done" ? styles.rowLabelDone : null,
          ]}
          numberOfLines={1}
        >
          {t(`startup.boot.${id}.label`)}
        </Text>
        <Text style={styles.rowDetail} numberOfLines={1}>
          {t(`startup.boot.${id}.${state === "done" ? "done" : "doing"}`)}
        </Text>
      </View>
      <View style={styles.tick}>
        <PhaseTick state={state} />
      </View>
    </View>
  );
}

/** What the loader actually observed, phase by phase, for Details. */
function useBootLog(phases: Record<BootPhaseId, BootPhaseState>): string[] {
  const startedAt = useRef(Date.now());
  const [log, setLog] = useState<string[]>([]);
  const seen = useRef(new Map<BootPhaseId, BootPhaseState>());
  useEffect(() => {
    const lines: string[] = [];
    for (const id of PHASES) {
      const state = phases[id];
      if (state === "pending" || seen.current.get(id) === state) continue;
      seen.current.set(id, state);
      const seconds = ((Date.now() - startedAt.current) / 1000).toFixed(1);
      lines.push(`${seconds}s  ${id}: ${state === "done" ? "ready" : "starting"}`);
    }
    if (lines.length > 0) setLog((current) => [...current, ...lines]);
  }, [phases]);
  return log;
}

export function BootLoader() {
  return <BootLoaderView phases={useBootPhases()} />;
}

/** The loader for a given set of phase states; BootLoader feeds it the real ones. */
export function BootLoaderView({ phases }: { phases: Record<BootPhaseId, BootPhaseState> }) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const reduced = useReducedMotion();
  const log = useBootLog(phases);
  const [shown, setShown] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const current = PHASES.find((id) => phases[id] === "active") ?? null;
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    setSlow(false);
    if (!current) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [current]);

  const detailsState = useMemo(() => ({ expanded: detailsOpen }), [detailsOpen]);
  const toggleDetails = useCallback(() => setDetailsOpen((open) => !open), []);

  const line = useMemo(
    () => (current ? `${t(`startup.boot.${current}.doing`)}…` : t("startup.boot.ready")),
    [current, t],
  );

  if (!shown) {
    return (
      <View testID="startup-splash" style={styles.screen}>
        <QuietFactoryMark size={48} />
      </View>
    );
  }

  return (
    <View testID="startup-splash" style={styles.screen}>
      <View style={[styles.layout, compact ? styles.layoutCompact : null]}>
        <View style={[styles.stackColumn, compact ? styles.columnCompact : null]}>
          <BootStack phases={phases} reduced={reduced} compact={compact} />
          <View style={styles.wordmark}>
            <Text style={styles.brand}>{APP_BRAND_NAME}</Text>
            <Text style={styles.verbs}>{t("startup.boot.verbs")}</Text>
          </View>
        </View>
        <View style={[styles.statusColumn, compact ? styles.statusColumnCompact : null]}>
          <View accessibilityLiveRegion="polite" accessibilityRole="text" style={styles.now}>
            <View style={[styles.nowLine, compact ? styles.nowLineCompact : null]}>
              {current ? <Spinner /> : null}
              <Text style={[styles.nowText, compact ? styles.nowTextCompact : null]}>{line}</Text>
            </View>
            <Text style={[styles.hint, compact ? styles.centered : null]}>
              {slow ? t("startup.boot.slowHint") : " "}
            </Text>
          </View>
          {compact ? null : (
            <>
              <View style={styles.rows}>
                {PHASES.map((id) => (
                  <PhaseRow key={id} id={id} state={phases[id]} />
                ))}
              </View>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={detailsState}
                  onPress={toggleDetails}
                  style={detailsButtonStyle}
                  testID="startup-boot-details"
                >
                  <ListIcon />
                  <Text style={styles.detailsLabel}>{t("startup.boot.details")}</Text>
                </Pressable>
              </View>
              {detailsOpen ? (
                <View style={styles.details} testID="startup-boot-log">
                  {log.map((entry) => (
                    <Text key={entry} style={styles.detailsLine}>
                      {entry}
                    </Text>
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      </View>
    </View>
  );
}

function detailsButtonStyle({
  pressed,
  hovered,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.detailsButton, hovered || pressed ? styles.detailsButtonHovered : null];
}

// Sizes are the prototype's, in px, so the loader reads the same at any window size.
const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface0,
  },
  layout: {
    width: "100%",
    maxWidth: 1080,
    flexDirection: "row",
    alignItems: "center",
    gap: 48,
    paddingTop: 64,
    paddingHorizontal: 88,
    paddingBottom: 56,
  },
  layoutCompact: {
    flexDirection: "column",
    gap: 24,
    paddingVertical: 48,
    paddingHorizontal: 28,
  },
  stackColumn: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    gap: 18,
  },
  columnCompact: {
    flex: 0,
    width: "100%",
  },
  slabLayer: {
    position: "absolute",
    top: 0,
    left: 0,
  },
  wordmark: {
    alignItems: "center",
    gap: 4,
  },
  brand: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: 22,
    fontWeight: "600",
    letterSpacing: -0.22,
  },
  verbs: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 12,
    letterSpacing: 1.68,
    textTransform: "uppercase",
    color: theme.colors.foregroundExtraMuted,
  },
  statusColumn: {
    flex: 1,
    minWidth: 0,
    gap: 22,
  },
  statusColumnCompact: {
    flex: 0,
    width: "100%",
    alignItems: "center",
    gap: 14,
  },
  now: {
    gap: 6,
    minHeight: 54,
  },
  nowLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  nowLineCompact: {
    justifyContent: "center",
  },
  nowText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 17,
    color: theme.colors.foreground,
  },
  nowTextCompact: {
    fontSize: 16,
  },
  hint: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 13,
    minHeight: 18,
    color: theme.colors.foregroundExtraMuted,
  },
  centered: {
    textAlign: "center",
  },
  spinner: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
  },
  rows: {
    gap: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  rowActive: {
    backgroundColor: theme.colors.surface1,
  },
  rowIcon: {
    width: 28,
    alignItems: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 14,
    color: theme.colors.foreground,
  },
  rowLabelPending: {
    color: theme.colors.foregroundExtraMuted,
  },
  rowLabelDone: {
    color: theme.colors.foregroundMuted,
  },
  rowDetail: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 12,
    marginTop: 1,
    color: theme.colors.foregroundExtraMuted,
  },
  tick: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    minHeight: 36,
  },
  detailsButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  detailsButtonHovered: {
    backgroundColor: theme.colors.surface1,
  },
  detailsLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 14,
    color: theme.colors.foreground,
  },
  details: {
    maxHeight: 140,
    overflow: "hidden",
  },
  detailsLine: {
    fontFamily: theme.fontFamily.mono,
    fontSize: 11.5,
    lineHeight: 18,
    color: theme.colors.foregroundExtraMuted,
  },
}));
