import { Buffer } from "buffer";
import { useCallback, useEffect, useState } from "react";
import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { useFilePicker } from "@/hooks/use-file-picker";
import { isWeb } from "@/constants/platform";

export function usePluginSurfaceTools() {
  const pickDocuments = usePluginDocumentPicker();
  const navigation = useNavigation();
  const [guard, setGuard] = useState<(() => Promise<boolean>) | null>(null);
  const setBeforeLeave = useCallback((next: (() => Promise<boolean>) | null) => {
    setGuard(() => next);
    return () => setGuard((current) => (current === next ? null : current));
  }, []);
  usePreventRemove(guard !== null, ({ data }) => {
    void guard?.().then((allowed) => {
      if (allowed) navigation.dispatch(data.action);
      return undefined;
    });
  });
  useEffect(() => {
    if (!isWeb || !guard) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [guard]);
  return { setBeforeLeave, pickDocuments, beforeSwitch: guard };
}

export function usePluginDocumentPicker() {
  const { pickFiles } = useFilePicker();
  const pickDocuments = useCallback(async () => {
    const files = await pickFiles();
    if (!files) return null;
    if (files.some((file) => file.bytes.byteLength > 8 * 1024 * 1024))
      throw new Error("Choose files of at most 8 MiB each.");
    return files.map((file) => ({
      originalName: file.fileName,
      base64: Buffer.from(file.bytes).toString("base64"),
    }));
  }, [pickFiles]);
  return pickDocuments;
}
