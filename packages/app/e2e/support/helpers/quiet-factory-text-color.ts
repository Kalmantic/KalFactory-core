import type { Page } from "@playwright/test";

export const QUIET_FACTORY_LEMON_TEXT_RGB = "rgb(245, 197, 24)";

export interface QuietFactoryTextFinding {
  text: string;
  category: "text-node" | "input-value" | "textarea-value" | "placeholder" | "before" | "after";
  color: string;
  nearestPaint: { color: string; tag: string; testId: string | null } | null;
  effectiveBackground: string;
  tag: string;
  testId: string | null;
}

export interface QuietFactoryTextColorAudit {
  textNodes: number;
  visibleTextNodes: number;
  functionalExcludedTextNodes: number;
  visiblePaintedText: {
    inputValues: number;
    textareaValues: number;
    placeholders: number;
    before: number;
    after: number;
  };
  functionalExcludedPaintedText: number;
  lemonFindings: QuietFactoryTextFinding[];
}

/** Browser-side collector. Keep this function self-contained so Playwright can serialize it. */
// eslint-disable-next-line complexity -- Visibility, field paint and pseudo paint share one serializable browser function.
export function collectQuietFactoryTextColor(
  root: Element,
  options: { lemon: string; excludeAppearancePreview: boolean },
): QuietFactoryTextColorAudit {
  const audit: QuietFactoryTextColorAudit = {
    textNodes: 0,
    visibleTextNodes: 0,
    functionalExcludedTextNodes: 0,
    visiblePaintedText: {
      inputValues: 0,
      textareaValues: 0,
      placeholders: 0,
      before: 0,
      after: 0,
    },
    functionalExcludedPaintedText: 0,
    lemonFindings: [],
  };
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;

  function clipping(value: string): boolean {
    return value === "hidden" || value === "clip" || value === "scroll" || value === "auto";
  }

  function visibleRects(rects: DOMRect[], element: Element): boolean {
    for (const rect of rects) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      let left = Math.max(rect.left, 0);
      let right = Math.min(rect.right, viewportWidth);
      let top = Math.max(rect.top, 0);
      let bottom = Math.min(rect.bottom, viewportHeight);
      let ancestor: Element | null = element;
      while (ancestor) {
        const style = getComputedStyle(ancestor);
        const opacity = Number.parseFloat(style.opacity);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          (Number.isFinite(opacity) && opacity <= 0)
        ) {
          return false;
        }
        const bounds = ancestor.getBoundingClientRect();
        if (clipping(style.overflowX || style.overflow)) {
          left = Math.max(left, bounds.left);
          right = Math.min(right, bounds.right);
        }
        if (clipping(style.overflowY || style.overflow)) {
          top = Math.max(top, bounds.top);
          bottom = Math.min(bottom, bounds.bottom);
        }
        if (right <= left || bottom <= top) break;
        ancestor = ancestor.parentElement;
      }
      if (!ancestor && right > left && bottom > top) return true;
    }
    return false;
  }

  function visibleText(text: Text, parent: Element): boolean {
    const range = document.createRange();
    range.selectNodeContents(text);
    const visible = visibleRects([...range.getClientRects()], parent);
    range.detach();
    return visible;
  }

  function visibleElement(element: Element): boolean {
    return visibleRects([...element.getClientRects()], element);
  }

  function excludedFunctionalText(element: Element): boolean {
    return Boolean(
      options.excludeAppearancePreview &&
      element.closest('[data-testid^="appearance-preview-row-"]') &&
      !element.closest('button, [role="button"], [role="textbox"]'),
    );
  }

  function paintedTextColor(style: CSSStyleDeclaration): string {
    const textFill = style.webkitTextFillColor;
    return textFill && textFill !== "currentcolor" ? textFill : style.color;
  }

  function rgba(value: string): [number, number, number, number] | null {
    const match =
      /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*(?:\.\d+)?))?\s*\)$/.exec(
        value,
      );
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? "1")];
  }

  function backgroundFor(element: Element): {
    nearestPaint: QuietFactoryTextFinding["nearestPaint"];
    effectiveBackground: string;
  } {
    const paint: Array<{ element: Element; color: [number, number, number, number] }> = [];
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const color = rgba(getComputedStyle(ancestor).backgroundColor);
      if (color && color[3] > 0) paint.push({ element: ancestor, color });
    }
    const nearest = paint[0];
    // Chromium's unpainted canvas is white. Composite all actual ancestor fills over it.
    let effective: [number, number, number] = [255, 255, 255];
    for (const { color } of paint.toReversed()) {
      effective = [
        color[0] * color[3] + effective[0] * (1 - color[3]),
        color[1] * color[3] + effective[1] * (1 - color[3]),
        color[2] * color[3] + effective[2] * (1 - color[3]),
      ];
    }
    return {
      nearestPaint: nearest
        ? {
            color: getComputedStyle(nearest.element).backgroundColor,
            tag: nearest.element.tagName.toLowerCase(),
            testId: nearest.element.getAttribute("data-testid"),
          }
        : null,
      effectiveBackground: `rgb(${effective.map((channel) => Math.round(channel)).join(", ")})`,
    };
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !node.textContent?.trim()) continue;
    audit.textNodes += 1;
    const parent = node.parentElement;
    if (!parent || parent.closest("script, style, noscript")) continue;
    if (!visibleText(node, parent)) continue;
    audit.visibleTextNodes += 1;
    if (excludedFunctionalText(parent)) {
      audit.functionalExcludedTextNodes += 1;
      continue;
    }
    const color = paintedTextColor(getComputedStyle(parent));
    if (color !== options.lemon) continue;
    audit.lemonFindings.push({
      text: "[text-node]",
      category: "text-node",
      color,
      ...backgroundFor(parent),
      tag: parent.tagName.toLowerCase(),
      testId: parent.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
    });
  }

  // Inputs and generated content paint glyphs without DOM Text nodes. Only fixed category
  // markers are retained for them: a value, placeholder or CSS attr() may be sensitive.
  const textInputTypes = new Set([
    "text",
    "search",
    "email",
    "password",
    "tel",
    "url",
    "number",
    "button",
    "submit",
    "reset",
  ]);
  const allElements = [root, ...root.querySelectorAll("*")];
  for (const element of allElements) {
    if (element.closest("script, style, noscript") || !visibleElement(element)) continue;
    const excluded = excludedFunctionalText(element);
    const record = (
      category: QuietFactoryTextFinding["category"],
      counter: keyof QuietFactoryTextColorAudit["visiblePaintedText"],
      color: string,
    ) => {
      audit.visiblePaintedText[counter] += 1;
      if (excluded) {
        audit.functionalExcludedPaintedText += 1;
        return;
      }
      if (color !== options.lemon) return;
      audit.lemonFindings.push({
        text: `[${category}]`,
        category,
        color,
        ...backgroundFor(element),
        tag: element.tagName.toLowerCase(),
        testId: element.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
      });
    };
    if (element instanceof HTMLInputElement && textInputTypes.has(element.type)) {
      if (Number.parseFloat(getComputedStyle(element).fontSize) > 0 && element.value.length > 0) {
        record("input-value", "inputValues", paintedTextColor(getComputedStyle(element)));
      } else if (
        Number.parseFloat(getComputedStyle(element).fontSize) > 0 &&
        element.placeholder.length > 0 &&
        element.matches(":placeholder-shown")
      ) {
        const placeholder = getComputedStyle(element, "::placeholder");
        if (placeholder.visibility === "visible" && Number(placeholder.opacity) > 0) {
          record("placeholder", "placeholders", paintedTextColor(placeholder));
        }
      }
    } else if (element instanceof HTMLTextAreaElement) {
      if (Number.parseFloat(getComputedStyle(element).fontSize) > 0 && element.value.length > 0) {
        record("textarea-value", "textareaValues", paintedTextColor(getComputedStyle(element)));
      } else if (
        Number.parseFloat(getComputedStyle(element).fontSize) > 0 &&
        element.placeholder.length > 0 &&
        element.matches(":placeholder-shown")
      ) {
        const placeholder = getComputedStyle(element, "::placeholder");
        if (placeholder.visibility === "visible" && Number(placeholder.opacity) > 0) {
          record("placeholder", "placeholders", paintedTextColor(placeholder));
        }
      }
    }
    for (const [pseudo, counter] of [
      ["::before", "before"],
      ["::after", "after"],
    ] as const) {
      const style = getComputedStyle(element, pseudo);
      const content = style.content;
      if (
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) <= 0 ||
        Number.parseFloat(style.fontSize) <= 0 ||
        !content ||
        content === "none" ||
        content === "normal" ||
        content === '""' ||
        content === "''" ||
        content.startsWith("url(")
      ) {
        continue;
      }
      record(pseudo === "::before" ? "before" : "after", counter, paintedTextColor(style));
    }
  }
  return audit;
}

export async function auditQuietFactoryTextColor(
  page: Page,
  options: { excludeAppearancePreview: boolean },
): Promise<QuietFactoryTextColorAudit> {
  return page.locator("body").evaluate(collectQuietFactoryTextColor, {
    lemon: QUIET_FACTORY_LEMON_TEXT_RGB,
    ...options,
  });
}
