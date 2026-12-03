import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "@vitest/browser/context";
import { afterEach, expect, test, vi } from "vitest";
import { HostFactoryPage } from "./factory-page";

const fixture = vi.hoisted(() => {
  const pi = "pi/minimax/MiniMax-M3";
  const goose = "factory-goose/zai_coding_plan/glm-5.3";
  const providers = [
    ...Array.from({ length: 155 }, (_, index) => ({
      provider: `opencode/model-${String(index).padStart(3, "0")}`,
      independenceClass: "opencode-agent",
    })),
    { provider: goose, independenceClass: "zai-glm" },
    { provider: pi, independenceClass: "minimax" },
  ];
  const slots = [
    {
      makerProvider: null as string | null,
      checkerProvider: null as string | null,
    },
    {
      makerProvider: null as string | null,
      checkerProvider: null as string | null,
    },
  ];
  const result = () => ({
    ok: true,
    settings: {
      maxParallelInstances: 2,
      slots: slots.map((slot) => ({ ...slot })),
    },
    liveProviders: providers,
    activeFactoryCount: 0,
    occupying: [],
  });
  const invokePluginRpc = vi.fn(async (_id: string, method: string, input: unknown) => {
    if (method === "factory.settings.set") {
      const incoming = input as { slots: typeof slots };
      for (let i = 0; i < slots.length; i++) Object.assign(slots[i]!, incoming.slots[i]);
    }
    return result();
  });
  const t = (key: string, options?: { n?: number }) => {
    if (key.endsWith("slots.maker")) return "Maker";
    if (key.endsWith("slots.checker")) return "Checker";
    if (key.endsWith("slots.auto")) return "Auto";
    if (key.endsWith("slots.factory")) return `Factory ${options?.n}`;
    return key;
  };
  return { pi, goose, slots, invokePluginRpc, client: { invokePluginRpc }, t };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: fixture.t }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "test" }],
  useHostRuntimeClient: () => fixture.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/screens/settings/factory-provider-defaults", () => ({
  HostProviderDefaults: () => null,
}));
vi.mock("@/screens/settings/pi-factory-goals-section", () => ({
  PiFactoryGoalsSection: () => null,
}));
vi.mock("@/screens/settings/factory-storage-section", () => ({
  FactoryStorageSection: () => null,
}));
vi.mock("@/screens/settings/browser-home-page-section", () => ({
  BrowserHomePageSection: () => null,
}));
vi.mock("@/screens/settings/medic-section", () => ({
  MedicSection: () => null,
}));
vi.mock("@/screens/settings/pair-split-section", () => ({
  PairSplitSection: () => null,
}));
vi.mock("@/screens/settings/run-prompts-section", () => ({
  RunPromptsSection: () => null,
}));
// Animations are irrelevant to scroll geometry and can outlive the component in a browser test.
vi.mock("@/components/ui/floating", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/components/ui/floating")>();
  return {
    ...original,
    FloatingSurface: React.forwardRef<
      React.ElementRef<typeof original.FloatingSurface>,
      React.ComponentProps<typeof original.FloatingSurface>
    >(function NoAnimationSurface(props, ref) {
      const { entering: _entering, exiting: _exiting, ...rest } = props;
      return <original.FloatingSurface {...rest} ref={ref} />;
    }),
  };
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

test.each(["Maker", "Checker"])(
  "%s menu finds and saves the configured Goose model",
  async (role) => {
    vi.stubGlobal("React", React);
    fixture.slots.forEach((slot) =>
      Object.assign(slot, { makerProvider: null, checkerProvider: null }),
    );
    fixture.invokePluginRpc.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root?.render(<HostFactoryPage serverId="test" />));
    const trigger = await vi.waitFor(() => {
      const items = container!.querySelectorAll<HTMLElement>(`[aria-label="${role}"]`);
      expect(items).toHaveLength(2);
      return items[0]!;
    });
    await act(async () => trigger.click());
    await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[placeholder="modelSelector.searchAllPlaceholder"]',
      );
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);
      return input!;
    });
    await userEvent.keyboard("Goose");
    const choice = await vi.waitFor(() => {
      const items = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'));
      expect(items.map((item) => item.textContent)).toEqual([
        "Auto",
        "Goose · glm-5.3 (Z.ai Coding Plan)",
      ]);
      return items[1]!;
    });
    await act(async () => choice.click());
    await vi.waitFor(() => {
      const field = role === "Maker" ? "makerProvider" : "checkerProvider";
      expect(fixture.slots[0]![field]).toBe(fixture.goose);
      expect(trigger.textContent).toContain("Goose · glm-5.3 (Z.ai Coding Plan)");
    });
  },
);

