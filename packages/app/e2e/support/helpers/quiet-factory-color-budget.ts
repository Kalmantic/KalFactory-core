import type { Page } from "@playwright/test";

export const QUIET_FACTORY_LEMON_RGB = "rgb(245, 197, 24)";
export const QUIET_FACTORY_TANGERINE_RGB = "rgb(255, 90, 31)";

export interface QuietFactoryFilledRegion {
  readonly fill: string;
  readonly label: string;
  readonly tag: string;
  readonly testId: string | null;
  readonly role: string | null;
  readonly disabled: boolean;
  readonly text: string;
}

export interface QuietFactoryColorBudgetAudit {
  readonly lemon: readonly QuietFactoryFilledRegion[];
  readonly tangerine: readonly QuietFactoryFilledRegion[];
}

interface QuietFactoryTargetColors {
  readonly lemon: string;
  readonly tangerine: string;
}

export function collectQuietFactoryFilledRegions(
  elements: readonly Element[],
  colors: QuietFactoryTargetColors,
): QuietFactoryFilledRegion[] {
  const targetColors = new Set([colors.lemon, colors.tangerine]);

  function isClippingOverflow(value: string): boolean {
    return value === "hidden" || value === "clip" || value === "scroll" || value === "auto";
  }

  function isHiddenByStyle(style: CSSStyleDeclaration): boolean {
    const opacity = Number.parseFloat(style.opacity);
    return (
      style.display === "none" ||
      style.visibility === "hidden" ||
      (Number.isFinite(opacity) && opacity <= 0)
    );
  }

  function isVisible(element: HTMLElement, style: CSSStyleDeclaration): boolean {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || isHiddenByStyle(style)) return false;

    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    let left = Math.max(rect.left, 0);
    let right = Math.min(rect.right, viewportWidth);
    let top = Math.max(rect.top, 0);
    let bottom = Math.min(rect.bottom, viewportHeight);
    if (right <= left || bottom <= top) return false;

    let ancestor = element.parentElement;
    while (ancestor) {
      const ancestorStyle = getComputedStyle(ancestor);
      if (isHiddenByStyle(ancestorStyle)) return false;
      const ancestorRect = ancestor.getBoundingClientRect();
      if (isClippingOverflow(ancestorStyle.overflowX || ancestorStyle.overflow)) {
        left = Math.max(left, ancestorRect.left);
        right = Math.min(right, ancestorRect.right);
      }
      if (isClippingOverflow(ancestorStyle.overflowY || ancestorStyle.overflow)) {
        top = Math.max(top, ancestorRect.top);
        bottom = Math.min(bottom, ancestorRect.bottom);
      }
      if (right <= left || bottom <= top) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  }

  function hasSameFilledAncestor(
    element: HTMLElement,
    fill: string,
    stopBefore: HTMLElement | null,
  ): boolean {
    let ancestor = element.parentElement;
    while (ancestor && ancestor !== document.body && ancestor !== stopBefore) {
      const style = getComputedStyle(ancestor);
      if (isVisible(ancestor, style) && style.backgroundColor === fill) return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  function labelFor(element: HTMLElement): string {
    return (
      element.getAttribute("aria-label")?.trim() ||
      element.innerText.trim() ||
      element.getAttribute("data-testid") ||
      element.tagName.toLowerCase()
    );
  }

  function textColorFor(element: HTMLElement): string {
    const textLeaf = [...element.querySelectorAll<HTMLElement>("*")]
      .toReversed()
      .find((candidate) => {
        const style = getComputedStyle(candidate);
        return (
          candidate.children.length === 0 &&
          Boolean(candidate.textContent?.trim()) &&
          isVisible(candidate, style)
        );
      });
    return getComputedStyle(textLeaf ?? element).color;
  }

  function isProviderMarkDescendant(element: HTMLElement): boolean {
    const mark = element.closest<HTMLElement>('[data-testid^="factory-provider-mark-"]');
    return mark !== null && mark !== element;
  }

  return elements.flatMap((node) => {
    if (!(node instanceof HTMLElement)) return [];
    const style = getComputedStyle(node);
    const fill = style.backgroundColor;
    if (!isVisible(node, style) || !targetColors.has(fill)) return [];
    const boundary = node.closest('[data-functional-color-boundary="true"]');
    const hostOwner = node.closest<HTMLElement>('[data-functional-color-owner="host-chrome"]');
    if (boundary && (!hostOwner || !boundary.contains(hostOwner))) return [];
    if (isProviderMarkDescendant(node)) return [];
    if (hasSameFilledAncestor(node, fill, boundary ? (hostOwner?.parentElement ?? null) : null))
      return [];
    return [
      {
        fill,
        label: labelFor(node),
        tag: node.tagName.toLowerCase(),
        testId: node.getAttribute("data-testid"),
        role: node.getAttribute("role"),
        disabled: node.matches(":disabled") || node.getAttribute("aria-disabled") === "true",
        text: textColorFor(node),
      },
    ];
  });
}

/**
 * Audit visibly painted filled regions rather than only actions. Offscreen or overflow-clipped
 * elements do not spend the current screen's budget. A child with the same filled ancestor is part
 * of that ancestor's region and is counted once. Functional content is exempt, but a host-owned
 * overlay inside it still spends the budget. Provider-mark descendants are icon ink, not surfaces;
 * the mark root itself remains eligible. Disabled and loading controls stay in scope.
 */
export async function auditQuietFactoryColorBudget(
  page: Page,
): Promise<QuietFactoryColorBudgetAudit> {
  const regions = await page.locator("body *").evaluateAll(collectQuietFactoryFilledRegions, {
    lemon: QUIET_FACTORY_LEMON_RGB,
    tangerine: QUIET_FACTORY_TANGERINE_RGB,
  });

  return {
    lemon: regions.filter((region) => region.fill === QUIET_FACTORY_LEMON_RGB),
    tangerine: regions.filter((region) => region.fill === QUIET_FACTORY_TANGERINE_RGB),
  };
}
