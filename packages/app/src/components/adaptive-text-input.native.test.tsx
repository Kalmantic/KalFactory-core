// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdaptiveTextInput } from "./adaptive-text-input";

const sheet = vi.hoisted(() => ({ inside: false, unsafeCalls: [] as boolean[] }));

vi.mock("@/constants/platform", () => ({ isNative: true }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@gorhom/bottom-sheet", async () => {
  return {
    useBottomSheetInternal: (unsafe: boolean) => {
      sheet.unsafeCalls.push(unsafe);
      if (!unsafe && !sheet.inside) throw new Error("Bottom-sheet context is absent");
      return sheet.inside ? {} : null;
    },
  };
});
vi.mock("@/components/ui/text-input", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    EditingTextInput: ReactModule.forwardRef<
      HTMLInputElement,
      { initialValue?: string; variant?: "default" | "bottom-sheet" }
    >(({ initialValue, variant }, ref) =>
      ReactModule.createElement("input", {
        "data-input-kind": variant,
        defaultValue: initialValue,
        ref,
      }),
    ),
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sheet.inside = false;
  sheet.unsafeCalls.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderInput() {
  act(() => root.render(<AdaptiveTextInput initialValue="/plugins/example" />));
  return container.querySelector("input");
}

describe("AdaptiveTextInput native sheet ownership", () => {
  it("uses the plain editing input outside a sheet, even on a compact screen", () => {
    const input = renderInput();

    expect(input).not.toBeNull();
    expect(input?.getAttribute("data-input-kind")).toBe("default");
    expect(input?.value).toBe("/plugins/example");
    expect(sheet.unsafeCalls).toEqual([true]);
  });

  it("uses the bottom-sheet editing input when sheet context exists", () => {
    sheet.inside = true;
    const input = renderInput();

    expect(input?.getAttribute("data-input-kind")).toBe("bottom-sheet");
    expect(input?.value).toBe("/plugins/example");
    expect(sheet.unsafeCalls).toEqual([true]);
  });
});
