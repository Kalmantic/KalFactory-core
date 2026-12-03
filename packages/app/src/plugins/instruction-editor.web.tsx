import { useCallback, useEffect, useMemo, useRef } from "react";
import type { PluginHost } from "@openkals/plugin";
import type { ComponentProps } from "react";
import { INSTRUCTION_EDITOR_DOCUMENT } from "./instruction-editor-document";
import { useInstructionEditorBridge } from "./use-instruction-editor-bridge";

type Props = ComponentProps<NonNullable<PluginHost["InstructionEditor"]>>;
export function InstructionEditor({ value, readOnly, theme, onChange }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const style = useMemo(
    () => ({
      width: "100%",
      height: 380,
      border: `1px solid ${theme.colors.border}`,
      borderRadius: 8,
    }),
    [theme.colors.border],
  );
  const { message, receive } = useInstructionEditorBridge({ value, readOnly, theme, onChange });
  const onLoad = useCallback(
    () => frame.current?.contentWindow?.postMessage(message(true), "*"),
    [message],
  );
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "ready") {
        frame.current?.contentWindow?.postMessage(message(true), "*");
      } else receive(event.data);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [message, receive]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(message(), "*");
  }, [value, readOnly, theme, message]);
  return (
    <iframe
      ref={frame}
      title="Formatted instructions"
      sandbox="allow-scripts"
      srcDoc={INSTRUCTION_EDITOR_DOCUMENT}
      onLoad={onLoad}
      style={style}
    />
  );
}
