import { describe, expect, it } from "vitest";
import { getFileIconSvg } from "./file-icon-svg";
import { getRawFileIconSvg } from "./material-file-icons";

const LIGHT_NEUTRAL = "#4b4f45";
const DARK_NEUTRAL = "#c8c6ba";

function explicitPaints(svg: string): string[] {
  const children = svg.replace(/^<svg\b[^>]*>/, "");
  return [...children.matchAll(/(?:fill|stroke|stop-color)="(#[0-9a-fA-F]{6})"/g)].map(
    (match) => match[1],
  );
}

function normalizedGeometry(svg: string): string {
  return svg.replace(/^<svg fill="#[0-9a-fA-F]{6}"/, "<svg").replace(/#[0-9a-fA-F]{6}/g, "#");
}

describe("getFileIconSvg", () => {
  it("keeps vendor geometry while replacing only explicit paint colors", () => {
    const raw = getRawFileIconSvg("index.ts");
    const neutral = getFileIconSvg("index.ts", LIGHT_NEUTRAL);

    expect(neutral).not.toBe(raw);
    expect(normalizedGeometry(neutral)).toBe(normalizedGeometry(raw));
    expect(explicitPaints(neutral)).toEqual(explicitPaints(raw).map(() => LIGHT_NEUTRAL));
  });

  it("uses the same neutral paint for multi-part file icons and gradients", () => {
    for (const file of ["main.py", "App.vue", "Main.kt"]) {
      const raw = getRawFileIconSvg(file);
      const neutral = getFileIconSvg(file, LIGHT_NEUTRAL);
      expect(explicitPaints(raw).length).toBeGreaterThan(1);
      expect(explicitPaints(neutral)).toEqual(explicitPaints(raw).map(() => LIGHT_NEUTRAL));
    }
    expect(explicitPaints(getFileIconSvg("pubspec.yaml", LIGHT_NEUTRAL))).toEqual([LIGHT_NEUTRAL]);
    expect(getFileIconSvg("Main.kt", LIGHT_NEUTRAL)).toContain('fill="url(#a)"');
  });

  it("gives the implicit OCaml path a neutral inherited fill without changing its geometry", () => {
    const raw = getRawFileIconSvg("Main.ml");
    const neutral = getFileIconSvg("Main.ml", LIGHT_NEUTRAL);
    expect(raw).toMatch(/^<svg\b(?![^>]*\bfill=)/);
    expect(neutral).toMatch(new RegExp(`^<svg fill="${LIGHT_NEUTRAL}"`));
    expect(neutral.replace(` fill="${LIGHT_NEUTRAL}"`, "").replace(/#[0-9a-fA-F]{6}/g, "#")).toBe(
      raw.replace(/#[0-9a-fA-F]{6}/g, "#"),
    );
    expect(getFileIconSvg("Main.ml", DARK_NEUTRAL)).toContain(`<svg fill="${DARK_NEUTRAL}"`);
    expect(getFileIconSvg("notes.txt", LIGHT_NEUTRAL)).toContain(
      '<svg xmlns="http://www.w3.org/2000/svg" fill="none"',
    );
  });

  it("caches by vendor icon and active theme color", () => {
    expect(getFileIconSvg("a.ts", LIGHT_NEUTRAL)).toBe(getFileIconSvg("b.ts", LIGHT_NEUTRAL));
    expect(getFileIconSvg("a.ts", DARK_NEUTRAL)).toBe(getFileIconSvg("b.ts", DARK_NEUTRAL));
    expect(getFileIconSvg("a.ts", LIGHT_NEUTRAL)).not.toBe(getFileIconSvg("a.ts", DARK_NEUTRAL));
    expect(explicitPaints(getFileIconSvg("a.ts", DARK_NEUTRAL))).toEqual([DARK_NEUTRAL]);
  });

  it("falls back to the default icon for unknown extensions", () => {
    expect(getFileIconSvg("thing.qqq", LIGHT_NEUTRAL)).toBe(getFileIconSvg("thing", LIGHT_NEUTRAL));
  });
});
