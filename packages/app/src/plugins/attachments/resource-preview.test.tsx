import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { PluginResourcePreview } from "./resource-preview";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: unknown) => unknown) =>
      factory({
        spacing: { 3: 12 },
        colors: { foreground: "black", foregroundMuted: "gray" },
        fontSize: { sm: 13, base: 15 },
      }),
  },
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    onClose,
  }: {
    children: React.ReactNode;
    onClose: () => void;
  }) => (
    <div>
      <button type="button" onClick={onClose}>
        Close preview
      </button>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children: React.ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

const attachment = {
  kind: "plugin_resource" as const,
  pluginId: "generic",
  sourceId: "issues",
  sourceTitle: "Source",
  sourceIcon: "CircleDot",
  item: {
    id: "one",
    identifier: "QA-1",
    title: "Inspect",
    url: "https://example.com/one",
    resourceType: "issue",
    text: "<script>not executable</script>\nDescription criteria",
  },
};

it("renders untrusted snapshot as text and opens the original only on explicit action", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  const keys = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let root: ReturnType<typeof createRoot> | undefined;
  const onClose = vi.fn(),
    onOpenOriginal = vi.fn();

  try {
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    root = createRoot(dom.window.document.getElementById("root")!);
    const mountedRoot = root;
    await act(async () =>
      mountedRoot.render(
        <PluginResourcePreview
          attachment={attachment}
          onClose={onClose}
          onOpenOriginal={onOpenOriginal}
        />,
      ),
    );
    expect(dom.window.document.querySelector("script")).toBeNull();
    expect(dom.window.document.body.textContent).toContain(attachment.item.text);
    expect(onOpenOriginal).not.toHaveBeenCalled();
    const buttons = dom.window.document.querySelectorAll("button");
    await act(async () => buttons[1].click());
    expect(onOpenOriginal).toHaveBeenCalledExactlyOnceWith(attachment.item.url);
    await act(async () => buttons[0].click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(attachment.item.text).toBe("<script>not executable</script>\nDescription criteria");
    await act(async () =>
      mountedRoot.render(
        <PluginResourcePreview
          attachment={null}
          onClose={onClose}
          onOpenOriginal={onOpenOriginal}
        />,
      ),
    );
    expect(dom.window.document.body.textContent).toBe("");
  } finally {
    try {
      if (root) {
        const mountedRoot = root;
        await act(async () => mountedRoot.unmount());
      }
    } finally {
      dom.window.close();
      for (const [key, descriptor] of prior) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
});