test.each(["Maker", "Checker"])(
  "%s menu scrolls to and saves Pi after a long provider list",
  async (role) => {
    vi.stubGlobal("React", React);
    fixture.slots.forEach((slot) =>
      Object.assign(slot, { makerProvider: null, checkerProvider: null }),
    );
    fixture.invokePluginRpc.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root?.render(<HostFactoryPage serverId="test" />));

    const triggers = await vi.waitFor(() => {
      const items = Array.from(container!.querySelectorAll<HTMLElement>(`[aria-label="${role}"]`));
      expect(items).toHaveLength(2);
      return items;
    });
    await act(async () => triggers[0]!.click());

    const target = await vi.waitFor(() => {
      const item = Array.from(
        document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'),
      ).find((element) => element.textContent?.includes(fixture.pi));
      expect(item).toBeTruthy();
      return item!;
    });
    const scroll = await vi.waitFor(() => {
      let ancestor: HTMLElement | null = target.parentElement;
      while (ancestor && ancestor.scrollHeight <= ancestor.clientHeight)
        ancestor = ancestor.parentElement;
      expect(ancestor).toBeTruthy();
      expect(ancestor!.clientHeight).toBeLessThanOrEqual(420);
      return ancestor!;
    });

    scroll.scrollTop = scroll.scrollHeight;
    await vi.waitFor(() => {
      const itemRect = target.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      expect(itemRect.bottom).toBeLessThanOrEqual(scrollRect.bottom + 1);
      expect(itemRect.top).toBeGreaterThanOrEqual(scrollRect.top - 1);
    });
    scroll.scrollTop = 0;

    // End navigates through the menu's real keyboard handler and should reveal its last option.
    const active = await vi.waitFor(() => {
      const first = document.querySelector<HTMLElement>('[data-menu-item="true"]');
      expect(first).not.toBeNull();
      return first;
    });
    expect(active).toBeInstanceOf(HTMLElement);
    active!.focus();
    await act(async () =>
      active!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
    );
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(target);
      const itemRect = target.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      expect(itemRect.bottom).toBeLessThanOrEqual(scrollRect.bottom + 1);
      expect(itemRect.top).toBeGreaterThanOrEqual(scrollRect.top - 1);
    });
    await act(async () => target.click());
    await vi.waitFor(() => {
      const field = role === "Maker" ? "makerProvider" : "checkerProvider";
      expect(fixture.slots[0]![field]).toBe(fixture.pi);
      expect(triggers[0]!.textContent).toContain(fixture.pi);
    });
  },
);

test.each(["Maker", "Checker"])(
  "%s search keeps the choice unchanged until a Pi model is selected",
  async (role) => {
    vi.stubGlobal("React", React);
    fixture.slots.forEach((slot) =>
      Object.assign(slot, { makerProvider: null, checkerProvider: null }),
    );
    fixture.invokePluginRpc.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root?.render(<HostFactoryPage serverId="test" />));
    const trigger = await vi.waitFor(() => {
      const items = container!.querySelectorAll<HTMLElement>(`[aria-label="${role}"]`);
      expect(items).toHaveLength(2);
      return items[0]!;
    });
    await act(async () => trigger.click());
    const search = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[placeholder="modelSelector.searchAllPlaceholder"]',
      );
      expect(input).not.toBeNull();
      expect(input?.closest('[data-menu-initial-focus="true"]')).not.toBeNull();
      expect(document.activeElement).toBe(input);
      return input!;
    });

    await userEvent.keyboard("Pi");
    await vi.waitFor(() => {
      expect(search.value).toBe("Pi");
      expect(document.activeElement).toBe(search);
      const items = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'));
      expect(items.map((item) => item.textContent)).toEqual(["Auto", fixture.pi]);
    });
    expect(
      fixture.invokePluginRpc.mock.calls.filter((call) => call[1] === "factory.settings.set"),
    ).toHaveLength(0);

    // IME candidate navigation and cancellation belong to the input method, not the menu.
    await act(async () =>
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, isComposing: true }),
      ),
    );
    await act(async () =>
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
      ),
    );
    expect(document.activeElement).toBe(search);
    expect(document.contains(search)).toBe(true);

    // Home and End must edit the query, not jump to a menu item.
    await userEvent.keyboard("{Home}");
    expect(search.selectionStart).toBe(0);
    expect(document.activeElement).toBe(search);
    await userEvent.keyboard("{End}");
    expect(search.selectionStart).toBe(2);
    expect(document.activeElement).toBe(search);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    const target = await vi.waitFor(() => {
      const item = Array.from(
        document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'),
      ).find((entry) => entry.textContent === fixture.pi);
      expect(document.activeElement).toBe(item);
      return item!;
    });
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      const field = role === "Maker" ? "makerProvider" : "checkerProvider";
      expect(fixture.slots[0]![field]).toBe(fixture.pi);
      expect(trigger.textContent).toContain(fixture.pi);
    });

    await act(async () => trigger.click());
    await vi.waitFor(() => {
      const reopened = document.querySelector<HTMLInputElement>(
        'input[placeholder="modelSelector.searchAllPlaceholder"]',
      );
      expect(reopened?.value).toBe("");
      expect(document.querySelectorAll('[data-menu-item="true"]').length).toBeGreaterThan(150);
    });
    expect(target).not.toBeNull();
  },
);
