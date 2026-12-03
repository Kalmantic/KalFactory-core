import React, { memo, useCallback, useLayoutEffect, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useReducedMotion } from "react-native-reanimated";
import { useRetainedPanelActive } from "@/components/retained-panel";
import {
  getWorkingPathPhase,
  getWorkingPathState,
  selectWorkingPathPhase,
  type WorkingPathPhase,
  type WorkingPathSegmentState,
} from "./working-path-state";

type PhaseListener = (phase: WorkingPathPhase) => void;

const phaseListeners = new Set<PhaseListener>();
let sharedPhase = getWorkingPathPhase(Date.now());
let sharedClockFrame: number | null = null;

function advanceSharedClock(): void {
  const nextPhase = getWorkingPathPhase(Date.now());
  if (nextPhase !== sharedPhase) {
    sharedPhase = nextPhase;
    for (const listener of phaseListeners) {
      listener(nextPhase);
    }
  }

  if (phaseListeners.size === 0) {
    sharedClockFrame = null;
    return;
  }
  sharedClockFrame = requestAnimationFrame(advanceSharedClock);
}

function subscribeToSharedClock(listener: PhaseListener): () => void {
  // A restarted clock may have been idle through several phase boundaries.
  // Re-anchor before the first subscriber paints so every visible path begins
  // on the same wall-clock phase.
  sharedPhase = getWorkingPathPhase(Date.now());
  phaseListeners.add(listener);
  listener(sharedPhase);

  if (sharedClockFrame === null) {
    sharedClockFrame = requestAnimationFrame(advanceSharedClock);
  }

  return () => {
    phaseListeners.delete(listener);
    if (phaseListeners.size === 0 && sharedClockFrame !== null) {
      cancelAnimationFrame(sharedClockFrame);
      sharedClockFrame = null;
    }
  };
}

function useWorkingPathPhase(active: boolean, reduceMotion: boolean): WorkingPathPhase {
  const [phase, setPhase] = useState(() =>
    selectWorkingPathPhase({ nowMs: Date.now(), reduceMotion }),
  );
  const handlePhaseChange = useCallback((nextPhase: WorkingPathPhase) => setPhase(nextPhase), []);

  useLayoutEffect(() => {
    if (!active || reduceMotion) {
      setPhase(selectWorkingPathPhase({ nowMs: Date.now(), reduceMotion }));
      return;
    }
    return subscribeToSharedClock(handlePhaseChange);
  }, [active, handlePhaseChange, reduceMotion]);

  return reduceMotion ? selectWorkingPathPhase({ nowMs: Date.now(), reduceMotion }) : phase;
}

export const WorkingPath = memo(function WorkingPath() {
  const active = useRetainedPanelActive();
  const reduceMotion = useReducedMotion();
  const state = getWorkingPathState(useWorkingPathPhase(active, reduceMotion));
  const activeHaloStyle = {
    opacity: state.activeHalo.opacity,
    transform: [{ scale: state.activeHalo.scale }],
  };

  return (
    <View
      accessible={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={styles.path}
      testID="turn-working-path"
    >
      <View
        style={[styles.rail, styles.firstRail, railStyle(state.rails[0])]}
        testID="turn-working-path-complete-rail"
      />
      <View
        style={[styles.rail, styles.secondRail, railStyle(state.rails[1])]}
        testID="turn-working-path-queued-rail"
      />
      <View style={[styles.activeHalo, activeHaloStyle]} testID="turn-working-path-active-halo" />
      <View
        style={[styles.node, styles.completedNode, nodeStyle(state.nodes[0])]}
        testID="turn-working-path-complete"
      />
      <View style={styles.activeNode} testID="turn-working-path-active">
        <View style={styles.activeNodeCore} testID="turn-working-path-active-core" />
      </View>
      <View
        style={[styles.node, styles.rightNode, nodeStyle(state.nodes[2])]}
        testID="turn-working-path-pending"
      />
    </View>
  );
});

function nodeStyle(state: WorkingPathSegmentState) {
  return state === "queued" ? styles.queuedNode : styles.completeSegment;
}

function railStyle(state: WorkingPathSegmentState) {
  return state === "queued" ? styles.queuedSegment : styles.completeSegment;
}

const styles = StyleSheet.create((theme) => ({
  path: {
    width: 44,
    height: 16,
    position: "relative",
  },
  node: {
    width: 6,
    height: 6,
    top: 5,
    position: "absolute",
    borderRadius: theme.borderRadius.full,
  },
  completedNode: {
    left: 0,
  },
  rightNode: {
    left: 38,
  },
  queuedNode: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusWarning,
  },
  rail: {
    width: 11,
    height: 2,
    top: 7,
    position: "absolute",
    borderRadius: theme.borderRadius.full,
  },
  firstRail: {
    left: 6,
  },
  secondRail: {
    left: 27,
  },
  completeSegment: {
    backgroundColor: theme.colors.statusSuccess,
  },
  queuedSegment: {
    backgroundColor: theme.colors.statusWarning,
  },
  activeHalo: {
    width: 10,
    height: 10,
    left: 17,
    top: 3,
    position: "absolute",
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusSuccess,
    borderRadius: theme.borderRadius.full,
  },
  activeNode: {
    width: 10,
    height: 10,
    left: 17,
    top: 3,
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusSuccess,
    borderRadius: theme.borderRadius.full,
  },
  activeNodeCore: {
    width: 4,
    height: 4,
    backgroundColor: theme.colors.statusSuccess,
    borderRadius: theme.borderRadius.full,
  },
}));
