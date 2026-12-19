import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { getDesktopHost } from "@/desktop/host";

interface PaneTab {
  id: string;
  title: string;
  url: string;
}

interface PaneState {
  attached: boolean;
  tabs: PaneTab[];
  activeId: string | null;
  url: string;
  error: string | null;
}

function readPane(value: unknown): PaneState {
  if (!value || typeof value !== "object") {
    return { attached: false, tabs: [], activeId: null, url: "", error: null };
  }
  const record = value as {
    attached?: unknown;
    tabs?: unknown;
    activeId?: unknown;
    url?: unknown;
  };
  const tabs = Array.isArray(record.tabs)
    ? record.tabs.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        if (!("id" in item) || typeof item.id !== "string") return [];
        const title = "title" in item && typeof item.title === "string" ? item.title : item.id;
        const url = "url" in item && typeof item.url === "string" ? item.url : "";
        return [{ id: item.id, title, url }];
      })
    : [];
  return {
    attached: record.attached === true,
    tabs,
    activeId: typeof record.activeId === "string" ? record.activeId : null,
    url: typeof record.url === "string" ? record.url : "",
    error: null,
  };
}

async function invokePane(command: string, args?: Record<string, unknown>): Promise<unknown> {
  const invoke = getDesktopHost()?.invoke;
  if (typeof invoke !== "function") throw new Error("The desktop browser is not available.");
  return invoke(command, args);
}

/**
 * The live site sits in a WebContentsView on the window.
 * This view only reports the hole the native browser should fill.
 */
export function SitePane({
  url,
  label,
  backLabel,
  reloadLabel,
  chromeLabel,
  popLabel,
  failedLabel,
  onChrome,
}: {
  url: string;
  label: string;
  backLabel: string;
  reloadLabel: string;
  chromeLabel: string;
  popLabel: string;
  failedLabel: string;
  onChrome: () => void;
}) {
  const [pane, setPane] = useState<PaneState>({
    attached: false,
    tabs: [],
    activeId: null,
    url,
    error: null,
  });
  const [settled, setSettled] = useState(false);

  const reportBounds = useCallback(() => {
    // React Native's View ref is not always a DOM node. Measure the guest hole directly.
    const node = document.querySelector('[data-testid="clone-pane-guest"]');
    if (!(node instanceof HTMLElement)) return;
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    void invokePane("clone_pane_bounds", {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    })
      .then((value) => setPane(readPane(value)))
      .catch((reason: unknown) => {
        const message = reason instanceof Error ? reason.message : failedLabel;
        setPane((current) => ({ ...current, attached: false, error: message }));
      });
  }, [failedLabel]);

  useEffect(() => {
    let cancelled = false;
    void invokePane("clone_pane_show", { url })
      .then((value) => {
        if (!cancelled) {
          setPane(readPane(value));
          setSettled(true);
        }
        reportBounds();
        return null;
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        const message = reason instanceof Error ? reason.message : failedLabel;
        setPane((current) => ({ ...current, attached: false, error: message }));
        setSettled(true);
      });
    const timer = window.setInterval(reportBounds, 400);
    window.addEventListener("resize", reportBounds);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("resize", reportBounds);
      void invokePane("clone_pane_hide").catch(() => undefined);
    };
  }, [failedLabel, reportBounds, url]);

  const back = useCallback(() => {
    void invokePane("clone_pane_back").then((value) => setPane(readPane(value)));
  }, []);
  const reload = useCallback(() => {
    void invokePane("clone_pane_reload").then((value) => setPane(readPane(value)));
  }, []);
  const pop = useCallback(() => {
    void invokePane("clone_pane_popout").then((value) => setPane(readPane(value)));
  }, []);
  const select = useCallback((id: string) => {
    void invokePane("clone_pane_tab", { id }).then((value) => setPane(readPane(value)));
  }, []);

  return (
    <View style={styles.pane} testID="clone-site-pane">
      <View style={styles.toolbar}>
        <Button variant="secondary" size="sm" onPress={back} testID="clone-pane-back">
          {backLabel}
        </Button>
        <Button variant="secondary" size="sm" onPress={reload} testID="clone-pane-reload">
          {reloadLabel}
        </Button>
        <Text style={styles.url} numberOfLines={1}>
          {pane.url || url}
        </Text>
        <Button variant="secondary" size="sm" onPress={onChrome} testID="clone-pane-chrome">
          {chromeLabel}
        </Button>
        <Button variant="secondary" size="sm" onPress={pop} testID="clone-pane-pop">
          {popLabel}
        </Button>
      </View>
      {pane.tabs.length > 1 ? (
        <View style={styles.tabs} testID="clone-pane-tabs">
          {pane.tabs.map((tab) => (
            <TabButton key={tab.id} tab={tab} active={tab.id === pane.activeId} onSelect={select} />
          ))}
        </View>
      ) : null}
      <Text style={styles.label}>{label}</Text>
      <View style={styles.guest} testID="clone-pane-guest" />
      {settled && (pane.error || !pane.attached) ? (
        <View style={styles.fallback} testID="clone-pane-fallback">
          <Text style={styles.fail}>{pane.error ?? failedLabel}</Text>
          <Button variant="secondary" onPress={onChrome} testID="clone-pane-fallback-chrome">
            {chromeLabel}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function TabButton({
  tab,
  active,
  onSelect,
}: {
  tab: PaneTab;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const press = useCallback(() => onSelect(tab.id), [onSelect, tab.id]);
  return (
    <Button
      variant={active ? "secondary" : "ghost"}
      size="sm"
      onPress={press}
      testID={`clone-pane-tab-${tab.id}`}
    >
      {tab.title}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: { flex: 1, minHeight: 420, gap: theme.spacing[2] },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  tabs: { flexDirection: "row", gap: theme.spacing[1], flexWrap: "wrap" },
  url: { flex: 1, minWidth: 120, color: theme.colors.foreground, fontSize: 16 },
  label: { color: theme.colors.foreground, fontSize: 16 },
  guest: { flex: 1, minHeight: 360, backgroundColor: theme.colors.surface1 },
  fallback: { gap: theme.spacing[2] },
  fail: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
