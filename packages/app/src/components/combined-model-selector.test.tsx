/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CombinedModelSelector } from "./combined-model-selector";
import { CompactModelSheet } from "@/composer/agent-controls/model-sheet";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

vi.stubGlobal("React", React);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { model?: string }) => options?.model ?? "",
  }),
}));
vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/components/model-browser", () => ({
  ModelBrowser: () => null,
  ModelProviderGlyph: () => null,
  useModelBrowser: () => ({
    header: {},
    selectedModelLabel: "Shared Model",
    triggerLabel: "Shared Model",
    prepareToOpen: () => {},
    reset: () => {},
  }),
}));

const providers: ProviderSelectorProvider[] = Object.entries({
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  pi: "Pi",
}).map(([id, label]) => ({ id, label, modelSelection: { kind: "models", rows: [] } }));
const toolbar = { glyphSize: 16, showCaret: true };
const onSelect = () => {};

describe("composer model selector", () => {
  it.each(providers)("names $label alongside a shared model and opens on one click", (provider) => {
    const onOpen = vi.fn();
    const view = render(
      <CombinedModelSelector
        providers={providers}
        selectedProvider={provider.id}
        selectedModel="shared"
        onSelect={onSelect}
        isLoading={false}
        toolbar={toolbar}
        onOpen={onOpen}
      />,
    );
    const trigger = view.getByTestId("combined-model-selector");
    expect(trigger.textContent).toContain(`${provider.label} ·`);
    expect(trigger.textContent).toContain("Shared Model");
    expect(trigger.getAttribute("aria-label")).toContain(`${provider.label}, Shared Model`);
    fireEvent.click(trigger);
    expect(onOpen).toHaveBeenCalledOnce();
    view.unmount();
  });
  it.each(providers)("names $label in the compact trigger", (provider) => {
    const view = render(
      <CompactModelSheet
        providers={providers}
        selectedProvider={provider.id}
        selectedModel="shared"
        thinkingLabel={null}
        onSelect={onSelect}
        isLoading={false}
        glyphSize={16}
        canSwitchProvider
      >
        {null}
      </CompactModelSheet>,
    );
    const trigger = view.getByTestId("combined-model-selector");
    expect(trigger.textContent).toContain(`${provider.label} ·`);
    expect(trigger.getAttribute("aria-label")).toContain(`${provider.label}, Shared Model`);
    view.unmount();
  });
});
