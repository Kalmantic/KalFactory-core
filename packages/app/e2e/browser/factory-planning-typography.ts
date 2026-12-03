export interface FactoryPlanningTypographyMarker {
  elementTag: string;
  testId: string | null;
  role: string | null;
  markdownTag: string | null;
  relationship: "self" | "ancestor" | "descendant";
}

export interface FactoryPlanningTypographySample {
  kind: "text" | "form" | "control";
  label: string;
  fontFamily: string;
  fontSize: string;
  marker: FactoryPlanningTypographyMarker | null;
}

export interface FactoryPlanningInvalidTypographySample extends FactoryPlanningTypographySample {
  marker: FactoryPlanningTypographyMarker;
  markerIssue: string;
}

export interface FactoryPlanningTypographyAudit {
  uiTypography: FactoryPlanningTypographySample[];
  machineTypography: FactoryPlanningTypographySample[];
  invalidTypographyMarkers: FactoryPlanningInvalidTypographySample[];
}

export function auditFactoryPlanningTypography(root: Element): FactoryPlanningTypographyAudit {
  const uiTypography: FactoryPlanningTypographySample[] = [];
  const machineTypography: FactoryPlanningTypographySample[] = [];
  const invalidTypographyMarkers: FactoryPlanningInvalidTypographySample[] = [];
  const broadMarkerTestIds = new Set([
    "factory-planning",
    "agent-chat-scroll",
    "assistant-message",
    "user-message",
    "speak-message",
    "message-root",
    "message-input-root",
    "factory-floor-composer",
    "composer-root",
  ]);

  function visible(element: HTMLElement): boolean {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return (
      bounds.width > 0 &&
      bounds.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  }

  function markerIssue(marker: HTMLElement): string | null {
    const testId = marker.getAttribute("data-testid");
    if (
      testId &&
      (broadMarkerTestIds.has(testId) ||
        testId.endsWith("-composer") ||
        testId.endsWith("-message-root"))
    ) {
      return `broad marker ${testId}`;
    }
    if (marker.matches('button, input, textarea, [role="button"]')) {
      return "interactive marker";
    }
    if (marker.querySelector('button, input, textarea, [role="button"]')) {
      return "marker contains interactive descendants";
    }
    const markdownTag = marker.getAttribute("data-openkals-markdown-tag");
    if (markdownTag !== null && markdownTag !== "code" && markdownTag !== "pre") {
      return `invalid markdown marker ${markdownTag}`;
    }
    if (markdownTag === "code" || markdownTag === "pre") return null;
    if (marker.closest('[data-testid="tool-call-badge"]')) {
      return null;
    }
    return "unrecognized untagged marker owner";
  }

  function typographyKind(
    isForm: boolean,
    isControl: boolean,
  ): FactoryPlanningTypographySample["kind"] {
    if (isForm) return "form";
    if (isControl) return "control";
    return "text";
  }

  function typographyLabel(element: HTMLElement, isForm: boolean, directText: string): string {
    const placeholder = isForm ? element.getAttribute("placeholder")?.trim() : null;
    return (
      (isForm ? element.getAttribute("aria-label")?.trim() : null) ||
      placeholder ||
      directText ||
      element.innerText.replace(/\s+/g, " ").trim()
    );
  }

  function markerDetails(
    marker: HTMLElement,
    sampleElement: HTMLElement,
  ): FactoryPlanningTypographyMarker {
    let relationship: FactoryPlanningTypographyMarker["relationship"] = "ancestor";
    if (marker === sampleElement) relationship = "self";
    else if (sampleElement.contains(marker)) relationship = "descendant";
    return {
      elementTag: marker.tagName.toLowerCase(),
      testId: marker.getAttribute("data-testid"),
      role: marker.getAttribute("role"),
      markdownTag: marker.getAttribute("data-openkals-markdown-tag"),
      relationship,
    };
  }

  function uiMarkers(element: HTMLElement): HTMLElement[] {
    const markers = new Set<HTMLElement>();
    const ancestor = element.closest<HTMLElement>("[data-pmono]");
    if (ancestor) markers.add(ancestor);
    for (const marker of element.querySelectorAll<HTMLElement>("[data-pmono]")) {
      markers.add(marker);
    }
    return [...markers];
  }

  function sampleFor(element: Element): {
    sample: FactoryPlanningTypographySample;
    machine: boolean;
    invalidMarkers: FactoryPlanningInvalidTypographySample[];
  } | null {
    if (!(element instanceof HTMLElement) || !visible(element)) return null;
    const isForm = element.matches("input, textarea");
    const directText = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const isControl = Boolean(directText && element.closest('button, [role="button"]'));
    if (!isForm && !isControl && !directText) return null;
    const isUiElement = isForm || isControl;
    const styledComputed = getComputedStyle(element);
    const label = typographyLabel(element, isForm, directText);
    if (!label) return null;
    const markerElement = isUiElement ? null : element.closest<HTMLElement>("[data-pmono]");
    const marker: FactoryPlanningTypographyMarker | null = markerElement
      ? markerDetails(markerElement, element)
      : null;
    const sample: FactoryPlanningTypographySample = {
      kind: typographyKind(isForm, isControl),
      label: label.slice(0, 160),
      fontFamily: styledComputed.fontFamily,
      fontSize: styledComputed.fontSize,
      marker,
    };
    const invalidMarkers: FactoryPlanningInvalidTypographySample[] = [];
    if (isUiElement) {
      for (const invalidMarker of uiMarkers(element)) {
        invalidMarkers.push({
          kind: sample.kind,
          label: sample.label,
          fontFamily: sample.fontFamily,
          fontSize: sample.fontSize,
          marker: markerDetails(invalidMarker, element),
          markerIssue: markerIssue(invalidMarker) ?? "marker scopes an interactive UI sample",
        });
      }
    } else if (markerElement) {
      const issue = markerIssue(markerElement);
      if (issue) {
        invalidMarkers.push({
          kind: sample.kind,
          label: sample.label,
          fontFamily: sample.fontFamily,
          fontSize: sample.fontSize,
          marker: markerDetails(markerElement, element),
          markerIssue: issue,
        });
      }
    }
    return {
      sample,
      machine: Boolean(markerElement && invalidMarkers.length === 0),
      invalidMarkers,
    };
  }

  for (const element of [root, ...root.querySelectorAll("*")]) {
    const classified = sampleFor(element);
    if (!classified) continue;
    const { sample } = classified;
    if (!classified.machine && !sample.marker) uiTypography.push(sample);
    if (classified.machine) machineTypography.push(sample);
    invalidTypographyMarkers.push(...classified.invalidMarkers);
  }

  return { uiTypography, machineTypography, invalidTypographyMarkers };
}

export function factoryPlanningUiScaleFailures(
  base: readonly FactoryPlanningTypographySample[],
  high: readonly FactoryPlanningTypographySample[],
): string[] {
  const failures: string[] = [];
  const requiredKinds = ["text", "control"] as const;
  for (const kind of requiredKinds) {
    if (!base.some((sample) => sample.kind === kind)) {
      failures.push(`Missing baseline ${kind} UI typography sample`);
    }
  }

  const highByKindAndLabel = new Map<string, number[]>();
  for (const sample of high) {
    const size = Number.parseFloat(sample.fontSize);
    if (!Number.isFinite(size)) continue;
    const key = `${sample.kind}\0${sample.label}`;
    const sizes = highByKindAndLabel.get(key) ?? [];
    sizes.push(size);
    highByKindAndLabel.set(key, sizes);
  }

  const scale = 1.5;
  const tolerance = 0.05;
  for (const sample of base) {
    const baseSize = Number.parseFloat(sample.fontSize);
    const key = `${sample.kind}\0${sample.label}`;
    const highSizes = highByKindAndLabel.get(key) ?? [];
    if (!Number.isFinite(baseSize)) {
      failures.push(`Invalid baseline ${sample.kind} UI typography size: ${sample.label}`);
      continue;
    }
    const expected = baseSize * scale;
    const matchIndex = highSizes.findIndex((size) => Math.abs(size - expected) <= tolerance);
    if (matchIndex < 0) {
      const prefix = highSizes.length === 0 ? "Missing scaled" : "Incorrect scale for";
      failures.push(`${prefix} ${sample.kind} UI typography sample: ${sample.label}`);
      continue;
    }
    highSizes.splice(matchIndex, 1);
  }
  return failures;
}

export function factoryPlanningTypographyFailures(audit: FactoryPlanningTypographyAudit): string[] {
  const failures: string[] = [];
  for (const sample of audit.uiTypography) {
    if (!sample.fontFamily.includes("Instrument Sans")) {
      failures.push(`UI typography ${sample.label} uses ${sample.fontFamily}`);
    }
  }
  for (const sample of audit.machineTypography) {
    if (!sample.fontFamily.includes("IBM Plex Mono")) {
      failures.push(`Machine typography ${sample.label} uses ${sample.fontFamily}`);
    }
  }
  for (const sample of audit.invalidTypographyMarkers) {
    failures.push(`Invalid typography marker for ${sample.label}: ${sample.markerIssue}`);
  }
  return failures;
}
