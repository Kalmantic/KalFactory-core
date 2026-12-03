import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Text } from "react-native";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { focusHintFits } from "./focus-hint-geometry";

interface Args {
  textInputRef: RefObject<EditingTextInputHandle | null>;
  hintRef: RefObject<Text | null>;
  enabled: boolean;
  placeholder: string;
  label: string;
}

export function useFocusHintFit({
  textInputRef,
  hintRef,
  enabled,
  placeholder,
  label,
}: Args): boolean {
  const [fits, setFits] = useState(false);
  const fontsReady = useRef(false);

  const measure = useCallback(() => {
    if (
      !enabled ||
      !placeholder ||
      !label ||
      !fontsReady.current ||
      !document.fonts ||
      document.fonts.status !== "loaded" ||
      typeof ResizeObserver === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      setFits(false);
      return;
    }
    const source = textInputRef.current?.getNativeRef();
    if (!(source instanceof HTMLTextAreaElement)) {
      setFits(false);
      return;
    }
    const hint = hintRef.current as unknown;
    if (!(hint instanceof HTMLElement)) {
      setFits(false);
      return;
    }
    const style = getComputedStyle(source, "::placeholder");
    const inputStyle = getComputedStyle(source);
    if (inputStyle.direction !== "ltr" || placeholder.includes("\n")) {
      setFits(false);
      return;
    }
    const context = document.createElement("canvas").getContext("2d");
    if (!context) {
      setFits(false);
      return;
    }
    context.font = style.font || inputStyle.font;
    const letterSpacing = Number.parseFloat(style.letterSpacing);
    const placeholderWidth =
      context.measureText(placeholder).width +
      (Number.isFinite(letterSpacing) ? letterSpacing * Math.max(0, placeholder.length - 1) : 0);
    const inputBox = source.getBoundingClientRect();
    const hintBox = hint.getBoundingClientRect();
    const fit = focusHintFits({
      textStart: inputBox.left + Number.parseFloat(inputStyle.paddingLeft),
      placeholderWidth,
      hintLeft: hintBox.left,
      hintRight: hintBox.right,
      inputRight: inputBox.right,
    });
    setFits((previous) => (previous === fit ? previous : fit));
  }, [enabled, hintRef, label, placeholder, textInputRef]);

  useLayoutEffect(() => {
    setFits(false);
    measure();
  }, [measure]);

  useEffect(() => {
    if (!enabled) return;
    const fonts = document.fonts;
    if (
      !fonts ||
      typeof ResizeObserver === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      setFits(false);
      return;
    }
    const source = textInputRef.current?.getNativeRef();
    if (!(source instanceof HTMLTextAreaElement)) return;
    const hint = hintRef.current as unknown;
    if (!(hint instanceof HTMLElement)) return;

    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(source);
    resizeObserver.observe(hint);
    const mutationObserver = new MutationObserver(measure);
    for (const element of [source, hint, document.documentElement, document.body]) {
      mutationObserver.observe(element, {
        attributes: true,
        attributeFilter: ["class", "style", "dir", "placeholder"],
      });
    }
    let active = true;
    fontsReady.current = false;
    void fonts.ready.then(() => {
      if (active) {
        fontsReady.current = true;
        measure();
      }
      return undefined;
    });
    const loading = () => {
      fontsReady.current = false;
      setFits(false);
    };
    const loaded = () => {
      fontsReady.current = true;
      measure();
    };
    fonts.addEventListener("loading", loading);
    fonts.addEventListener("loadingdone", loaded);
    fonts.addEventListener("loadingerror", loaded);
    window.addEventListener("resize", measure);
    return () => {
      active = false;
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      fonts.removeEventListener("loading", loading);
      fonts.removeEventListener("loadingdone", loaded);
      fonts.removeEventListener("loadingerror", loaded);
      window.removeEventListener("resize", measure);
    };
  }, [enabled, hintRef, measure, textInputRef]);

  return fits;
}
