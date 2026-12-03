import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveKeyboardFocusScope, shouldYieldBareSpaceToInteractiveTarget } from "./focus-scope";

class FakeNode extends EventTarget {
  parentElement: FakeElement | null = null;
}

class FakeElement extends FakeNode {
  tagName: string;
  isContentEditable = false;
  private selectors: Set<string>;

  constructor(input?: { tagName?: string; selectors?: string[]; isContentEditable?: boolean }) {
    super();
    this.tagName = (input?.tagName ?? "div").toUpperCase();
    this.selectors = new Set(input?.selectors ?? []);
    if (input?.isContentEditable) {
      this.isContentEditable = true;
    }
  }

  closest(selector: string): FakeElement | null {
    if (selector.split(",").some((part) => this.selectors.has(part.trim()))) {
      return this;
    }
    return this.parentElement?.closest(selector) ?? null;
  }
}

describe("resolveKeyboardFocusScope", () => {
  const globalRef = globalThis as {
    Element?: unknown;
    Node?: unknown;
    document?: { activeElement?: unknown };
  };
  const originalElement = globalRef.Element;
  const originalNode = globalRef.Node;
  const originalDocument = globalRef.document;

  beforeEach(() => {
    globalRef.Element = FakeElement;
    globalRef.Node = FakeNode;
    globalRef.document = { activeElement: null };
  });

  afterEach(() => {
    globalRef.Element = originalElement;
    globalRef.Node = originalNode;
    globalRef.document = originalDocument;
  });

  it("resolves terminal scope from the direct keyboard event target", () => {
    const target = new FakeElement({ selectors: [".xterm"] });
    const scope = resolveKeyboardFocusScope({
      target: target as unknown as EventTarget,
      commandCenterOpen: false,
    });
    expect(scope).toBe("terminal");
  });

  it("falls back to activeElement when target is not an Element", () => {
    const activeElement = new FakeElement({ selectors: [".xterm"] });
    globalRef.document = { activeElement };
    const scope = resolveKeyboardFocusScope({
      target: null,
      commandCenterOpen: false,
    });
    expect(scope).toBe("terminal");
  });

  it("detects editable scope from activeElement fallback", () => {
    const activeElement = new FakeElement({ tagName: "input" });
    globalRef.document = { activeElement };
    const scope = resolveKeyboardFocusScope({
      target: null,
      commandCenterOpen: false,
    });
    expect(scope).toBe("editable");
  });
});

describe("bare Space ownership", () => {
  const globalRef = globalThis as {
    Element?: unknown;
    Node?: unknown;
    document?: { activeElement?: unknown };
  };
  const originalElement = globalRef.Element;
  const originalNode = globalRef.Node;
  const originalDocument = globalRef.document;

  beforeEach(() => {
    globalRef.Element = FakeElement;
    globalRef.Node = FakeNode;
    globalRef.document = { activeElement: null };
  });

  afterEach(() => {
    globalRef.Element = originalElement;
    globalRef.Node = originalNode;
    globalRef.document = originalDocument;
  });

  function spaceEvent(input: {
    target: FakeElement | FakeNode | null;
    path?: Array<FakeElement | FakeNode>;
    key?: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
  }) {
    return {
      key: input.key ?? " ",
      shiftKey: input.shiftKey ?? false,
      altKey: input.altKey ?? false,
      ctrlKey: input.ctrlKey ?? false,
      metaKey: input.metaKey ?? false,
      target: input.target,
      composedPath: () => (input.path ?? [input.target]).filter((node) => node !== null),
    };
  }

  it.each([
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
  ])("yields Space on an interactive %s or its child", (selector) => {
    const parent = new FakeElement({ selectors: [selector] });
    const child = new FakeElement();
    child.parentElement = parent;
    expect(shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: child }))).toBe(true);
  });

  it("uses the composed path for interactive controls across a shadow boundary", () => {
    const child = new FakeElement();
    const shadowHost = new FakeElement({ selectors: ['[role="button"]'] });
    expect(
      shouldYieldBareSpaceToInteractiveTarget(
        spaceEvent({ target: child, path: [child, shadowHost] }),
      ),
    ).toBe(true);
  });

  it("yields Space on contenteditable text, including a descendant", () => {
    const editable = new FakeElement({ isContentEditable: true });
    expect(shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: editable }))).toBe(true);
    const child = new FakeElement();
    child.parentElement = editable;
    expect(
      shouldYieldBareSpaceToInteractiveTarget(
        spaceEvent({ target: child, path: [child, editable] }),
      ),
    ).toBe(true);
  });

  it("uses the active element only when the event target is not an Element", () => {
    const activeButton = new FakeElement({ selectors: ["button"] });
    globalRef.document = { activeElement: activeButton };
    expect(shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: null }))).toBe(true);
    expect(shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: new FakeElement() }))).toBe(
      false,
    );
  });

  it("keeps bare Space available on body and generic tabindex containers", () => {
    expect(
      shouldYieldBareSpaceToInteractiveTarget(
        spaceEvent({ target: new FakeElement({ tagName: "body" }) }),
      ),
    ).toBe(false);
    expect(
      shouldYieldBareSpaceToInteractiveTarget(
        spaceEvent({ target: new FakeElement({ selectors: ["[tabindex]"] }) }),
      ),
    ).toBe(false);
  });

  it("does not change modifier chords or other keys", () => {
    const button = new FakeElement({ selectors: ["button"] });
    for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"] as const) {
      expect(
        shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: button, [modifier]: true })),
      ).toBe(false);
    }
    expect(
      shouldYieldBareSpaceToInteractiveTarget(spaceEvent({ target: button, key: "Enter" })),
    ).toBe(false);
  });
});
