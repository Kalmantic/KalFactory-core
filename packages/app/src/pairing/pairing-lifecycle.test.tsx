/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sheetState, linkingState, routerState } = vi.hoisted(() => ({
  sheetState: {
    mounts: 0,
    latestProps: null as Record<string, unknown> | null,
  },
  linkingState: {
    listener: null as ((event: { url: string }) => void) | null,
  },
  routerState: {
    replace: vi.fn(),
  },
}));

vi.mock("@/pairing/pairing-form-sheet", async () => {
  const ReactModule = await import("react");
  const PairingFormSheet = (props: Record<string, unknown>) => {
    sheetState.latestProps = props;
    ReactModule.useEffect(() => {
      sheetState.mounts += 1;
    }, []);
    return props.visible ? ReactModule.createElement("div", { "data-testid": props.testID }) : null;
  };
  return { PairingFormSheet };
});

vi.mock("@/pairing/pairing-adapter", () => ({
  createPairingAdapter: () => ({
    decode: vi.fn(),
    probe: vi.fn(),
    trust: vi.fn(),
    save: vi.fn(),
    relayOrigin: vi.fn(),
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getHosts: () => [] }),
  useHostMutations: () => ({
    upsertConnectionFromOffer: vi.fn(),
  }),
}));

vi.mock("@/utils/host-routes", () => ({
  buildNewWorkspaceRoute: () => "/new",
}));

vi.mock("expo-linking", () => ({
  getInitialURL: vi.fn(async () => null),
  addEventListener: vi.fn((_event: string, listener: (event: { url: string }) => void) => {
    linkingState.listener = listener;
    return { remove: vi.fn() };
  }),
}));

vi.mock("expo-router", () => ({
  useRouter: () => routerState,
}));

import { PairLinkModal } from "@/components/pair-link-modal";
import { OfferLinkListener } from "./offer-link-listener";

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sheetState.mounts = 0;
  sheetState.latestProps = null;
  linkingState.listener = null;
  routerState.replace.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

function render(node: React.ReactNode): void {
  act(() => root?.render(node));
}

function emitOffer(url: string): void {
  act(() => linkingState.listener?.({ url }));
}

describe("pairing entry-point lifecycle", () => {
  it("creates a fresh paste form whenever PairLinkModal is reopened", () => {
    const onClose = vi.fn();
    render(<PairLinkModal visible onClose={onClose} />);
    render(<PairLinkModal visible={false} onClose={onClose} />);
    render(<PairLinkModal visible onClose={onClose} />);

    expect(sheetState.mounts).toBe(3);
  });

  it("defers a newer offer until the confirmed save settles", async () => {
    render(<OfferLinkListener />);
    emitOffer("https://app.openkals.sh/#offer=first");
    expect(sheetState.latestProps?.initialOffer).toBe("https://app.openkals.sh/#offer=first");

    const firstProps = sheetState.latestProps;
    expect(firstProps).not.toBeNull();
    const callbacks = firstProps as Record<string, unknown>;
    act(() => (callbacks.onSaveStarted as () => void)());
    emitOffer("https://app.openkals.sh/#offer=second");

    // The in-progress confirmation remains the visible sheet while its write runs.
    expect(sheetState.latestProps?.initialOffer).toBe("https://app.openkals.sh/#offer=first");

    await act(async () => {
      (callbacks.onSaveFinished as (saved: boolean) => void)(true);
      (callbacks.onSaved as () => void)();
      (callbacks.onClose as () => void)();
      await Promise.resolve();
    });

    expect(sheetState.latestProps?.initialOffer).toBe("https://app.openkals.sh/#offer=second");
    expect(sheetState.latestProps?.visible).toBe(true);
    expect(routerState.replace).not.toHaveBeenCalled();
  });
});
