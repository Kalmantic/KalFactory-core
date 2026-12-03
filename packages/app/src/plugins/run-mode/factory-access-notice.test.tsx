/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FactoryAccessNotice } from "./factory-access-notice";

const mock = vi.hoisted(() => {
  const invoke = vi.fn();
  return { invoke, client: { invokePluginRpc: invoke } };
});
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => mock.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("./use-run-mode-chat", () => ({ useHostHasFactory: () => true }));

function settings(maxParallelInstances = 2) {
  return {
    ok: true,
    settings: { maxParallelInstances, slots: [{ model: "original-pin" }], accessNoticeSeen: false },
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  mock.invoke.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  { id: "keep", access: "full" },
  { id: "scope", access: "scoped" },
])(
  "$access access waits for confirmation and leaves current station pins alone",
  async ({ id, access }) => {
    let complete!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      complete = resolve;
    });
    mock.invoke
      .mockResolvedValueOnce(settings())
      .mockResolvedValueOnce(settings(3))
      .mockReturnValueOnce(pending);
    const view = render(<FactoryAccessNotice serverId="host-a" />);
    fireEvent.click(await view.findByTestId(`factory-access-notice-${id}`));
    await waitFor(() =>
      expect(mock.invoke).toHaveBeenCalledWith("software-factory", "factory.settings.set", {
        maxParallelInstances: 3,
        agentAccess: access,
        accessNoticeSeen: true,
      }),
    );
    expect(view.queryByTestId("factory-access-notice")).not.toBeNull();
    expect(view.getByTestId("factory-access-notice-keep").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(view.getByTestId("factory-access-notice-scope").getAttribute("aria-disabled")).toBe(
      "true",
    );
    complete({ ok: true });
    await waitFor(() => expect(view.queryByTestId("factory-access-notice")).toBeNull());
  },
);

test("a rejected access change remains visible and can be retried", async () => {
  mock.invoke
    .mockResolvedValueOnce(settings())
    .mockResolvedValueOnce(settings(3))
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(settings(4))
    .mockResolvedValueOnce({ ok: true });
  const view = render(<FactoryAccessNotice serverId="host-a" />);
  fireEvent.click(await view.findByTestId("factory-access-notice-scope"));
  expect(await view.findByText("Connection lost")).not.toBeNull();
  expect(view.queryByTestId("factory-access-notice")).not.toBeNull();
  fireEvent.click(view.getByTestId("factory-access-notice-scope"));
  await waitFor(() => expect(view.queryByTestId("factory-access-notice")).toBeNull());
  expect(mock.invoke).toHaveBeenLastCalledWith("software-factory", "factory.settings.set", {
    maxParallelInstances: 4,
    agentAccess: "scoped",
    accessNoticeSeen: true,
  });
});

test("a domain failure is shown even when the RPC transport succeeds", async () => {
  mock.invoke
    .mockResolvedValueOnce(settings())
    .mockResolvedValueOnce(settings())
    .mockResolvedValueOnce({ ok: false, message: "Could not save access" });
  const view = render(<FactoryAccessNotice serverId="host-a" />);
  fireEvent.click(await view.findByTestId("factory-access-notice-scope"));
  expect(await view.findByText("Could not save access")).not.toBeNull();
  expect(view.queryByTestId("factory-access-notice")).not.toBeNull();
});

test("failure to refresh capacity never writes stale settings", async () => {
  mock.invoke
    .mockResolvedValueOnce(settings())
    .mockRejectedValueOnce(new Error("Settings unavailable"));
  const view = render(<FactoryAccessNotice serverId="host-a" />);
  fireEvent.click(await view.findByTestId("factory-access-notice-scope"));
  expect(await view.findByText("Settings unavailable")).not.toBeNull();
  expect(mock.invoke.mock.calls.some((call) => call[1] === "factory.settings.set")).toBe(false);
  expect(view.queryByTestId("factory-access-notice")).not.toBeNull();
});
