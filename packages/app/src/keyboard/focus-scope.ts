import type { KeyboardFocusScope } from "@/keyboard/actions";

const INTERACTIVE_SPACE_TARGETS = [
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "a[href]",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="treeitem"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
].join(", ");

interface BareSpaceEvent {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  composedPath(): EventTarget[];
}

function isElement(value: unknown): value is Element {
  return typeof Element !== "undefined" && value instanceof Element;
}

function isInteractiveSpaceTarget(element: Element): boolean {
  if (element.closest(INTERACTIVE_SPACE_TARGETS)) return true;
  return "isContentEditable" in element && element.isContentEditable === true;
}

export function shouldYieldBareSpaceToInteractiveTarget(event: BareSpaceEvent): boolean {
  const isSpace = event.key === " " || event.key === "Spacebar";
  const isModified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (!isSpace || isModified) return false;

  const pathElements = event.composedPath().filter(isElement);
  if (pathElements.some(isInteractiveSpaceTarget)) return true;
  if (isElement(event.target)) return isInteractiveSpaceTarget(event.target);
  if (pathElements.length > 0) return false;
  return (
    typeof document !== "undefined" &&
    isElement(document.activeElement) &&
    isInteractiveSpaceTarget(document.activeElement)
  );
}

function getFocusCandidateElements(target: EventTarget | null): Element[] {
  const candidates: Element[] = [];
  const pushUnique = (element: Element | null) => {
    if (!element || candidates.includes(element)) {
      return;
    }
    candidates.push(element);
  };

  if (isElement(target)) {
    pushUnique(target);
  }

  if (typeof Node !== "undefined" && target instanceof Node) {
    pushUnique(isElement(target.parentElement) ? target.parentElement : null);
  }

  if (typeof document !== "undefined" && isElement(document.activeElement)) {
    pushUnique(document.activeElement);
  }

  return candidates;
}

export function resolveKeyboardFocusScope(input: {
  target: EventTarget | null;
  commandCenterOpen: boolean;
}): KeyboardFocusScope {
  const { target, commandCenterOpen } = input;
  const candidates = getFocusCandidateElements(target);
  if (candidates.length === 0) {
    return commandCenterOpen ? "command-center" : "other";
  }

  if (
    candidates.some((element) =>
      Boolean(element.closest("[data-testid='terminal-surface']") || element.closest(".xterm")),
    )
  ) {
    return "terminal";
  }

  if (
    commandCenterOpen &&
    candidates.some((element) =>
      Boolean(
        element.closest("[data-testid='command-center-panel']") ||
        element.closest("[data-testid='command-center-input']"),
      ),
    )
  ) {
    return "command-center";
  }

  if (
    candidates.some((element) => Boolean(element.closest("[data-testid='message-input-root']")))
  ) {
    return "message-input";
  }

  if (
    candidates.some((element) => {
      const editable = element as HTMLElement;
      if (editable.isContentEditable) {
        return true;
      }
      const tag = element.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select";
    })
  ) {
    return commandCenterOpen ? "command-center" : "editable";
  }

  return commandCenterOpen ? "command-center" : "other";
}
