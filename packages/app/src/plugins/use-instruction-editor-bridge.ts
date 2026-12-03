import { useCallback, useRef } from "react";
import type { ComponentProps } from "react";
import type { PluginHost } from "@openkals/plugin";
import { openExternalUrl } from "@/utils/open-external-url";
import { instructionEditorValue } from "./instruction-editor-document";

type Props = ComponentProps<NonNullable<PluginHost["InstructionEditor"]>>;
/** Echo acknowledgements change metadata, never the editing DOM or its selection. */
export function useInstructionEditorBridge(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const edits = useRef(new Map<string, number>()),
    sequence = useRef(0),
    previous = useRef<string | null>(null);
  const message = useCallback((force = false) => {
    const current = latest.current,
      ack = edits.current.get(current.value);
    const replace = force || (current.value !== previous.current && ack === undefined);
    if (ack !== undefined)
      for (const [value, number] of edits.current) if (number <= ack) edits.current.delete(value);
    previous.current = current.value;
    return instructionEditorValue(current.value, current.readOnly, current.theme, replace);
  }, []);
  const receive = useCallback((data: unknown) => {
    if (data && typeof data === "object" && "type" in data && data.type === "open_link") {
      if (!latest.current.readOnly || !("url" in data) || typeof data.url !== "string") return;
      let url: URL;
      try {
        url = new URL(data.url);
      } catch {
        return;
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") return;
      void openExternalUrl(url.href);
      return;
    }
    if (
      !data ||
      typeof data !== "object" ||
      !("type" in data) ||
      data.type !== "change" ||
      !("value" in data) ||
      typeof data.value !== "string" ||
      latest.current.readOnly
    )
      return;
    edits.current.set(data.value, ++sequence.current);
    latest.current.onChange(data.value);
  }, []);
  return { message, receive };
}
