import { getRawFileIconSvg } from "@/components/material-file-icons";

/**
 * Keep the vendor geometry, but use the current theme's neutral icon color for first-party
 * chrome. The SVG table remains untouched for mechanical vendor updates.
 */
const EXPLICIT_PAINT = /\b(fill|stroke|stop-color)="#[0-9a-fA-F]{6}"/g;

const neutralized = new Map<string, Map<string, string>>();

function neutralizeSvg(svg: string, color: string): string {
  const explicitPaintNeutralized = svg.replace(
    EXPLICIT_PAINT,
    (_paint, attribute: string) => `${attribute}="${color}"`,
  );
  // A vendor path without fill inherits SVG's black default unless the root provides a paint.
  // Preserve authored root fill (including none and gradient references) and only supply the
  // neutral inherited paint when the vendor left it unspecified.
  return explicitPaintNeutralized.replace(/^<svg\b([^>]*)>/, (root, attributes: string) =>
    /\bfill\s*=/.test(attributes) ? root : `<svg fill="${color}"${attributes}>`,
  );
}

/**
 * The SVG for a file, ready to render. Cache by vendor geometry and theme color so a theme
 * change updates the painted icon without changing its source mapping.
 */
export function getFileIconSvg(fileName: string, neutralColor: string): string {
  const raw = getRawFileIconSvg(fileName);
  let byColor = neutralized.get(raw);
  if (!byColor) {
    byColor = new Map();
    neutralized.set(raw, byColor);
  }
  const cached = byColor.get(neutralColor);
  if (cached !== undefined) return cached;

  const next = neutralizeSvg(raw, neutralColor);
  byColor.set(neutralColor, next);
  return next;
}
