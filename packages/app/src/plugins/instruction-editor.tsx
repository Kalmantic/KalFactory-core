import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ComponentProps } from "react";
import type { PluginHost } from "@openkals/plugin";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { INSTRUCTION_EDITOR_DOCUMENT } from "./instruction-editor-document";
import { useInstructionEditorBridge } from "./use-instruction-editor-bridge";

type Props = ComponentProps<NonNullable<PluginHost["InstructionEditor"]>>;
const source = { html: INSTRUCTION_EDITOR_DOCUMENT };
const origins = ["about:blank"];
const allowNavigation = (request: WebViewNavigation) => request.url === "about:blank";
export function InstructionEditor({ value, readOnly, theme, onChange }: Props) {
  const view = useRef<WebView>(null);
  const { message, receive } = useInstructionEditorBridge({ value, readOnly, theme, onChange });
  const send = useCallback(
    (force = false) =>
      view.current?.injectJavaScript(
        `window.receiveInstructions(${JSON.stringify(message(force))});true;`,
      ),
    [message],
  );
  const style = useMemo(
    () => ({ height: 380, flex: 0, backgroundColor: theme.colors.surface0 }),
    [theme.colors.surface0],
  );
  useEffect(() => send(), [send, value, readOnly, theme]);
  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const data: unknown = JSON.parse(event.nativeEvent.data);
        if (!data || typeof data !== "object" || !("type" in data)) return;
        if (data.type === "ready") send(true);
        else receive(data);
      } catch {
        /* Ignore non-protocol WebView messages. */
      }
    },
    [receive, send],
  );
  return (
    <WebView
      ref={view}
      source={source}
      originWhitelist={origins}
      onShouldStartLoadWithRequest={allowNavigation}
      allowFileAccess={false}
      allowUniversalAccessFromFileURLs={false}
      style={style}
      onMessage={onMessage}
    />
  );
}
