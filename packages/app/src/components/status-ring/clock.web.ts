import { useCallback, useLayoutEffect, useRef, type RefCallback } from "react";
import type { View as NativeView } from "react-native";
import { STATUS_RING_PERIOD_MS } from "@/components/status-ring/geometry";

const STATUS_RING_KEYFRAMES: PropertyIndexedKeyframes = {
  transform: ["rotate(0deg)", "rotate(360deg)"],
};
const STATUS_RING_TIMING: KeyframeAnimationOptions = {
  duration: STATUS_RING_PERIOD_MS,
  easing: "linear",
  iterations: Number.POSITIVE_INFINITY,
};
const STATUS_RING_TIMELINE_START_MS = 0;

export function useStatusRingAnimationRef(): RefCallback<NativeView> {
  const arcElement = useRef<HTMLElement | null>(null);
  const setArcElement = useCallback((instance: NativeView | null) => {
    arcElement.current = instance instanceof HTMLElement ? instance : null;
  }, []);

  useLayoutEffect(() => {
    const element = arcElement.current;
    if (!element) {
      return;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | null = null;
    const syncAnimation = () => {
      if (reducedMotion.matches) {
        animation?.cancel();
        animation = null;
      } else if (!animation) {
        animation = element.animate(STATUS_RING_KEYFRAMES, STATUS_RING_TIMING);
        animation.startTime = STATUS_RING_TIMELINE_START_MS;
      }
    };
    reducedMotion.addEventListener("change", syncAnimation);
    syncAnimation();
    return () => {
      reducedMotion.removeEventListener("change", syncAnimation);
      animation?.cancel();
    };
  }, []);

  return setArcElement;
}
