import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "@vitest/browser/context";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { ReducedMotionConfig, ReduceMotion } from "react-native-reanimated";
import { afterEach, expect, test, vi } from "vitest";
import { en } from "@/i18n/resources/en";
import { HostProviderDefaults } from "./factory-provider-defaults";

const fixture = vi.hoisted(() => ({
  saved: { hosts: {} } as { hosts: Record<string, unknown> },
  saves: 0,
}));

vi.mock("@/provider-selection/host-provider-preference-storage", () => ({
  loadHostProviderPreferences: async () => structuredClone(fixture.saved),
  saveHostProviderPreferences: async (store: typeof fixture.saved) => {
    fixture.saved = structuredClone(store);
    fixture.saves++;
  },
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

test("provider defaults search, select, persist and reopen Pi among a long catalog", async () => {
  vi.stubGlobal("React", React);
  fixture.saved = { hosts: {} };
  fixture.saves = 0;
  const pi = "pi/minimax/MiniMax-M3";
  const providers = [
    ...Array.from({ length: 155 }, (_, index) => ({
      provider: `opencode/model-${String(index).padStart(3, "0")}`,
    })),
    { provider: pi },
  ];
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const render = async () =>
    act(async () =>
      root!.render(
        <I18nextProvider i18n={i18n}>
          <ReducedMotionConfig mode={ReduceMotion.Always} />
          <HostProviderDefaults serverId="test-host" providers={providers} />
        </I18nextProvider>,
      ),
    );
  await render();
  const trigger = await vi.waitFor(() => {
    const element = container!.querySelector<HTMLElement>('[aria-label="Agent launch"]');
    expect(element).not.toBeNull();
    return element!;
  });
  await act(async () => trigger.click());
  const search = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>("input");
    expect(element).not.toBeNull();
    expect(document.activeElement).toBe(element);
    return element!;
  });
  await userEvent.keyboard("does-not-match");
  await vi.waitFor(() => {
    const items = Array.from(document.querySelectorAll('[data-menu-item="true"]'));
    expect(items.map((item) => item.textContent)).toEqual(["Auto"]);
  });
  expect(search.isConnected).toBe(true);
  expect(document.querySelector("input")).toBe(search);
  expect(document.activeElement).toBe(search);
  expect(fixture.saves).toBe(0);
  search.select();
  await userEvent.keyboard("P");
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-menu-item="true"]').length).toBeGreaterThan(150);
  });
  // The shared menu's keyboard-dismiss retry fires at 150ms. Search must retain focus past it.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(document.activeElement).toBe(search);
  await userEvent.keyboard("i");
  await vi.waitFor(() => {
    expect(search.value).toBe("Pi");
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'));
    expect(items.map((item) => item.textContent)).toEqual(["Auto", pi]);
  });
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.querySelector("input")).toBeNull());
  await act(async () => trigger.click());
  await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>("input");
    expect(input?.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(document.querySelectorAll('[data-menu-item="true"]').length).toBeGreaterThan(150);
  });
  await userEvent.keyboard("Pi");
  await vi.waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item="true"]'));
    expect(items.map((item) => item.textContent)).toEqual(["Auto", pi]);
  });
  const choice = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item="true"]')).find(
    (item) => item.textContent === pi,
  );
  await act(async () => choice!.click());
  await vi.waitFor(() => {
    expect(trigger.textContent).toContain(pi);
    expect(fixture.saved).toEqual({
      hosts: { "test-host": { agent: { providerId: pi, useAsDefault: true } } },
    });
  });
  await act(async () => root?.unmount());
  root = createRoot(container);
  await render();
  const reloaded = await vi.waitFor(() => {
    const element = container!.querySelector<HTMLElement>('[aria-label="Agent launch"]');
    expect(element?.textContent).toContain(pi);
    return element!;
  });
  await act(async () => reloaded.click());
  await vi.waitFor(() => {
    expect(document.querySelector<HTMLInputElement>("input")?.value).toBe("");
    expect(document.querySelectorAll('[data-menu-item="true"]').length).toBeGreaterThan(150);
  });
});
