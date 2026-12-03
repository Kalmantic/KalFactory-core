/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import React, { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ dropDisabled: [] as boolean[] }));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (styles: unknown) => styles },
}));

vi.mock("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) => ({ value }),
}));

vi.mock("@/constants/platform", () => ({ isWeb: true }));

vi.mock("./use-drop-listeners", () => ({
  useDropListeners: ({ disabled }: { disabled: boolean }) => {
    fixture.dropDisabled.push(disabled);
    return { current: null };
  },
}));

vi.mock("./file-drop-backdrop", () => ({ FileDropBackdrop: () => null }));

vi.stubGlobal("React", React);

import { FileDropZone } from "./file-drop-zone";

describe("FileDropZone hidden state", () => {
  afterEach(() => {
    cleanup();
    fixture.dropDisabled = [];
    vi.unstubAllGlobals();
  });

  it("keeps children mounted while hiding the area from layout/accessibility and disabling drops", () => {
    const mounted = vi.fn();
    const unmounted = vi.fn();
    function Child() {
      useEffect(() => {
        mounted();
        return () => unmounted();
      }, []);
      return (
        <button type="button" data-testid="draft-child">
          Draft preserved
        </button>
      );
    }

    const view = render(
      <FileDropZone>
        <Child />
      </FileDropZone>,
    );
    const child = view.getByTestId("draft-child");
    const zone = child.parentElement;
    expect(zone?.style.display).not.toBe("none");
    expect(fixture.dropDisabled.at(-1)).toBe(false);

    view.rerender(
      <FileDropZone hidden>
        <Child />
      </FileDropZone>,
    );
    expect(view.getByTestId("draft-child")).toBe(child);
    expect(zone?.style.display).toBe("none");
    expect(view.queryByRole("button", { name: "Draft preserved" })).toBeNull();
    expect(fixture.dropDisabled.at(-1)).toBe(true);

    view.rerender(
      <FileDropZone>
        <Child />
      </FileDropZone>,
    );
    expect(view.getByTestId("draft-child")).toBe(child);
    expect(zone?.style.display).not.toBe("none");
    expect(fixture.dropDisabled.at(-1)).toBe(false);
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(unmounted).toHaveBeenCalledTimes(0);
  });
});
