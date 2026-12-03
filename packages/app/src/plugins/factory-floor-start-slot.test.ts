import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindFactoryFloorStartComposer,
  getFactoryFloorStartComposer,
  subscribeFactoryFloorStartComposer,
} from "./factory-floor-start-slot";

afterEach(() => {
  bindFactoryFloorStartComposer(null);
});

describe("bindFactoryFloorStartComposer", () => {
  it("hands the start field to the host composer", () => {
    const onChangeText = vi.fn();
    const onSubmit = vi.fn();
    bindFactoryFloorStartComposer({
      value: "Build a todo",
      disabled: false,
      onChangeText,
      onSubmit,
    });
    expect(getFactoryFloorStartComposer()).toEqual({
      value: "Build a todo",
      disabled: false,
      onChangeText,
      onSubmit,
    });
    bindFactoryFloorStartComposer(null);
    expect(getFactoryFloorStartComposer()).toBeNull();
  });

  it("notifies the host when the plugin start field changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFactoryFloorStartComposer(listener);
    bindFactoryFloorStartComposer({
      value: "Build a todo",
      disabled: false,
      onChangeText: vi.fn(),
      onSubmit: vi.fn(),
    });
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    bindFactoryFloorStartComposer(null);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("updates start text without clearing the bound field", () => {
    const seen: Array<string | null> = [];
    const unsubscribe = subscribeFactoryFloorStartComposer(() => {
      seen.push(getFactoryFloorStartComposer()?.value ?? null);
    });
    const onChangeText = vi.fn();
    const onSubmit = vi.fn();
    bindFactoryFloorStartComposer({
      value: "Build",
      disabled: false,
      onChangeText,
      onSubmit,
    });
    bindFactoryFloorStartComposer({
      value: "Build a todo",
      disabled: false,
      onChangeText,
      onSubmit,
    });
    expect(seen).toEqual(["Build", "Build a todo"]);
    unsubscribe();
  });

  it("retains an explicit non-loading disabled field for blocked plugin states", () => {
    const onChangeText = vi.fn();
    const onSubmit = vi.fn();
    bindFactoryFloorStartComposer({
      value: "Recovery requires diagnostics",
      disabled: true,
      isSubmitLoading: false,
      onChangeText,
      onSubmit,
    });

    expect(getFactoryFloorStartComposer()).toEqual({
      value: "Recovery requires diagnostics",
      disabled: true,
      isSubmitLoading: false,
      onChangeText,
      onSubmit,
    });
  });
});
