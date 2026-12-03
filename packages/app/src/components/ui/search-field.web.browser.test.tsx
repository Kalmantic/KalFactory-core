import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { SearchField } from "./search-field";

interface MountedField {
  root: Root;
  container: HTMLDivElement;
}

const mountedFields: MountedField[] = [];
const noop = () => {};

afterEach(() => {
  for (const mounted of mountedFields.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
});

describe("SearchField on web", () => {
  it("synchronizes parent resets into the native-owned input", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedFields.push({ root, container });

    const render = (value: string) => (
      <SearchField
        value={value}
        onChangeText={noop}
        placeholder="Filter settings"
        clearAccessibilityLabel="Clear filter"
      />
    );

    act(() => root.render(render("theme")));
    const input = container.querySelector("input");
    if (!(input instanceof HTMLInputElement)) throw new Error("SearchField did not render input");
    expect(input.value).toBe("theme");

    act(() => root.render(render("")));
    expect(input.value).toBe("");
  });

  it("forwards its handle and keyboard events", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedFields.push({ root, container });
    const inputRef = createRef<EditingTextInputHandle>();
    const onKeyPress = vi.fn();

    act(() =>
      root.render(
        <SearchField
          ref={inputRef}
          value=""
          onChangeText={noop}
          onKeyPress={onKeyPress}
          placeholder="Filter settings"
          clearAccessibilityLabel="Clear filter"
        />,
      ),
    );
    const input = container.querySelector("input");
    if (!(input instanceof HTMLInputElement)) throw new Error("SearchField did not render input");

    act(() => input.focus());
    expect(inputRef.current?.isFocused()).toBe(true);

    act(() =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    expect(onKeyPress).toHaveBeenCalledTimes(1);

    act(() => inputRef.current?.blur());
    expect(inputRef.current?.isFocused()).toBe(false);
  });

  it("notifies its parent once when the clear button is pressed", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedFields.push({ root, container });
    const onChangeText = vi.fn();

    act(() =>
      root.render(
        <SearchField
          value="theme"
          onChangeText={onChangeText}
          placeholder="Filter settings"
          clearAccessibilityLabel="Clear filter"
        />,
      ),
    );
    const clear = container.querySelector('[aria-label="Clear filter"]');
    if (!(clear instanceof HTMLElement)) throw new Error("SearchField did not render clear");

    act(() => clear.click());
    expect(onChangeText).toHaveBeenCalledTimes(1);
    expect(onChangeText).toHaveBeenCalledWith("");
  });
});
